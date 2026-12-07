import { strToU8, zipSync } from "fflate";

const WIDTH = 1080;
const HEIGHT = 1350;
const INSET = 80;
const TEXT_WIDTH = WIDTH - 2 * INSET;
const paper = "#f6f1e7";
const ink = "#25251e";

export class CarouselTextOverflowError extends Error {
  constructor() {
    super("Slide text does not fit. Shorten it or remove line breaks.");
    this.name = "CarouselTextOverflowError";
  }
}

type Slide = { text: string; mediaId: string | null };

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** Keep words together where possible, and never split an emoji or combining sequence. */
function wrap(context: CanvasRenderingContext2D, text: string): string[] {
  const lines: string[] = [];
  for (const paragraph of text.trim().split(/\r?\n/)) {
    let line = "";
    for (const word of paragraph.split(/\s+/u).filter(Boolean)) {
      const joined = line ? `${line} ${word}` : word;
      if (context.measureText(joined).width <= TEXT_WIDTH) {
        line = joined;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      for (const { segment } of graphemes.segment(word)) {
        if (line && context.measureText(line + segment).width > TEXT_WIDTH) {
          lines.push(line);
          line = "";
        }
        line += segment;
      }
    }
    lines.push(line);
  }
  return lines;
}

function drawCopy(context: CanvasRenderingContext2D, text: string, top: number, bottom: number) {
  for (let size = 94; size >= 36; size -= 2) {
    context.font = `600 ${size}px Georgia, "Times New Roman", serif`;
    const lines = wrap(context, text);
    const lineHeight = Math.ceil(1.24 * size);
    if (lines.length * lineHeight > bottom - top) continue;
    if (lines.some((line) => context.measureText(line).width > TEXT_WIDTH)) continue;
    context.fillStyle = ink;
    context.textBaseline = "alphabetic";
    const baseline = top + (bottom - top - lines.length * lineHeight) / 2 + size;
    lines.forEach((line, index) => {
      context.fillText(line, INSET, baseline + lineHeight * index);
    });
    return;
  }
  throw new CarouselTextOverflowError();
}

async function drawPhoto(context: CanvasRenderingContext2D, mediaId: string, height: number) {
  const response = await fetch(`/api/media/${encodeURIComponent(mediaId)}/file`, {
    credentials: "same-origin",
    cache: "no-store",
  });
  if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "image/jpeg") {
    throw new Error("The selected slide photo could not be loaded.");
  }
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const scale = Math.max(WIDTH / bitmap.width, height / bitmap.height);
    const sw = WIDTH / scale;
    const sh = height / scale;
    context.drawImage(
      bitmap,
      (bitmap.width - sw) / 2,
      (bitmap.height - sh) / 2,
      sw,
      sh,
      0,
      0,
      WIDTH,
      height,
    );
  } finally {
    bitmap.close();
  }
}

/** Display this exact JPEG as the preview and pass it unchanged into buildCarouselZip. */
export async function renderCarouselSlide(
  slide: Slide,
  position: number,
  total: number,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas is unavailable.");

  context.fillStyle = paper;
  context.fillRect(0, 0, WIDTH, HEIGHT);
  const photoHeight = slide.mediaId ? (slide.text.trim() ? 660 : HEIGHT - 144) : 0;
  if (slide.mediaId) await drawPhoto(context, slide.mediaId, photoHeight);
  if (slide.text.trim()) drawCopy(context, slide.text, photoHeight + INSET, HEIGHT - 180);

  context.fillStyle = "#877b6b";
  context.fillRect(INSET, HEIGHT - 123, TEXT_WIDTH, 2);
  context.fillStyle = ink;
  context.font = "500 29px system-ui, sans-serif";
  context.textBaseline = "alphabetic";
  context.fillText(
    `${String(position).padStart(2, "0")} / ${String(total).padStart(2, "0")}`,
    INSET,
    HEIGHT - 65,
  );
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob?.type === "image/jpeg" && blob.size) resolve(blob);
        else reject(new Error("The slide could not be encoded as JPEG."));
      },
      "image/jpeg",
      0.92,
    );
  });
}

export async function buildCarouselZip(images: Blob[], caption: string): Promise<Blob> {
  if (images.length < 2) throw new Error("A carousel requires at least two slides.");
  const files: Record<string, Uint8Array> = {};
  for (const [index, image] of images.entries()) {
    if (image.type !== "image/jpeg" || image.size === 0) throw new Error("Missing slide JPEG.");
    files[`${String(index + 1).padStart(2, "0")}.jpg`] = new Uint8Array(await image.arrayBuffer());
  }
  files["caption.txt"] = strToU8(caption);
  const zip = zipSync(files, { level: 0 });
  return new Blob([Uint8Array.from(zip).buffer], { type: "application/zip" });
}
