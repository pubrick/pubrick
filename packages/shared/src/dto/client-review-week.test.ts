import { describe, expect, it } from "vitest";
import { clientReviewWeekCreateSchema } from "./client-review.js";

describe("week review invitations", () => {
  const monday = { itemId: "7a2f09e5-e05b-441c-a891-382f05b896f2", day: "2025-12-29" };
  const sunday = {
    itemId: "3cf49da2-86d5-47af-928f-e18244ca80cb",
    day: "2026-01-04",
    stories: true,
  };
  it("keeps all days in the same Monday–Sunday week across a year boundary", () => {
    const items = [sunday, monday];
    expect(clientReviewWeekCreateSchema.parse({ items })).toEqual({ items, expiresInHours: 72 });
  });
  it("distinguishes a saved LinkedIn revision from the original, never from Stories alone", () => {
    const pdf = { ...monday, linkedinDocument: true, linkedinRevision: 2 };
    expect(clientReviewWeekCreateSchema.parse({ items: [monday, pdf] }).items).toEqual([
      monday,
      pdf,
    ]);
    for (const items of [
      [pdf, pdf],
      [{ ...pdf, stories: true }],
      [{ ...monday, linkedinDocument: true }],
      [{ ...monday, linkedinRevision: 2 }],
    ])
      expect(clientReviewWeekCreateSchema.safeParse({ items }).success).toBe(false);
  });
  it("rejects repeated posts, impossible dates and mixed weeks", () => {
    for (const second of [
      monday,
      { ...sunday, day: "2026-02-29" },
      { ...sunday, day: "2026-01-05" },
    ]) {
      expect(clientReviewWeekCreateSchema.safeParse({ items: [monday, second] }).success).toBe(
        false,
      );
    }
  });
});
