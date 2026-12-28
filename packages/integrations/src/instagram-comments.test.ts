import { guardedFetch } from "guarded-fetch";
import { beforeEach, expect, it, vi } from "vitest";
import { inspectInstagramComment, readInstagramComments, writeInstagramComment } from "./index.js";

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
  hidden: false,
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
      hidden: false,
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
    fields: "id,text,timestamp,username,hidden",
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

it("keeps unavailable visibility distinct from visible comments", async () => {
  fetcher.mockResolvedValueOnce(
    Response.json({
      data: [true, false, undefined, null, "false"].map((hidden, i) => ({
        ...message,
        id: String(i + 1),
        hidden,
      })),
    }),
  );
  expect((await call()).messages.map((row) => row.hidden)).toEqual([true, false, null, null, null]);
});

const media = { id: "17999999999999999" };
const snapshot = { ...message, media };
const target = "instagram:88";
const address = "https://graph.instagram.com/v26.0/17890000000000001";
const inspect = () => inspectInstagramComment(grant, target, media.id, message.id);
const reply = { action: "reply", body: "Thanks & yes!" } as const;
const write = (input: Parameters<typeof writeInstagramComment>[4]) =>
  writeInstagramComment(grant, target, media.id, message.id, input);

it("reads the complete trimmed text and visibility of the saved top-level comment", async () => {
  const body = "A".repeat(4001);
  fetcher.mockResolvedValueOnce(Response.json({ ...snapshot, text: ` ${body} `, hidden: true }));
  await expect(inspect()).resolves.toEqual({ body, hidden: true });
  const [url, options] = fetcher.mock.calls[0] ?? [];
  const parsed = new URL(String(url));
  expect(parsed.origin + parsed.pathname).toBe(address);
  expect(Object.fromEntries(parsed.searchParams)).toEqual({
    fields: "id,media,parent_id,text,hidden,user",
  });
  expect(options).toMatchObject({
    method: "GET",
    followRedirects: false,
    headers: { Authorization: "Bearer fixture-token" },
  });
});

it("identifies an account owner's comment before offering moderation", async () => {
  for (const user of ["88", { id: "88" }]) {
    fetcher.mockResolvedValueOnce(Response.json({ ...snapshot, user }));
    await expect(inspect()).resolves.toMatchObject({ owner: true });
  }
});
it("refuses a different comment, reply, media or unverifiable snapshot", async () => {
  for (const patch of [
    { id: "123" },
    { parent_id: "123" },
    { parent_id: null },
    { media: { id: "123" } },
    { media: undefined },
    { text: undefined },
    { text: " " },
    { text: "bad\0text" },
    { hidden: undefined },
    { hidden: "false" },
    { hidden: null },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json({ ...snapshot, ...patch }));
    await expect(inspect()).rejects.toThrow("Invalid Instagram comment");
  }
});

it("rechecks the grant and destination before both inspection and dispatch", async () => {
  for (const [credentials, destination, mediaId, commentId] of [
    [
      { ...grant, scopes: "instagram_business_basic instagram_business_manage_comments_extra" },
      target,
      media.id,
      message.id,
    ],
    [{ ...grant, scopes: "instagram_business_manage_comments" }, target, media.id, message.id],
    [{ ...grant, expiresAt: undefined }, target, media.id, message.id],
    [{ ...grant, expiresAt: "2020-01-01T00:00:00Z" }, target, media.id, message.id],
    [grant, "instagram:99", media.id, message.id],
    [grant, target, "../me", message.id],
    [grant, target, media.id, "1/replies"],
  ] as const) {
    await expect(
      inspectInstagramComment(credentials, destination, mediaId, commentId),
    ).rejects.toThrow("access unavailable");
    await expect(
      writeInstagramComment(credentials, destination, mediaId, commentId, reply),
    ).resolves.toEqual({ status: "failed" });
  }
  expect(fetcher).not.toHaveBeenCalled();
});

it("posts one public reply as JSON and returns only the new ID", async () => {
  const id = "17890000000000002";
  fetcher.mockResolvedValueOnce(Response.json({ id, other: "private" }));
  await expect(write(reply)).resolves.toEqual({ status: "sent", externalId: id });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith(
    `${address}/replies`,
    expect.objectContaining({
      method: "POST",
      followRedirects: false,
      headers: expect.objectContaining({
        Authorization: "Bearer fixture-token",
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ message: reply.body }),
    }),
  );
});

it.each(["hide", "show"] as const)("verifies visibility after %s", async (action) => {
  const hidden = action === "hide";
  fetcher
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockResolvedValueOnce(Response.json({ ...snapshot, hidden }));
  await expect(write({ action })).resolves.toEqual({ status: "sent", externalId: null });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher).toHaveBeenNthCalledWith(
    1,
    address,
    expect.objectContaining({
      method: "POST",
      body: JSON.stringify({ hide: hidden }),
    }),
  );
  expect(fetcher).toHaveBeenNthCalledWith(
    2,
    expect.stringContaining(`${address}?`),
    expect.objectContaining({ method: "GET" }),
  );
});

const refusal = (code: number, status: number) =>
  Response.json(
    {
      error: { code, type: "OAuthException", message: "private" },
    },
    { status },
  );

it("keeps an unconfirmed visibility change unknown even after a definitive read refusal", async () => {
  for (const check of [
    Response.json(snapshot),
    Response.json({ ...snapshot, hidden: true, id: "123" }),
    refusal(190, 400),
  ]) {
    fetcher.mockResolvedValueOnce(Response.json({ success: true })).mockResolvedValueOnce(check);
    await expect(write({ action: "hide" })).resolves.toEqual({ status: "unknown" });
  }
  expect(fetcher).toHaveBeenCalledTimes(6);
});

it("requires a positive acknowledgment for moderation and a new positive ID for replies", async () => {
  for (const receipt of [{}, { success: "true" }, { success: false }]) {
    fetcher.mockResolvedValueOnce(Response.json(receipt));
    await expect(write({ action: "hide" })).resolves.toEqual({ status: "unknown" });
  }
  for (const receipt of [
    {},
    { id: 123 },
    { id: "0" },
    { id: message.id },
    { id: "123", error: {} },
  ]) {
    fetcher.mockResolvedValueOnce(Response.json(receipt));
    await expect(write(reply)).resolves.toEqual({ status: "unknown" });
  }
  expect(fetcher).toHaveBeenCalledTimes(8);
});

it("never retries and distinguishes Graph refusals from lost or ambiguous responses", async () => {
  for (const response of [refusal(190, 400), refusal(4, 429)]) {
    fetcher.mockResolvedValueOnce(response);
    await expect(write(reply)).resolves.toEqual({ status: "failed" });
  }
  for (const response of [
    refusal(190, 500),
    refusal(555, 400),
    new Response("bad gateway", { status: 403 }),
  ]) {
    fetcher.mockResolvedValueOnce(response);
    await expect(write(reply)).resolves.toEqual({ status: "unknown" });
  }
  fetcher.mockRejectedValueOnce(new Error("timeout"));
  await expect(write(reply)).resolves.toEqual({ status: "unknown" });
  expect(fetcher).toHaveBeenCalledTimes(6);
});
