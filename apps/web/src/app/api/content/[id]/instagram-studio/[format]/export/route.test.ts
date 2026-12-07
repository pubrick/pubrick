import { afterEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const id = "1a1b491c-530e-4efb-950c-4c9807a76c06";
const ctx = { params: Promise.resolve({ id, format: "reel" }) };
function request(type = "application/json") {
  return new Request("https://studio.example/api/content/export", {
    method: "POST",
    body: '{"expectedRevision":1}',
    headers: { cookie: "session=fixture", origin: "https://studio.example", "content-type": type },
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
it("forwards the browser's saved-revision request to the exact internal route and streams the ZIP privately", async () => {
  vi.stubEnv("API_INTERNAL_URL", "http://127.0.0.1:3001");
  const fetcher = vi.fn().mockResolvedValue(
    new Response(new Uint8Array([80, 75]), {
      headers: { "content-type": "application/zip", "set-cookie": "unrelated=value" },
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  const res = await POST(request(), ctx);
  expect(fetcher.mock.calls[0]?.[0]).toBe(
    `http://127.0.0.1:3001/api/content/${id}/instagram-studio/reel/export`,
  );
  const init = fetcher.mock.calls[0]?.[1];
  expect(init.method).toBe("POST");
  expect(new Headers(init.headers).get("origin")).toBe("https://studio.example");
  expect(new Headers(init.headers).get("cookie")).toBe("session=fixture");
  expect(await new Response(init.body).text()).toBe('{"expectedRevision":1}');
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([80, 75]));
  expect(res.headers.get("set-cookie")).toBeNull();
  expect(res.headers.get("cache-control")).toContain("no-store");
});
it("refuses an unknown format or simple form before fetching and preserves upstream conflicts", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(Response.json({ code: "instagram_studio_changed" }, { status: 409 }));
  vi.stubGlobal("fetch", fetcher);
  expect(
    (await POST(request(), { params: Promise.resolve({ id, format: "../other" }) })).status,
  ).toBe(404);
  expect((await POST(request("text/plain"), ctx)).status).toBe(415);
  expect(fetcher).not.toHaveBeenCalled();
  const res = await POST(request(), ctx);
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ code: "instagram_studio_changed" });
});
