import { hashEditorialSnapshot } from "@pubrick/db";
import type { InstagramPublication } from "@pubrick/shared";
import { describe, expect, it } from "vitest";
import { postingReviewFingerprint } from "./posting-review-fingerprint";

const image = (mediaId: string) => ({
  mediaId,
  mimeType: "image/jpeg" as const,
  sha256: "a".repeat(64),
  width: 1080 as const,
  height: 1350 as const,
  byteSize: 1024,
});
const a = image("43de72c8-ff84-4f6b-a410-46df0d8cfd57");
const b = image("d66e43bb-497a-4dfb-a471-6fe44662a48b");
const ordered: InstagramPublication = { format: "carousel", revision: 1, assets: [a, b] };
const reversed: InstagramPublication = { ...ordered, assets: [b, a] };
const post = {
  title: "Clay",
  body: "The cup",
  richBody: null,
  bodyRevision: 1,
  coverMediaId: null,
  videoMediaId: null,
  imagesRevision: 0,
  status: "draft",
};
const channel = {
  id: "adaptation",
  adaptationId: "adaptation",
  channelId: "channel",
  name: "Studio",
  platform: "instagram_native",
  body: "",
  hashtags: [],
  cta: null,
  status: "pending",
  scheduledAt: null,
  attemptCount: 0,
};
const hashes = (publication?: InstagramPublication | null) => {
  const adaptation = {
    ...channel,
    ...(publication === undefined ? {} : { instagramPublication: publication }),
  };
  return [
    postingReviewFingerprint({ ...post, adaptations: [adaptation] }),
    hashEditorialSnapshot({
      ...post,
      orgId: "workspace",
      itemId: "post",
      brandId: "brand",
      images: [],
      channels: [adaptation],
    }),
  ];
};
describe("review fingerprints for prepared Instagram formats", () => {
  it("binds the ordered files and project revision on the editor and external review paths", () => {
    for (const changed of [
      reversed,
      { ...ordered, revision: 2 },
      { ...ordered, assets: [a, { ...b, sha256: "b".repeat(64) }] },
    ]) {
      const before = hashes(ordered),
        after = hashes(changed);
      expect(before[0]).not.toBe(after[0]);
      expect(before[1]).not.toBe(after[1]);
    }
  });
  it("preserves old fingerprints when no prepared format is selected", () => {
    expect(hashes(null)).toEqual(hashes());
  });
});
