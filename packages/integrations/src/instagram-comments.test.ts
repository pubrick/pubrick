import { guardedFetch } from "guarded-fetch";
import { beforeEach, expect, it, vi } from "vitest";
import { readInstagramComments } from "./instagram-comments.js";

vi.mock("guarded-fetch", async (original) => ({
  ...(await original<typeof import("guarded-fetch")>()),
  guardedFetch: vi.fn(),
}));
const fetcher = vi.mocked(guardedFetch);
const grant = {
  accessToken: "fixture-token",
  accountId: "88",
  scopes: "instagram_business_basic instagram_business_manage_comments",
  expiresAt: "2099-01-01T00:00:00Z",
};
const call = (after: string | null = null) =>
  readInstagramComments(grant, "instagram:88", "17999999999999999", after);
const message = {
  id: "17890000000000001",
  text: "A glaze?",
  timestamp: "2026-01-02T03:04:05+0000",
  username: "artist",
};
beforeEach(() => fetcher.mockReset());
it("reads bounded comments at the fixed origin and never follows provider URLs", async () => {
  fetcher.mockResolvedValueOnce(
    Response.json({
      data: [message, message, { id: "123", timestamp: message.timestamp }],
      paging: { next: "https://other.invalid/private", cursors: { after: "opaque+value=" } },
    }),
  );
  const page = await call();
  expect(page.messages).toEqual([
    {
      id: message.id,
      body: "A glaze?",
      bodyTruncated: false,
      username: "artist",
      publishedAt: new Date("2026-01-02T03:04:05Z"),
    },
  ]);
  expect(page.after).toBe("opaque+value=");
  fetcher.mockResolvedValueOnce(Response.json({ data: [], paging: { cursors: { after: "end" } } }));
  expect((await call(page.after)).after).toBeNull();
  const [address, options] = fetcher.mock.calls[1] ?? [];
  const url = new URL(String(address));
  expect(url.origin + url.pathname).toBe(
    "https://graph.instagram.com/v26.0/17999999999999999/comments",
  );
  expect(Object.fromEntries(url.searchParams)).toEqual({
    fields: "id,text,timestamp,username",
    limit: "50",
    after: "opaque+value=",
  });
  expect(options).toMatchObject({
    method: "GET",
    followRedirects: false,
    headers: { Authorization: "Bearer fixture-token" },
  });
});
it("refuses expired or unrelated grants and malformed pages", async () => {
  for (const patch of [
    { scopes: "instagram_business_manage_comments_extra" },
    { accountId: "99" },
    { expiresAt: "2020-01-01T00:00:00Z" },
  ]) {
    await expect(
      readInstagramComments({ ...grant, ...patch }, "instagram:88", "123", null),
    ).rejects.toThrow();
  }
  expect(fetcher).not.toHaveBeenCalled();
  for (const data of [
    [{ ...message, id: 123 }],
    [{ ...message, timestamp: "yesterday" }],
    Array(51).fill(message),
  ]) {
    fetcher.mockResolvedValueOnce(Response.json({ data }));
    await expect(call()).rejects.toThrow();
  }
});
