import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  exportInstagramStudio,
  InstagramStudioRenderBusyError,
  InstagramStudioTextOverflowError,
} from "./instagram-studio-render";

function fail(message: string): never {
  throw new Error(message);
}
const run = promisify(execFile);
let root: string;
const colors = ["red", "green", "blue"];
const input = (i: number) => join(root, `clip-${i}.mp4`);
const reelShots = () =>
  colors.map((_, i) => ({
    kind: "video" as const,
    filePath: input(i),
    text: ["Cup <&>", "Glaze", "Kiln"][i] ?? "",
    durationSeconds: 1,
  }));

// Walk atom headers: text inside encoded media can contain any four characters.
function boxes(bytes: Buffer): { type: string; payload: Buffer }[] {
  const values = [];
  for (let offset = 0; offset < bytes.length; ) {
    const size = bytes.readUInt32BE(offset);
    if (size < 8 || offset + size > bytes.length) throw new Error("Invalid MP4 atom size");
    values.push({
      type: bytes.toString("ascii", offset + 4, offset + 8),
      payload: bytes.subarray(offset + 8, offset + size),
    });
    offset += size;
  }
  return values;
}

async function pixel(file: string, second: number, left: number, top: number) {
  const { stdout } = await run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-ss",
      String(second),
      "-i",
      file,
      "-vf",
      `crop=2:2:${left}:${top},format=rgb24`,
      "-frames:v",
      "1",
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    { encoding: "buffer" },
  );
  return [...stdout.subarray(0, 3)];
}

async function signalPeak(file: string, second: number) {
  const { stdout } = await run(
    "ffmpeg",
    [
      "-v",
      "error",
      "-ss",
      String(second),
      "-i",
      file,
      "-t",
      "0.2",
      "-map",
      "0:a:0",
      "-ac",
      "1",
      "-f",
      "s16le",
      "pipe:1",
    ],
    { encoding: "buffer" },
  );
  let peak = 0;
  for (let i = 0; i + 1 < stdout.length; i += 2)
    peak = Math.max(peak, Math.abs(stdout.readInt16LE(i)));
  return peak;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "pubrick-reel-test-"));
  for (const [i, color] of colors.entries()) {
    await run("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=320x240:r=24`,
      ...(i === 1 ? [] : ["-f", "lavfi", "-i", "sine=frequency=600:sample_rate=48000"]),
      "-t",
      "0.625",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      input(i),
    ]);
  }
});
afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

