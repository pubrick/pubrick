import { randomUUID } from "node:crypto";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  assembleLinkedinPdf,
  LinkedinSlideTextOverflowError,
  renderLinkedinSlide,
} from "./linkedin-pdf-render";

let root: string;
const mediaId = randomUUID();
const text = {
  text: 'People & ideas <span foreground="red">test</span>\nПланы на год',
  mediaId: null,
};
const photo = { text: "", mediaId };
vi.mock("../media/media.repository", () => ({
  mediaPath: (id: string) => join(root, `${id}.jpg`),
  IMAGE_MAX_UPLOAD_BYTES: 10 * 1024 * 1024,
}));

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "pubrick-linkedin-pdf-"));
  await sharp({ create: { width: 1200, height: 400, channels: 3, background: "#ff0000" } })
    .composite([
      {
        input: { create: { width: 720, height: 400, channels: 3, background: "#008000" } },
        left: 240,
        top: 0,
      },
    ])
    .jpeg()
    .toFile(join(root, `${mediaId}.jpg`));
});
afterAll(async () => {
  await rm(root, { force: true, recursive: true });
});

async function region(image: Buffer, top: number, height: number) {
  return sharp(image).extract({ left: 80, width: 920, top, height }).raw().toBuffer();
}
describe("LinkedIn canonical slide renderer", () => {
  it("composes escaped multilingual copy, cream paper, rule and one-based page numbers", async () => {
    const first = await renderLinkedinSlide(text, 1, 2);
    const second = await renderLinkedinSlide(text, 2, 2);
    expect(await sharp(first).metadata()).toMatchObject({
      width: 1080,
      height: 1350,
      format: "jpeg",
      space: "srgb",
    });
    expect((await region(first, 0, 1200)).equals(await region(second, 0, 1200))).toBe(true);
    expect((await region(first, 1240, 80)).equals(await region(second, 1240, 80))).toBe(false);
    const [r, g, b] = await region(first, 0, 1);
    expect(Math.abs((r ?? 0) - 246)).toBeLessThan(4);
    expect(Math.abs((g ?? 0) - 241)).toBeLessThan(4);
    expect(Math.abs((b ?? 0) - 231)).toBeLessThan(4);
    expect((await region(first, 1227, 2)).every((v) => v < 180)).toBe(true);
    const copy = await region(first, 360, 600);
    expect(copy.some((v) => v < 80)).toBe(true);
    expect(copy.some((v, i) => i % 3 === 0 && v > 180 && (copy[i + 1] ?? 255) < 100)).toBe(false);
  });
  it("crops a wide photo from the center and reserves space for the copy", async () => {
    for (const [slide, height] of [
      [photo, 1206],
      [{ ...photo, text: "Hello" }, 660],
    ] as const) {
      const image = await renderLinkedinSlide(slide, 1, 2);
      const pixels = await region(image, height - 20, 1);
      expect(pixels.every((v, i) => (i % 3 === 1 ? v > 110 : v < 20))).toBe(true);
      expect((await region(image, height + 10, 1)).every((v) => v > 210)).toBe(true);
    }
  });
  it("fits long unbroken words and refuses overflow instead of clipping it", async () => {
    await expect(
      renderLinkedinSlide({ ...photo, text: "W".repeat(140) }, 1, 2),
    ).resolves.toBeInstanceOf(Buffer);
    await expect(
      renderLinkedinSlide({ ...photo, text: "a\n".repeat(40) }, 1, 2),
    ).rejects.toBeInstanceOf(LinkedinSlideTextOverflowError);
  });
  it.each([
    [0, 2],
    [1, 1],
    [3, 2],
    [1, 11],
    [1.5, 2],
  ])("rejects page %i of %i", async (position, total) => {
    await expect(renderLinkedinSlide(text, position, total)).rejects.toThrow();
  });
  it("rejects invalid slides and unreadable local inputs without disclosing paths or copy", async () => {
    const other = randomUUID();
    await symlink(join(root, `${mediaId}.jpg`), join(root, `${other}.jpg`));
    const malformed = randomUUID();
    await writeFile(join(root, `${malformed}.jpg`), "not an image");
    for (const slide of [
      { ...photo, mediaId: "../secret" },
      { ...photo, mediaId: randomUUID() },
      { ...photo, mediaId: other },
      { ...photo, mediaId: malformed },
      { text: " ", mediaId: null },
      { text: "secret".repeat(30), mediaId: null },
    ]) {
      const error = await renderLinkedinSlide(slide, 1, 2).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      expect(String(error)).not.toContain(root);
      expect(String(error)).not.toContain("secret");
    }
  });
  it("embeds exact reviewed JPEGs in a byte-stable, titled, ordered 4:5 document", async () => {
    const first = await renderLinkedinSlide(text, 1, 2);
    const last = await renderLinkedinSlide(photo, 2, 2);
    const pdf = assembleLinkedinPdf([first, last], "Review (2026)");
    const binary = pdf.toString("latin1");
    expect(binary.startsWith("%PDF-")).toBe(true);
    expect(binary).toContain("/CreationDate (D:20000101000000+00'00')");
    expect((await renderLinkedinSlide(text, 1, 2)).equals(first)).toBe(true);
    expect(binary.match(/\/Type \/Page\b/g)).toHaveLength(2);
    expect(binary).toContain("/MediaBox [0 0 540. 675.]");
    expect(binary).toContain("/Title (Review \\(2026\\))");
    expect(pdf.indexOf(first)).toBeGreaterThan(0);
    expect(pdf.indexOf(last)).toBeGreaterThan(pdf.indexOf(first));
    expect(assembleLinkedinPdf([first, last], "Review (2026)").equals(pdf)).toBe(true);
    expect(assembleLinkedinPdf([last, first], "Review (2026)").equals(pdf)).toBe(false);
    expect(assembleLinkedinPdf([first, last], "Renamed").equals(pdf)).toBe(false);
  });
  it("accepts only generated full-size slide JPEGs, a valid title and 2–10 pages", async () => {
    const image = await renderLinkedinSlide(text, 1, 2);
    const small = await sharp(image).resize(60).jpeg().toBuffer();
    for (const images of [
      [image],
      Array(11).fill(image),
      [small, image],
      [image, Buffer.from("fake")],
      [image, image.subarray(0, -2)],
    ])
      expect(() => assembleLinkedinPdf(images, "Review")).toThrow();
    expect(() => assembleLinkedinPdf([image, image], " ")).toThrow();
  });
});
