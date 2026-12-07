import { afterEach, expect, it, vi } from "vitest";
import { POST } from "./route";

const id = "8a8180dc-981e-40a4-b300-07ea3ef7ab81";
const adaptationId = "52428e55-afc1-4689-a07a-8fd961d25240";
afterEach(() => vi.unstubAllGlobals());
it("refuses a cross-site form without the studio marker before reaching the API", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  const request = new Request("https://pubrick.example/api/preview", {
    method: "POST",
    body: new FormData(),
  });
  const res = await POST(request, {
    params: Promise.resolve({ id, adaptationId, format: "carousel" }),
  });
  expect(res.status).toBe(415);
  expect(fetcher).not.toHaveBeenCalled();
});
it("forwards the exact selected adaptation and preserves an upstream stale-version refusal", async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response('{"code":"version_changed"}', {
        status: 409,
        headers: { "set-cookie": "unrelated=value", "content-type": "application/json" },
      }),
    );
  vi.stubGlobal("fetch", fetcher);
  const request = new Request("https://pubrick.example/api/preview", {
    method: "POST",
    body: "{}",
    headers: {
      "content-type": "application/json",
      "x-pubrick-studio": "prepare",
      origin: "https://pubrick.example",
      cookie: "session=fixture",
    },
  });
  const res = await POST(request, {
    params: Promise.resolve({ id, adaptationId, format: "reel" }),
  });
  const [upstream, init] = fetcher.mock.calls[0] ?? [];
  expect(new URL(upstream).pathname).toBe(
    `/api/content/${id}/adaptations/${adaptationId}/instagram/reel`,
  );
  expect(new Headers(init.headers).get("origin")).toBe("https://pubrick.example");
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ code: "version_changed" });
  expect(res.headers.get("set-cookie")).toBeNull();
});
