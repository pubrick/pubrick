import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import {
  INSTAGRAM_CAROUSEL_LIMITS,
  type InstagramCarouselSlide,
  linkedinDocumentSchema,
} from "@pubrick/shared";
import { escape as escapeMarkup } from "html-escaper";
import { jsPDF } from "jspdf";
import pLimit from "p-limit";
import sharp, { type OverlayOptions, type Sharp } from "sharp";
import { z } from "zod";
import { IMAGE_MAX_UPLOAD_BYTES, mediaPath } from "../media/media.repository";

const WIDTH = 1080;
const HEIGHT = 1350;
const INSET = 80;
const TEXT_WIDTH = WIDTH - 2 * INSET;
const MAX_JPEG_BYTES = 8_000_000;
const paper = "#f6f1e7";
const ink = "#25251e";
const { minSlides, maxSlides, slideText } = INSTAGRAM_CAROUSEL_LIMITS;
const slideSchema = z.object({
  text: z
    .string()
    .max(slideText)
    .refine((value) => !value.includes("\0")),
  mediaId: z.uuid().nullable(),
});

export class LinkedinSlideTextOverflowError extends Error {
  constructor() {
    super("Slide text does not fit. Shorten it or remove line breaks.");
  }
}

async function photo(mediaId: string, height: number) {
  // The caller authorizes this exact brand asset. Do not follow a replacement
  // symlink or pass untrusted paths or SVG data to a decoder.
  const file = await open(
    mediaPath(mediaId),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 4 || stat.size > IMAGE_MAX_UPLOAD_BYTES)
      throw new Error("Invalid slide photo");
    const bytes = Buffer.alloc(stat.size);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (
      bytesRead !== bytes.length ||
      bytes.readUInt16BE() !== 0xffd8 ||
      bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
    )
      throw new Error("Incomplete slide photo");
    return await sharp(bytes, { limitInputPixels: 2400 * 2400, failOn: "warning" })
      .resize(WIDTH, height, { fit: "cover", position: "centre" })
      .png()
      .toBuffer();
  } finally {
    await file.close();
  }
}

function label(text: string, font: string) {
  return sharp({
    text: {
      text: `<span foreground="${ink}">${escapeMarkup(text)}</span>`,
      font,
      width: TEXT_WIDTH,
      wrap: "word-char",
      rgba: true,
      align: "left",
    },
  });
}

async function copy(text: string, top: number) {
  const available = HEIGHT - 180 - top;
  const paragraphs = text.trim().split(/\r?\n/);
  if (paragraphs.length * Math.ceil(1.24 * 36) > available)
    throw new LinkedinSlideTextOverflowError();
  const normalized = paragraphs.map((line) => line.trim().replace(/\s+/gu, " ")).join("\n");
  // Pango performs grapheme-aware line breaking. Search the same 36..94px
  // range as the browser preview without rasterizing every intermediate size.
  let low = 18;
  let high = 47;
  let best: { image: Sharp; height: number } | undefined;
  while (low <= high) {
    const step = Math.floor((low + high) / 2);
    const image = label(normalized, `Georgia,Times New Roman,serif semibold ${step * 2}`);
    const { width, height } = await image.metadata();
    if (
      width <= TEXT_WIDTH &&
      height <= available &&
      paragraphs.length * Math.ceil(1.24 * step * 2) <= available
    ) {
      best = { image, height };
      low = step + 1;
    } else high = step - 1;
  }
  if (!best) throw new LinkedinSlideTextOverflowError();
  return {
    input: await best.image.png().toBuffer(),
    left: INSET,
    top: top + Math.floor((available - best.height) / 2),
  };
}

/** Render the same JPEG for author review, guest review and PDF assembly. */
// A ten-page guest view can arrive as a single burst. Bound decoded
// image memory across guest previews, editor previews and final rendering.
const slidesInFlight = pLimit(4);
export async function renderLinkedinSlide(...args: Parameters<typeof renderPage>) {
  if (slidesInFlight.pendingCount >= 32) throw new Error("Too many pending slides");
  return slidesInFlight(() => renderPage(...args));
}

async function renderPage(
  slide: Pick<InstagramCarouselSlide, "text" | "mediaId">,
  position: number,
  total: number,
): Promise<Buffer> {
  const parsed = slideSchema.safeParse(slide);
  if (
    !Number.isInteger(total) ||
    total < minSlides ||
    total > maxSlides ||
    !Number.isInteger(position) ||
    position < 1 ||
    position > total ||
    !parsed.success ||
    (!parsed.data.mediaId && !parsed.data.text.trim())
  )
    throw new Error("Invalid LinkedIn slide");
  const { text, mediaId } = parsed.data;
  const photoHeight = mediaId ? (text.trim() ? 660 : HEIGHT - 144) : 0;
  try {
    const overlays: OverlayOptions[] = [];
    if (mediaId) overlays.push({ input: await photo(mediaId, photoHeight), top: 0, left: 0 });
    if (text.trim()) overlays.push(await copy(text, photoHeight + INSET));
    const number = await label(
      `${String(position).padStart(2, "0")} / ${String(total).padStart(2, "0")}`,
      "sans medium 29",
    )
      .png()
      .toBuffer({ resolveWithObject: true });
    overlays.push(
      {
        input: { create: { width: TEXT_WIDTH, height: 2, channels: 3, background: "#877b6b" } },
        left: INSET,
        top: HEIGHT - 123,
      },
      { input: number.data, left: INSET, top: HEIGHT - 65 - number.info.height },
    );
    return await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: paper } })
      .composite(overlays)
      .jpeg({ quality: 92 })
      .toBuffer();
  } catch (error) {
    if (error instanceof LinkedinSlideTextOverflowError) throw error;
    throw new Error("The LinkedIn slide could not be rendered");
  }
}

/** Only accepts canonical renderer output. No path, URL, HTML or user PDF enters jsPDF. */
export function assembleLinkedinPdf(images: Buffer[], title: string): Buffer {
  const name = linkedinDocumentSchema.shape.documentTitle.safeParse(title);
  if (!name.success || images.length < minSlides || images.length > maxSlides)
    throw new Error("Invalid LinkedIn document");
  const pdf = new jsPDF({
    unit: "pt",
    format: [540, 675],
    orientation: "portrait",
    compress: true,
  });
  // Override jsPDF's random identifier and local clock. The same approved
  // pages and title must have identical bytes on later downloads.
  pdf.setCreationDate("D:20000101000000+00'00'");
  pdf.setProperties({ title: name.data });
  const identity = createHash("sha256").update(name.data);
  for (const [index, image] of images.entries()) {
    if (
      !Buffer.isBuffer(image) ||
      image.length < 4 ||
      image.length > MAX_JPEG_BYTES ||
      image.readUInt16BE() !== 0xffd8 ||
      image.readUInt16BE(image.length - 2) !== 0xffd9
    )
      throw new Error("Invalid LinkedIn slide JPEG");
    const properties = pdf.getImageProperties(image);
    if (
      properties.fileType !== "JPEG" ||
      properties.width !== WIDTH ||
      properties.height !== HEIGHT
    )
      throw new Error("Unexpected LinkedIn slide format");
    if (index) pdf.addPage([540, 675], "portrait");
    pdf.addImage(image, "JPEG", 0, 0, 540, 675, `slide-${index}`);
    identity.update(image);
  }
  pdf.setFileId(identity.digest("hex").slice(0, 32));
  return Buffer.from(pdf.output("arraybuffer"));
}
