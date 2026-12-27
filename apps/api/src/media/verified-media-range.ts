import { ServiceUnavailableException } from "@nestjs/common";
import { readVerifiedFileRange } from "@pubrick/db";
import { INSTAGRAM_REEL_MAX_BYTES, type StoryReview } from "@pubrick/shared";
import type { Request, Response } from "express";
import { mediaPath } from "./media.repository";

// Bound buffers across both public routes, including slow downloads.
let reservedBytes = 0;
export async function verifiedMediaRange(
  asset: StoryReview["assets"][number],
  requestedRange: (size: number) => { start: number; end: number } | false | undefined,
  headOnly: boolean,
  reauthorize: () => Promise<boolean>,
) {
  let reserved = 0;
  const release = () => {
    reservedBytes -= reserved;
    reserved = 0;
  };
  try {
    const isVideo = asset.mimeType === "video/mp4";
    const limit = INSTAGRAM_REEL_MAX_BYTES;
    const requested = isVideo ? requestedRange(asset.byteSize) : undefined;
    const range =
      requested === false || headOnly ? null : (requested ?? { start: 0, end: asset.byteSize - 1 });
    const memory = (range ? range.end - range.start + 1 : 0) + 64 * 1024;
    if (reservedBytes + memory > 2 * (INSTAGRAM_REEL_MAX_BYTES + 64 * 1024))
      throw new ServiceUnavailableException("Media service is busy");
    reserved = memory;
    reservedBytes += reserved;
    const bytes = await readVerifiedFileRange(
      mediaPath(asset.mediaId, isVideo ? "video" : "image"),
      asset.byteSize,
      limit,
      asset.sha256,
      range,
    );
    if (!(await reauthorize())) throw new Error();
    return {
      bytes,
      requested,
      total: asset.byteSize,
      mimeType: asset.mimeType,
      release,
    };
  } catch (error) {
    release();
    throw error;
  }
}
export function requestedMediaRange(request: Request) {
  return (size: number) => {
    const ranges = request.range(size);
    if (ranges === -1) return false;
    if (Array.isArray(ranges) && ranges.type === "bytes" && ranges.length === 1) return ranges[0];
    return undefined;
  };
}

export function sendVerifiedMedia(
  response: Response,
  file: Awaited<ReturnType<typeof verifiedMediaRange>>,
) {
  const { bytes, mimeType, requested, total, release } = file;
  if (response.destroyed) {
    release();
    return;
  }
  response.once("close", release);
  response.once("finish", release);
  response.setHeader("Content-Type", mimeType);
  response.setHeader("Content-Disposition", "inline");
  response.setHeader("Cache-Control", "private, no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("X-Robots-Tag", "noindex, nofollow");
  response.setHeader("Referrer-Policy", "no-referrer");
  if (mimeType === "video/mp4") {
    response.setHeader("Accept-Ranges", "bytes");
    if (requested === false) {
      response.setHeader("Content-Range", `bytes */${total}`);
      response.status(416).end();
      return;
    }
  }
  if (requested)
    response.setHeader("Content-Range", `bytes ${requested.start}-${requested.end}/${total}`);
  response.setHeader("Content-Length", requested ? requested.end - requested.start + 1 : total);
  response.status(requested ? 206 : 200).end(bytes);
}
