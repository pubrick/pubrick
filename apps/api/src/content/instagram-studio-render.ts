import { execFile } from "node:child_process";
import { link, lstat, mkdtemp, rm, stat, unlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { escape as escapeMarkup } from "html-escaper";
import sharp from "sharp";

type Shot = { kind: "image" | "video"; filePath: string; text: string; durationSeconds: number };
type Input = { format: "reel" | "stories"; caption: string; shots: Shot[]; signal?: AbortSignal };
type Stream = {
  codec_type: string;
  index: number;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number };
};
type Job = { dir: string; signal: AbortSignal };
const run = promisify(execFile);
const FRAME = { width: 720, height: 1280 };
const MAX_PIXELS = 40_000_000;
const MAX_OUTPUT_BYTES = 96 * 1024 * 1024;
let active = false;

export class InstagramStudioRenderBusyError extends Error {
  constructor() {
    super("Another Instagram media export is running.");
    this.name = "InstagramStudioRenderBusyError";
  }
}

export class InstagramStudioTextOverflowError extends Error {
  constructor(readonly shotNumber: number) {
    super(`Shot ${shotNumber} text does not fit. Shorten it or remove line breaks.`);
    this.name = "InstagramStudioTextOverflowError";
  }
}

async function ffmpeg(job: Job, args: string[]) {
  job.signal.throwIfAborted();
  await run(
    "ffmpeg",
    ["-nostdin", "-hide_banner", "-v", "error", "-xerror", "-filter_complex_threads", "2", ...args],
    {
      cwd: job.dir,
      signal: job.signal,
      timeout: 90_000,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
    },
  );
}

function mediaInput(shot: Shot) {
  // Force the known upload demuxer. Uploaded bytes must never be treated as a
  // playlist or other indirect input. MOV data references stay disabled.
  return [
    "-protocol_whitelist",
    "file",
    "-threads",
    "2",
    "-max_pixels",
    String(MAX_PIXELS),
    ...(shot.kind === "image"
      ? ["-f", "image2", "-pattern_type", "none", "-c:v", "mjpeg"]
      : ["-f", "mov", "-enable_drefs", "0", "-use_absolute_path", "0"]),
  ];
}

async function probeVideo(job: Job, shot: Shot) {
  const { stdout } = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file",
      "-f",
      "mov",
      "-enable_drefs",
      "0",
      "-use_absolute_path",
      "0",
      "-show_entries",
      "stream=index,codec_type,width,height:stream_disposition=attached_pic",
      "-of",
      "json",
      "-i",
      shot.filePath,
    ],
    { signal: job.signal, timeout: 12_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024 },
  );
  const streams: Stream[] = JSON.parse(stdout).streams;
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  if (!video?.width || !video.height || video.width * video.height > MAX_PIXELS)
    throw new Error("Unsupported video dimensions or no video track.");
  return { video: `0:${video.index}`, audio: streams.find((s) => s.codec_type === "audio")?.index };
}

async function makeCaptionPanel(job: Job, text: string, shotNumber: number) {
  if (!text.trim()) return null;
  const padding = 22;
  for (const size of [42, 36, 32]) {
    job.signal.throwIfAborted();
    const label = await sharp({
      text: {
        text: `<span foreground="white">${escapeMarkup(text.trim())}</span>`,
        font: `sans bold ${size}`,
        width: 560,
        rgba: true,
        wrap: "word-char",
        align: "center",
      },
    })
      .png()
      .toBuffer({ resolveWithObject: true });
    if (label.info.height > 270 || label.info.width > 560) continue;
    const name = join(job.dir, `panel-${shotNumber}.png`);
    await sharp({
      create: {
        width: label.info.width + 2 * padding,
        height: label.info.height + 2 * padding,
        channels: 4,
        background: { r: 18, g: 18, b: 18, alpha: 0.87 },
      },
    })
      .composite([{ input: label.data, left: padding, top: padding }])
      .png()
      .toFile(name);
    return name;
  }
  throw new InstagramStudioTextOverflowError(shotNumber);
}

