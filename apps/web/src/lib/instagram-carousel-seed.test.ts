import { describe, expect, it } from "vitest";
import { seedInstagramCarousel } from "./instagram-carousel-seed";

describe("seeding a carousel from saved content", () => {
  it("keeps the studio's cover, source facts and caption editable independently", () => {
    const body = "Each cup is wheel-thrown.\nWe fire the clay twice.";
    const result = seedInstagramCarousel("Inside the studio", body);
    expect(result.caption).toBe(body);
    expect(result.slides.map((slide) => slide.text)).toEqual([
      "Inside the studio",
      "Each cup is wheel-thrown.",
      "We fire the clay twice.",
    ]);
    expect(new Set(result.slides.map((slide) => slide.id)).size).toBe(3);
    expect(result.slides.every((slide) => slide.mediaId === null)).toBe(true);
  });

  it("omits oversized statements intact and a repeated cover, and leaves room for a photo", () => {
    const long = `${"石".repeat(150)}。`;
    const result = seedInstagramCarousel("Our workshop", `Our workshop\n${long}\nSmall batches.`);
    expect(result.slides.map((slide) => slide.text)).toEqual(["Our workshop", "Small batches."]);
    expect(
      seedInstagramCarousel(null, "One source fact.").slides.map((slide) => slide.text),
    ).toEqual(["One source fact.", ""]);
  });

  it("fits the export limits without adding claims or cutting a sentence mid-claim", () => {
    const body = Array.from({ length: 100 }, (_, i) => `Studio observation number ${i}.`).join(
      "\n",
    );
    const result = seedInstagramCarousel(null, body);
    expect(result.slides).toHaveLength(10);
    expect(result.caption.length).toBeLessThanOrEqual(2200);
    expect(result.caption.endsWith(".")).toBe(true);
    expect(body.startsWith(result.caption)).toBe(true);
    expect(seedInstagramCarousel(null, "").slides.map((slide) => slide.text)).toEqual(["", ""]);
  });
});
