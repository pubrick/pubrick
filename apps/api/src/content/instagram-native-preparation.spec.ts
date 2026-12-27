import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { expect, it } from "vitest";
import { carouselOutputFiles } from "./instagram-native-files";

it("binds two composed JPEGs to the saved slide order and refuses missing or reordered frames", async () => {
  const ids = [randomUUID(), randomUUID()];
  const slides = ids.map((id) => ({ id, text: "Ceramics", mediaId: null }));
  const buffer = await sharp({
    create: { width: 1080, height: 1350, channels: 3, background: "blue" },
  })
    .jpeg()
    .toBuffer();
  const files = ids.map((id) => ({ originalname: `${id}.jpg`, mimetype: "image/jpeg", buffer }));
  const result = await carouselOutputFiles(slides, files);
  expect(result.map((r) => r.mimeType)).toEqual(["image/jpeg", "image/jpeg"]);
  await expect(carouselOutputFiles(slides, files.slice(1))).rejects.toThrow();
  await expect(carouselOutputFiles(slides, [...files].reverse())).rejects.toThrow();
  const [first, second] = files;
  if (!first || !second) throw new Error("Missing test files");
  await expect(
    carouselOutputFiles(slides, [{ ...first, buffer: Buffer.from("broken") }, second]),
  ).rejects.toThrow();
});
