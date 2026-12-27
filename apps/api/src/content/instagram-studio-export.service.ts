import { constants, createReadStream, createWriteStream } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { HttpException, Injectable, UnprocessableEntityException } from "@nestjs/common";
import { type InstagramStudioFormat, refusalBody } from "@pubrick/shared";
import { Zip, ZipPassThrough } from "fflate";
import { badRequest, notFound, tooManyRequests } from "../api-error";
import {
  IMAGE_MAX_UPLOAD_BYTES,
  mediaPath,
  VIDEO_MAX_UPLOAD_BYTES,
} from "../media/media.repository";
import { InstagramStudioRepository } from "./instagram-studio.repository";
import {
  exportInstagramStudio,
  InstagramStudioRenderBusyError,
  InstagramStudioTextOverflowError,
} from "./instagram-studio-render";

type Snapshot = Awaited<ReturnType<InstagramStudioRepository["exportSnapshot"]>>;
type Source = Snapshot["shots"][number];
const busy = () =>
  tooManyRequests(
    "instagram_studio_export_busy",
    "Another video export is running. Please try again later.",
  );
const failed = () =>
  new UnprocessableEntityException(
    refusalBody(
      422,
      "instagram_studio_export_failed",
      "The export could not be completed. Check the source files and try again.",
    ),
  );
const MAX_RESULT_BYTES = 97 * 1024 * 1024; // Renderer allows 96 MiB; also include the shot list.

async function stageInput(shot: Source, destination: string, signal: AbortSignal) {
  const file = await open(
    mediaPath(shot.mediaId, shot.kind),
    constants.O_RDONLY | constants.O_NOFOLLOW,
  ).catch(() => {
    throw notFound("media_not_found", "A saved media file is unavailable");
  });
  try {
    const info = await file.stat();
    if (
      !info.isFile() ||
      info.size !== shot.bytes ||
      shot.bytes < 1 ||
      shot.bytes > (shot.kind === "image" ? IMAGE_MAX_UPLOAD_BYTES : VIDEO_MAX_UPLOAD_BYTES)
    )
      throw failed();
    const signature = Buffer.alloc(12);
    const { bytesRead } = await file.read(signature, 0, signature.length, 0);
    const matches =
      shot.kind === "image"
        ? signature[0] === 0xff && signature[1] === 0xd8 && signature[2] === 0xff
        : signature.toString("ascii", 4, 8) === "ftyp";
    if (bytesRead !== 12 || !matches) throw failed();
    await pipeline(
      file.createReadStream({ start: 0, end: shot.bytes - 1, autoClose: false }),
      createWriteStream(destination, { flags: "wx", mode: 0o600 }),
      { signal },
    );
    if ((await lstat(destination)).size !== shot.bytes) throw failed();
  } finally {
    await file.close();
  }
}

// Stored JPEG/MP4 data does not benefit from deflation. Yield each chunk to
// the HTTP pipeline so slow clients apply backpressure without a full ZIP in RAM.
async function* archive(directory: string, names: string[], signal: AbortSignal) {
  const chunks: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    chunks.push(chunk);
  });
  try {
    for (const name of names) {
      signal.throwIfAborted();
      const entry = new ZipPassThrough(name);
      zip.add(entry);
      for await (const chunk of createReadStream(path.join(directory, name), { signal })) {
        entry.push(chunk as Buffer);
        yield* chunks.splice(0);
      }
      entry.push(new Uint8Array(), true);
      yield* chunks.splice(0);
    }
    zip.end();
    yield* chunks;
  } finally {
    zip.terminate();
  }
}

@Injectable()
export class InstagramStudioExportService {
  private active = false;
  constructor(private readonly studios: InstagramStudioRepository) {}

  async stream(
    orgId: string,
    id: string,
    format: InstagramStudioFormat,
    revision: number,
    clientSignal: AbortSignal,
    startDownload: () => Writable,
  ) {
    return this.withOutput(
      orgId,
      id,
      format,
      revision,
      clientSignal,
      false,
      (output, names, signal) =>
        pipeline(archive(output, names, signal), startDownload(), { signal }),
    );
  }

  renderReel<T>(
    orgId: string,
    id: string,
    revision: number,
    clientSignal: AbortSignal,
    consume: (bytes: Buffer) => Promise<T>,
  ) {
    return this.withOutput(orgId, id, "reel", revision, clientSignal, true, async (output) =>
      consume(await readFile(path.join(output, "reel.mp4"))),
    );
  }

