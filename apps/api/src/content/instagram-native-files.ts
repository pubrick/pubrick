import type { InstagramCarouselSlide } from "@pubrick/shared";
import sharp from "sharp";
import { badRequest } from "../api-error";

export type OutputFile = {
  bytes: Buffer;
  mimeType: "image/jpeg" | "video/mp4";
  width: number;
  height: number;
};
export type SlideUpload = { originalname: string; mimetype: string; buffer: Buffer };
const invalid = () =>
  badRequest(
    "media_invalid",
    "Attach each finished slide as a 1080 × 1350 JPEG in its saved order.",
  );

export async function carouselOutputFiles(
  slides: InstagramCarouselSlide[],
  uploads: SlideUpload[],
): Promise<OutputFile[]> {
  if (slides.length < 2 || slides.length > 10 || uploads.length !== slides.length) throw invalid();
  const result: OutputFile[] = [];
  for (const [index, slide] of slides.entries()) {
    const file = uploads[index];
    if (
      !file ||
      file.originalname !== `${slide.id}.jpg` ||
      file.mimetype !== "image/jpeg" ||
      file.buffer.length > 8_000_000 ||
      (!slide.mediaId && !slide.text.trim())
    )
      throw invalid();
    const image = sharp(file.buffer, { limitInputPixels: 1080 * 1350, failOn: "warning" });
    try {
      const metadata = await image.metadata();
      if (
        metadata.format !== "jpeg" ||
        metadata.width !== 1080 ||
        metadata.height !== 1350 ||
        (metadata.orientation ?? 1) !== 1 ||
        metadata.space !== "srgb" ||
        metadata.exif ||
        metadata.xmp ||
        metadata.iptc ||
        file.buffer.readUInt16BE(file.buffer.length - 2) !== 0xffd9
      )
        throw invalid();
      // Force a complete decode before storing the exact preview bytes.
      await image.stats();
    } catch {
      throw invalid();
    }
    result.push({ bytes: file.buffer, mimeType: "image/jpeg", width: 1080, height: 1350 });
  }
  return result;
}
