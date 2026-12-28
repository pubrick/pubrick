import { INSTAGRAM_INSIGHTS_SCOPE } from "@pubrick/shared";
import { guardedFetch } from "guarded-fetch";
import { beforeEach, expect, it, vi } from "vitest";
import { readInstagramMediaInsights } from "./instagram-insights.js";

vi.mock("guarded-fetch", async (original) => ({
  ...(await original<typeof import("guarded-fetch")>()),
  guardedFetch: vi.fn(),
}));
const network = vi.mocked(guardedFetch);
const grant = {
  accessToken: "synthetic-insights-token",
  accountId: "88",
  scopes: `instagram_business_basic ${INSTAGRAM_INSIGHTS_SCOPE}`,
  expiresAt: "2099-01-01T00:00:00.000Z",
};
const read = () => readInstagramMediaInsights(grant, "instagram:88", "123");
const metric = (name: string, value: number) => ({
  name,
  period: "lifetime",
  id: `123/insights/${name}/lifetime`,
  values: [{ value }],
});
beforeEach(() => network.mockReset());
it("uses the reviewed media ID and a fixed authenticated GET for organic counters", async () => {
  network.mockResolvedValueOnce(
    Response.json({ data: [metric("likes", 0), metric("views", 35), metric("shares", 2)] }),
  );
  expect(await read()).toEqual({ likes: 0, comments: null, views: 35, shares: 2 });
  expect(network).toHaveBeenCalledWith(
    "https://graph.instagram.com/v26.0/123/insights?metric=views%2Clikes%2Ccomments%2Cshares",
    expect.objectContaining({
      method: "GET",
      followRedirects: false,
      headers: expect.objectContaining({ Authorization: "Bearer synthetic-insights-token" }),
    }),
  );
});
it("never guesses missing values or sends with an invalid destination or grant", async () => {
  network.mockResolvedValueOnce(Response.json({ data: [] }));
  expect(await read()).toBeNull();
  for (const [credentials, target, id] of [
    [grant, "instagram:99", "123"],
    [grant, "instagram:88", "123/../me"],
    [{ ...grant, scopes: `${INSTAGRAM_INSIGHTS_SCOPE}_other` }, "instagram:88", "123"],
    [{ ...grant, expiresAt: "2001-01-01T00:00:00Z" }, "instagram:88", "123"],
  ] as const) {
    await expect(readInstagramMediaInsights(credentials, target, id)).rejects.toThrow(
      "unavailable",
    );
  }
  expect(network).toHaveBeenCalledTimes(1);
});
it("rejects mismatched, repeated and out-of-range observations without leaking provider text", async () => {
  const good = metric("likes", 2);
  for (const data of [
    [{ ...good, id: "999/insights/likes/lifetime" }],
    [good, good],
    [metric("shares", -1)],
    [{ ...good, period: "day" }],
    [metric("views", 2 ** 31)],
    [metric("comments", 1.5)],
  ]) {
    network.mockResolvedValueOnce(Response.json({ data }));
    await expect(read()).rejects.toThrow("Invalid Instagram observation");
  }
  network.mockResolvedValueOnce(
    Response.json(
      { error: { code: 190, type: "OAuthException", message: "private provider payload" } },
      { status: 400 },
    ),
  );
  await expect(read()).rejects.not.toThrow(/private|synthetic/);
});