  renderStories(
    orgId: string,
    id: string,
    revision: number,
    clientSignal: AbortSignal,
    consumeFrame: (kind: Source["kind"], bytes: Buffer) => Promise<void>,
  ) {
    return this.withOutput(
      orgId,
      id,
      "stories",
      revision,
      clientSignal,
      false,
      async (output, names, signal, snapshot) => {
        // Consume one frame at a time. Never include the private shot list.
        for (const [index, shot] of snapshot.shots.entries()) {
          const name = names[index];
          if (!name) throw failed();
          await consumeFrame(shot.kind, await readFile(path.join(output, name), { signal }));
          signal.throwIfAborted();
        }
        return { brandId: snapshot.brandId, caption: snapshot.caption };
      },
    );
  }

  private async withOutput<T>(
    orgId: string,
    id: string,
    format: InstagramStudioFormat,
    revision: number,
    clientSignal: AbortSignal,
    nativeReel: boolean,
    consume: (
      output: string,
      names: string[],
      signal: AbortSignal,
      snapshot: Snapshot,
    ) => Promise<T>,
  ) {
    if (this.active) throw busy();
    this.active = true;
    let root: string | undefined;
    const signal = AbortSignal.any([clientSignal, AbortSignal.timeout(240000)]);
    try {
      const snapshot = await this.studios.exportSnapshot(orgId, id, format, revision);
      if (nativeReel && snapshot.shots.reduce((sum, shot) => sum + shot.durationSeconds, 0) < 3)
        throw badRequest(
          "content_meta_invalid",
          "A published Reel must last at least three seconds.",
        );
      signal.throwIfAborted();
      root = await mkdtemp(path.join(tmpdir(), "pubrick-instagram-studio-"));
      const output = path.join(root, "output");
      await mkdir(output, { mode: 0o700 });
      const files = new Map<string, string>();
      const shots = [];
      for (const shot of snapshot.shots) {
        signal.throwIfAborted();
        let filePath = files.get(shot.mediaId);
        if (!filePath) {
          filePath = path.join(root, `${shot.mediaId}.${shot.kind === "image" ? "jpg" : "mp4"}`);
          await stageInput(shot, filePath, signal);
          files.set(shot.mediaId, filePath);
        }
        shots.push({
          kind: shot.kind,
          filePath,
          text: shot.text,
          durationSeconds: shot.durationSeconds,
        });
      }
      await exportInstagramStudio({ format, caption: snapshot.caption, shots, signal }, output);
      signal.throwIfAborted();
      const names =
        format === "reel"
          ? ["reel.mp4", "cover.jpg", "captions.srt", "caption.txt"]
          : [
              ...shots.map(
                (shot, index) =>
                  `${String(index + 1).padStart(2, "0")}.${shot.kind === "image" ? "jpg" : "mp4"}`,
              ),
              "caption.txt",
            ];
      await writeFile(
        path.join(output, "shot-list.json"),
        JSON.stringify(
          snapshot.shots.map(({ direction, text, durationSeconds }, index) => ({
            shot: index + 1,
            direction,
            text,
            durationSeconds,
          })),
          null,
          2,
        ),
        { flag: "wx", mode: 0o600 },
      );
      names.push("shot-list.json");
      let totalBytes = 0;
      for (const name of names) {
        const info = await lstat(path.join(output, name));
        totalBytes += info.size;
        if (
          !info.isFile() ||
          totalBytes > MAX_RESULT_BYTES ||
          (info.size === 0 && !name.endsWith(".txt") && !name.endsWith(".srt"))
        )
          throw failed();
      }
      // A render can outlive a permission change, archive, or media replacement.
      await this.studios.requireCurrentActor(orgId);
      await this.studios.exportSnapshot(orgId, id, format, revision);
      signal.throwIfAborted();
      return await consume(output, names, signal, snapshot);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      if (error instanceof InstagramStudioRenderBusyError) throw busy();
      if (error instanceof InstagramStudioTextOverflowError) {
        throw new UnprocessableEntityException({
          ...refusalBody(
            422,
            "instagram_studio_text_overflow",
            "Shorten the on-screen text for this shot.",
          ),
          shotNumber: error.shotNumber,
        });
      }
      throw failed();
    } finally {
      try {
        if (root) await rm(root, { recursive: true, force: true });
      } finally {
        this.active = false;
      }
    }
  }
}
