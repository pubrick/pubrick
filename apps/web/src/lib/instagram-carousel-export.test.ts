import { Blob as NativeBlob } from "node:buffer";
import { strFromU8, unzipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildCarouselZip,
  CarouselTextOverflowError,
  renderCarouselSlide,
} from "./instagram-carousel-export";

function mockCanvas() {
  const context = {
    font: "",
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    fillText: vi.fn(),
    measureText(text: string) {
      return { width: Array.from(text).length * Number(this.font.match(/(\d+)px/)?.[1] ?? 10) };
    },
  };
  const getContext = vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockReturnValue(context as unknown as CanvasRenderingContext2D);
  const encode = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation((callback, type) => callback(new Blob(["jpeg"], { type })));
  return { context, getContext, encode };
}

beforeEach(() => vi.stubGlobal("Blob", NativeBlob));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Instagram carousel rendering", () => {
  it("writes the whole slide, including an unbroken multilingual word, to a portrait JPEG", async () => {
    const { context, getContext, encode } = mockCanvas();
    const text = "陶".repeat(140);
    const blob = await renderCarouselSlide({ text, mediaId: null }, 2, 4);
    expect(blob.type).toBe("image/jpeg");
    const canvas = getContext.mock.contexts[0] as HTMLCanvasElement;
    expect([canvas.width, canvas.height]).toEqual([1080, 1350]);
    const lines = context.fillText.mock.calls.filter(([line]) => line.includes("陶"));
    expect(lines.map(([line]) => line).join("")).toBe(text);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every(([, x, y]) => x >= 0 && y > 0 && y < 1350)).toBe(true);
    expect(encode).toHaveBeenCalledWith(expect.any(Function), "image/jpeg", expect.any(Number));
  });

  it("loads the private image, crops its center and releases the decoded bitmap", async () => {
    const { context } = mockCanvas();
    const bitmap = { width: 2000, height: 500, close: vi.fn() };
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(new Response("jpeg", { headers: { "content-type": "image/jpeg" } })),
    );
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue(bitmap));
    await renderCarouselSlide({ text: "Clay cup", mediaId: "photo-id" }, 1, 2);
    expect(fetch).toHaveBeenCalledWith(
      "/api/media/photo-id/file",
      expect.objectContaining({ credentials: "same-origin" }),
    );
    const [image, sx, sy, sw, sh, dx, dy, dw, dh] = context.drawImage.mock.calls[0] ?? [];
    expect(image).toBe(bitmap);
    expect(sx + sw / 2).toBeCloseTo(1000);
    expect(sy + sh / 2).toBeCloseTo(250);
    expect(sw / sh).toBeCloseTo(dw / dh);
    expect([dx, dy, dw]).toEqual([0, 0, 1080]);
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it("rejects inaccessible and undecodable assets instead of exporting a missing photo", async () => {
    const { encode } = mockCanvas();
    const get = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response("bad", { headers: { "content-type": "image/jpeg" } }));
    vi.stubGlobal("fetch", get);
    vi.stubGlobal("createImageBitmap", vi.fn().mockRejectedValue(new Error("Unsupported image")));
    const slide = { text: "Cup", mediaId: "bad" };
    await expect(renderCarouselSlide(slide, 1, 2)).rejects.toThrow();
    await expect(renderCarouselSlide(slide, 1, 2)).rejects.toThrow();
    expect(encode).not.toHaveBeenCalled();
  });

  it("refuses an overflowing layout instead of clipping the remaining lines", async () => {
    const { encode } = mockCanvas();
    const text = Array.from({ length: 60 }, () => "a").join("\n");
    await expect(renderCarouselSlide({ text, mediaId: null }, 1, 2)).rejects.toBeInstanceOf(
      CarouselTextOverflowError,
    );
    expect(encode).not.toHaveBeenCalled();
  });

  it("refuses a failed canvas encoding", async () => {
    const { encode } = mockCanvas();
    encode.mockImplementation((cb) => cb(null));
    await expect(renderCarouselSlide({ text: "Cup", mediaId: null }, 1, 2)).rejects.toThrow();
  });
});

describe("Instagram carousel package", () => {
  it("preserves the displayed JPEG bytes, order and UTF-8 caption", async () => {
    const images = [
      [255, 216, 1, 255, 217],
      [255, 216, 2, 255, 217],
    ].map((bytes) => new Blob([Uint8Array.from(bytes)], { type: "image/jpeg" }));
    const zip = await buildCarouselZip(images, "Керамика\n手作り");
    expect(zip.type).toBe("application/zip");
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files)).toEqual(["01.jpg", "02.jpg", "caption.txt"]);
    expect(Array.from(files["01.jpg"] ?? [])).toEqual([255, 216, 1, 255, 217]);
    expect(Array.from(files["02.jpg"] ?? [])).toEqual([255, 216, 2, 255, 217]);
    expect(strFromU8(files["caption.txt"] ?? new Uint8Array())).toBe("Керамика\n手作り");
  });
});
