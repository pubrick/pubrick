import { guardedFetch } from "guarded-fetch";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LINKEDIN_API_VERSION, linkedinPublisher } from "./linkedin.js";
import { readLinkedinPageStatistics } from "./linkedin-insights.js";

vi.mock("guarded-fetch", async (original) => ({
  ...(await original<typeof import("guarded-fetch")>()),
  guardedFetch: vi.fn(),
}));
const target = "urn:li:organization:17";
const post = "urn:li:share:234";
const credentials = {
  accessToken: "fixture-token",
  authorUrn: target,
  memberUrn: "urn:li:person:admin",
};
const options = { linkedin: { clientId: "test", clientSecret: "test-secret" } };
const read = (urn = post) => readLinkedinPageStatistics(credentials, target, urn, options);
const entry = {
  organizationalEntity: target,
  share: post,
  totalShareStatistics: { impressionCount: 34, likeCount: 0, commentCount: 2, shareCount: 1 },
};
function respond(elements: unknown[], status = 200) {
  vi.spyOn(linkedinPublisher, "verify").mockResolvedValue({ ok: true, target, account: "Studio" });
  vi.mocked(guardedFetch).mockResolvedValueOnce(Response.json({ elements }, { status }));
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});
describe("LinkedIn Page statistics", () => {
  it.each(["share", "ugcPost"])(
    "requests one %s under the saved Page and preserves true zeroes",
    async (type) => {
      const urn = `urn:li:${type}:234`;
      respond([{ ...entry, share: undefined, [type]: urn }]);
      expect(await read(urn)).toEqual({
        views: null,
        impressions: 34,
        likes: 0,
        comments: 2,
        shares: 1,
      });
      expect(guardedFetch).toHaveBeenCalledWith(
        `https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=urn%3Ali%3Aorganization%3A17&${type}s=List(urn%3Ali%3A${type}%3A234)`,
        expect.objectContaining({
          method: "GET",
          followRedirects: false,
          httpsOnly: true,
          headers: expect.objectContaining({
            "LinkedIn-Version": LINKEDIN_API_VERSION,
            Authorization: "Bearer fixture-token",
          }),
        }),
      );
    },
  );
  it("refuses personal, mismatched and malformed destinations before reading", async () => {
    const verify = vi
      .spyOn(linkedinPublisher, "verify")
      .mockResolvedValue({ ok: false, reason: "expired" });
    expect(await read("urn:li:activity:18")).toBeNull();
    expect(
      await readLinkedinPageStatistics(credentials, "urn:li:organization:18", post, options),
    ).toBeNull();
    expect(
      await readLinkedinPageStatistics(
        { accessToken: "secret", authorUrn: "urn:li:person:a" },
        "urn:li:person:a",
        post,
        options,
      ),
    ).toBeNull();
    expect(verify).not.toHaveBeenCalled();
    expect(await read()).toBeNull();
    expect(guardedFetch).not.toHaveBeenCalled();
  });
  it("rejects ambiguous, mismatched and aggregate rows", async () => {
    for (const entries of [
      [{ ...entry, share: undefined }],
      [{ ...entry, organizationalEntity: "urn:li:organization:18" }],
      [{ ...entry, share: "urn:li:share:267" }],
      [entry, entry],
    ]) {
      respond(entries);
      await expect(read()).rejects.toThrow("LinkedIn statistics");
    }
  });
  it("does not invent missing observations, including negative net likes", async () => {
    respond([]);
    expect(await read()).toBeNull();
    respond([
      {
        ...entry,
        totalShareStatistics: { commentCount: 1, likeCount: -1, shareCount: 2147483648 },
      },
    ]);
    expect(await read()).toEqual({
      views: null,
      impressions: null,
      likes: null,
      comments: 1,
      shares: null,
    });
    respond([], 403);
    expect(await read()).toBeNull();
    respond([], 429);
    await expect(read()).rejects.toThrow("LinkedIn statistics unavailable");
  });
});
