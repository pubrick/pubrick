import { afterEach, expect, it, vi } from "vitest";
import { DELETE, POST } from "./route";

const id = "abff58fa-467c-40ea-bc1f-514ee982caab";
const ctx = (action?: string[]) => ({ params: Promise.resolve({ id, action }) });
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("routes creation, refresh and revocation without caching capabilities or forwarding cookies back", async () => {
  vi.stubEnv("API_INTERNAL_URL", "http://localhost:3001");
  const fetcher = vi
    .fn()
    .mockImplementation(() =>
      Promise.resolve(
        new Response(null, { status: 204, headers: { "set-cookie": "unexpected=true" } }),
      ),
    );
  vi.stubGlobal("fetch", fetcher);
  const request = new Request("https://studio.example", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: "session=fixture" },
  });
  expect((await POST(request, ctx(["unknown"]))).status).toBe(404);
  expect((await POST(new Request("https://studio.example"), ctx())).status).toBe(415);
  expect(fetcher).not.toHaveBeenCalled();
  const response = await POST(request, ctx());
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(response.headers.get("set-cookie")).toBeNull();
  await POST(request, ctx(["refresh"]));
  await DELETE(new Request("https://studio.example", { method: "DELETE" }), ctx());
  const base = `http://localhost:3001/api/content/${id}/client-review-week`;
  await DELETE(
    new Request("https://studio.example?linkedinDocument=true", { method: "DELETE" }),
    ctx(),
  );
  expect(
    (
      await DELETE(
        new Request("https://studio.example?linkedinDocument=invalid", { method: "DELETE" }),
        ctx(),
      )
    ).status,
  ).toBe(400);
  expect(fetcher.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    [base, "POST"],
    [`${base}/refresh`, "POST"],
    [base, "DELETE"],
    [`${base}?linkedinDocument=true`, "DELETE"],
  ]);
});
