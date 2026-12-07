import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { instagramCarouselSaveSchema } from "./instagram-carousel.js";

const slide = () => ({ id: randomUUID(), text: "Clay from our studio.", mediaId: null });
const draft = { expectedRevision: 0, caption: "", slides: [slide(), slide()] };

describe("Instagram carousel draft contract", () => {
  it("accepts a text-only draft with stable slide IDs", () => {
    expect(instagramCarouselSaveSchema.parse(draft)).toEqual(draft);
  });
  it.each([
    { slides: [slide()] },
    { slides: Array.from({ length: 11 }, slide) },
    { slides: [draft.slides[0], draft.slides[0]] },
    { slides: [{ ...slide(), text: "x".repeat(141) }, slide()] },
    { slides: [{ ...slide(), mediaId: "external URL" }, slide()] },
    { caption: "x".repeat(2201) },
    { expectedRevision: -1 },
  ])("refuses invalid draft %o", (change) => {
    expect(instagramCarouselSaveSchema.safeParse({ ...draft, ...change }).success).toBe(false);
  });
});