async function renderShot(job: Job, shot: Shot, shotNumber: number, format: Input["format"]) {
  const stem = String(shotNumber).padStart(2, "0");
  const source = await lstat(shot.filePath);
  if (
    !isAbsolute(shot.filePath) ||
    !source.isFile() ||
    source.size === 0 ||
    source.size > 20 * 1024 * 1024
  )
    throw new Error("Unsupported shot file.");
  const still = format === "stories" && shot.kind === "image";
  const { video, audio } =
    shot.kind === "video" ? await probeVideo(job, shot) : { video: "0:v:0", audio: undefined };
  const panel = await makeCaptionPanel(job, shot.text, shotNumber);
  const duration = String(shot.durationSeconds);
  const inputs = [
    ...mediaInput(shot),
    ...(shot.kind === "image" && !still ? ["-loop", "1", "-framerate", "24"] : []),
    "-t",
    duration,
    "-i",
    shot.filePath,
  ];
  if (panel)
    inputs.push(
      "-protocol_whitelist",
      "file",
      "-threads",
      "1",
      "-f",
      "image2",
      "-pattern_type",
      "none",
      "-i",
      panel,
    );
  // Crop at input resolution, before scaling, so a panoramic image never
  // produces a giant intermediate frame. Retain the source's display aspect.
  const filters = [
    `[${video}]crop=w='min(iw,ih*9/16/sar)':h='min(ih,iw*sar*16/9)',scale=${FRAME.width}:${FRAME.height},setsar=1,fps=24:start_time=0,tpad=stop_mode=clone:stop_duration=${duration},trim=duration=${duration},format=yuv420p[${panel ? "base" : "v"}]`,
  ];
  if (panel) filters.push("[base][1:v]overlay=x=(main_w-overlay_w)/2:y=main_h-210-overlay_h[v]");
  // Keep the demuxer's common timeline. Resampling fills a delayed audio
  // start with silence; independently resetting its timestamps would erase the edit.
  if (!still)
    filters.push(
      audio === undefined
        ? `anullsrc=r=48000:cl=stereo,atrim=duration=${duration}[a]`
        : `[0:${audio}]aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,apad,atrim=duration=${duration}[a]`,
    );
  const name = still ? `${stem}.jpg` : format === "stories" ? `${stem}.mp4` : `part-${stem}.mkv`;
  const codec = still
    ? ["-frames:v", "1", "-c:v", "mjpeg", "-q:v", "2"]
    : [
        "-map",
        "[a]",
        "-c:v",
        "libx264",
        // Avoid a video decode delay which an edit list would normally hide.
        ...(format === "reel" ? ["-bf", "0"] : []),
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-maxrate",
        "2800k",
        "-bufsize",
        "4200k",
        "-pix_fmt",
        "yuv420p",
        ...(format === "stories"
          ? ["-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart"]
          : ["-c:a", "pcm_s16le"]),
      ];
  await ffmpeg(job, [
    ...inputs,
    "-filter_complex",
    filters.join(";"),
    "-map",
    "[v]",
    ...codec,
    "-threads",
    "2",
    "-map_metadata",
    "-1",
    name,
  ]);
  return name;
}

function time(seconds: number) {
  return new Date(seconds * 1000).toISOString().slice(11, 23).replace(".", ",");
}

function subtitles(shots: Shot[]) {
  let start = 0;
  const cues: string[] = [];
  for (const shot of shots) {
    const end = start + shot.durationSeconds;
    const text = shot.text
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim())
      .join("\n");
    if (text)
      cues.push(`${cues.length + 1}\n${time(start)} --> ${time(end)}\n${escapeMarkup(text)}\n`);
    start = end;
  }
  return cues.join("\n");
}

async function assembleReel(job: Job, parts: string[], shots: Shot[]) {
  // Manifest names come only from the ordinal, never from uploaded filenames.
  await writeFile(join(job.dir, "parts.txt"), parts.map((p) => `file '${p}'\n`).join(""));
  await ffmpeg(job, [
    "-protocol_whitelist",
    "file",
    "-f",
    "concat",
    "-safe",
    "1",
    "-i",
    "parts.txt",
    "-map",
    "0:v:0",
    "-map",
    "0:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "128k",
    "-movflags",
    "+faststart",
    // Instagram ingest requires contiguous tracks without MP4 edit lists.
    "-use_editlist",
    "0",
    "-threads",
    "2",
    "reel.mp4",
  ]);
  await ffmpeg(job, [
    "-protocol_whitelist",
    "file",
    "-threads",
    "2",
    "-i",
    "reel.mp4",
    "-map",
    "0:v:0",
    "-frames:v",
    "1",
    "-c:v",
    "mjpeg",
    "-q:v",
    "2",
    "-threads",
    "1",
    "cover.jpg",
  ]);
  await writeFile(join(job.dir, "captions.srt"), subtitles(shots));
  return ["reel.mp4", "cover.jpg", "captions.srt"];
}

/** Caller supplies authorized local media and a private empty output directory. */
export async function exportInstagramStudio(input: Input, outputDirectory: string): Promise<void> {
  if (active) throw new InstagramStudioRenderBusyError();
  if (
    input.shots.length < 1 ||
    input.shots.length > 10 ||
    input.caption.length > 2200 ||
    input.shots.some(
      (s) =>
        !Number.isInteger(s.durationSeconds) ||
        s.durationSeconds < 1 ||
        s.durationSeconds > 15 ||
        s.text.length > 120,
    )
  ) {
    throw new Error("Invalid Instagram shot duration, count or text length.");
  }
  const deadline = AbortSignal.timeout(180_000);
  const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
  signal.throwIfAborted();
  active = true;
  const published: string[] = [];
  let staging: string | undefined;
  try {
    staging = await mkdtemp(join(outputDirectory, ".render-"));
    const job = { dir: staging, signal };
    const parts: string[] = [];
    for (const [index, shot] of input.shots.entries()) {
      signal.throwIfAborted();
      parts.push(await renderShot(job, shot, index + 1, input.format));
    }
    const names = input.format === "reel" ? await assembleReel(job, parts, input.shots) : parts;
    await writeFile(join(staging, "caption.txt"), input.caption);
    names.push("caption.txt");
    let bytes = 0;
    for (const name of names) bytes += (await stat(join(staging, name))).size;
    if (bytes > MAX_OUTPUT_BYTES) throw new Error("Instagram export is too large.");
    for (const name of names) {
      signal.throwIfAborted();
      const dest = join(outputDirectory, name);
      await link(join(staging, name), dest);
      published.push(dest);
    }
  } catch (error) {
    await Promise.all(published.map((p) => unlink(p)));
    throw error;
  } finally {
    try {
      if (staging) await rm(staging, { recursive: true, force: true });
    } finally {
      active = false;
    }
  }
}