describe("Instagram Studio portable export", () => {
  it("encodes three real clips in order, holds their final frames, retains audio and burns the timed text", async () => {
    const out = join(root, "reel");
    await mkdir(out);
    await exportInstagramStudio(
      { format: "reel", caption: "陶器\nStudio", shots: reelShots() },
      out,
    );
    expect((await readdir(out)).sort()).toEqual([
      "caption.txt",
      "captions.srt",
      "cover.jpg",
      "reel.mp4",
    ]);
    const file = join(out, "reel.mp4");
    const atoms = boxes(await readFile(file));
    expect(atoms.map((a) => a.type).filter((type) => type === "moov" || type === "mdat")).toEqual([
      "moov",
      "mdat",
    ]);
    const moov = atoms.find((a) => a.type === "moov") ?? fail("Missing movie atom");
    const tracks = boxes(moov.payload).filter((a) => a.type === "trak");
    expect(tracks).toHaveLength(2);
    for (const track of tracks)
      expect(boxes(track.payload).map((a) => a.type)).not.toContain("edts");
    const probe = JSON.parse(
      (await run("ffprobe", ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]))
        .stdout,
    );
    expect(probe.streams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          codec_name: "h264",
          width: 720,
          height: 1280,
          r_frame_rate: "24/1",
          nb_frames: "72",
        }),
        expect.objectContaining({ codec_name: "aac", channels: 2 }),
      ]),
    );
    const videoTrack = probe.streams.find((s: { codec_type: string }) => s.codec_type === "video");
    const audioTrack = probe.streams.find((s: { codec_type: string }) => s.codec_type === "audio");
    // Disabling edit lists must not shift one track by the H.264 reorder delay.
    // The AAC encoder needs at most one 1024-sample packet of priming.
    const aacPacket = 1024 / 48000;
    expect(
      Math.abs(Number(videoTrack.start_time) - Number(audioTrack.start_time)),
    ).toBeLessThanOrEqual(aacPacket + 0.001);
    expect(Math.abs(Number(probe.format.duration) - 3)).toBeLessThanOrEqual(aacPacket + 0.001);
    for (const i of [0, 1, 2]) {
      const values = await pixel(file, i + 0.85, 180, 320);
      expect(values[i]).toBe(Math.max(...values));
    }
    for (const [t, loud] of [
      [0.2, true],
      [1.2, false],
      [2.2, true],
    ] as const) {
      const peak = await signalPeak(file, t);
      expect(loud ? peak > 100 : peak < 10).toBe(true);
    }
    expect(await readFile(join(out, "caption.txt"), "utf8")).toBe("陶器\nStudio");
    const srt = await readFile(join(out, "captions.srt"), "utf8");
    expect(srt).toContain("00:00:02,000 --> 00:00:03,000\nKiln");
    const { data, info } = await sharp(join(out, "cover.jpg"))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([720, 1280]);
    // A red frame without its white caption has no near-white pixels.
    let light = 0;
    for (let i = 0; i < data.length; i += info.channels)
      if (Math.min(data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0) > 210) light++;
    expect(light).toBeGreaterThan(30);
  }, 30000);
  it("keeps a soundtrack edit that starts half a second after the first frame", async () => {
    const source = join(root, "delayed.mp4");
    await run("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=red:s=64x64:r=24",
      "-itsoffset",
      "0.5",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=600:sample_rate=48000",
      "-t",
      "1",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      source,
    ]);
    const out = join(root, "delayed");
    await mkdir(out);
    await exportInstagramStudio(
      {
        format: "reel",
        caption: "",
        shots: [{ kind: "video", filePath: source, durationSeconds: 1, text: "" }],
      },
      out,
    );
    const file = join(out, "reel.mp4");
    expect(await signalPeak(file, 0.12)).toBeLessThan(10);
    expect(await signalPeak(file, 0.7)).toBeGreaterThan(100);
  });

  it("identifies which shot exceeded the legible text area", async () => {
    const out = join(root, "overflow");
    await mkdir(out);
    const shot = reelShots()[0] ?? fail("missing test shot");
    const result = exportInstagramStudio(
      {
        format: "stories",
        caption: "",
        shots: [shot, { ...shot, text: Array(40).fill("a").join("\n") }],
      },
      out,
    );
    await expect(result).rejects.toBeInstanceOf(InstagramStudioTextOverflowError);
    await expect(result).rejects.toMatchObject({ shotNumber: 2 });
    expect(await readdir(out)).toEqual([]);
  });

  it("exports a still Story and a moving Story in order", async () => {
    const jpg = join(root, "photo.jpg");
    await sharp({ create: { width: 720, height: 450, channels: 3, background: "blue" } })
      .jpeg()
      .toFile(jpg);
    const still = { kind: "image" as const, filePath: jpg, text: "Our studio", durationSeconds: 2 };
    const out = join(root, "stories");
    await mkdir(out);
    await exportInstagramStudio(
      {
        format: "stories",
        caption: "",
        shots: [still, reelShots()[0] ?? fail("missing test shot")],
      },
      out,
    );
    expect((await readdir(out)).sort()).toEqual(["01.jpg", "02.mp4", "caption.txt"]);
    expect(await sharp(join(out, "01.jpg")).metadata()).toEqual(
      expect.objectContaining({ format: "jpeg", width: 720, height: 1280 }),
    );
    const reel = join(root, "still-reel");
    await mkdir(reel);
    await exportInstagramStudio(
      { format: "reel", caption: "", shots: [{ ...still, text: "" }] },
      reel,
    );
    expect(await readFile(join(reel, "captions.srt"), "utf8")).toBe("");
    expect(
      Number(
        (
          await run("ffprobe", [
            "-v",
            "error",
            "-show_entries",
            "format=duration",
            "-of",
            "csv=p=0",
            join(reel, "reel.mp4"),
          ])
        ).stdout,
      ),
    ).toBeCloseTo(2, 1);
  }, 30000);
  it("cancels a render and refuses another simultaneous export", async () => {
    const out = join(root, "abort");
    await mkdir(out);
    const controller = new AbortController();
    const running = exportInstagramStudio(
      { format: "reel", caption: "", shots: reelShots(), signal: controller.signal },
      out,
    );
    await expect(
      exportInstagramStudio({ format: "stories", caption: "", shots: reelShots() }, out),
    ).rejects.toBeInstanceOf(InstagramStudioRenderBusyError);
    controller.abort();
    await expect(running).rejects.toThrow();
    expect(await readdir(out)).toEqual([]);
  });
  it("refuses corrupt video and overfull text without leaving an export", async () => {
    const out = join(root, "refused");
    await mkdir(out);
    const bad = join(root, "corrupt.mp4");
    await writeFile(bad, "not a media file");
    const shot = reelShots()[0] ?? fail("missing test shot");
    for (const fixture of [
      { ...shot, filePath: bad },
      { ...shot, text: Array(40).fill("a").join("\n") },
    ]) {
      await expect(
        exportInstagramStudio({ format: "reel", caption: "", shots: [fixture] }, out),
      ).rejects.toThrow();
      expect(await readdir(out)).toEqual([]);
    }
  });
});
