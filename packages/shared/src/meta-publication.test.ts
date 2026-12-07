import { describe, expect, it } from "vitest";
import {
  frozenMetaPublicationInputSchema,
  META_PUBLICATION_PHASES,
  META_PUBLICATION_QUEUE_OPTIONS,
  metaPublicationIdentitySchema,
} from "./meta-publication.js";

describe("frozen Meta delivery contracts", () => {
  it("keeps public send intent separate from unknown nonpublic preparation", () => {
    expect(META_PUBLICATION_PHASES).toContain("preparation_unknown");
    expect(META_PUBLICATION_PHASES).toContain("final_unknown");
    expect(META_PUBLICATION_PHASES).toContain("published_without_receipt");
    expect(META_PUBLICATION_QUEUE_OPTIONS.retryLimit).toBe(0);
  });
  it.each(["url", "accessToken", "imageCapability", "video"])(
    "refuses %s in the immutable exported input",
    (field) => {
      expect(
        frozenMetaPublicationInputSchema.safeParse({
          version: 1,
          platform: "threads",
          text: "Reviewed text",
          [field]: "secret",
        }).success,
      ).toBe(false);
    },
  );
  it("preserves exact reviewed text instead of trimming or replacing it", () => {
    const text = "  literal & text\n\n";
    expect(
      frozenMetaPublicationInputSchema.parse({ version: 1, platform: "threads", text }).text,
    ).toBe(text);
  });
  it("rejects a missing generation fence or unknown input version", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(
      metaPublicationIdentitySchema.safeParse({
        orgId: "o1",
        brandId: id,
        adaptationId: id,
        channelId: id,
        attempt: 1,
        inputHash: "a".repeat(64),
        target: "threads:12345",
      }).success,
    ).toBe(false);
    expect(
      frozenMetaPublicationInputSchema.safeParse({ version: 2, platform: "threads", text: "Text" })
        .success,
    ).toBe(false);
  });
});

describe("prepared Instagram publication identity", () => {
  const slide = {
    mediaId: "00000000-0000-4000-8000-000000000001",
    sha256: "1".repeat(64),
    mimeType: "image/jpeg",
    width: 1080,
    height: 1350,
    byteSize: 1234,
  };
  const other = { ...slide, mediaId: "00000000-0000-4000-8000-000000000002" };
  const input = { version: 1, platform: "instagram_native", text: "caption" };
  const carousel = { format: "carousel", revision: 1, assets: [slide, other] };
  const reel = {
    format: "reel",
    revision: 4,
    assets: [{ ...slide, mimeType: "video/mp4", width: 720, height: 1280 }],
  };
  it("admits rendered carousels in order and one portrait Reel", () => {
    for (const selection of [carousel, reel]) {
      const expected = { ...input, instagramPublication: selection };
      expect(frozenMetaPublicationInputSchema.parse(expected)).toEqual(expected);
    }
  });
  it("refuses ambiguous, unrendered and duplicate assets", () => {
    for (const selection of [
      { ...carousel, assets: [slide] },
      { ...carousel, assets: [slide, slide] },
      { ...reel, assets: [slide] },
      { ...carousel, revision: 0 },
    ])
      expect(
        frozenMetaPublicationInputSchema.safeParse({ ...input, instagramPublication: selection })
          .success,
      ).toBe(false);
    expect(
      frozenMetaPublicationInputSchema.safeParse({
        ...input,
        image: slide,
        instagramPublication: carousel,
      }).success,
    ).toBe(false);
    expect(
      frozenMetaPublicationInputSchema.safeParse({
        ...input,
        platform: "threads",
        instagramPublication: carousel,
      }).success,
    ).toBe(false);
  });
});
