export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Params = { params: Promise<{ id: string; adaptationId: string; format: string }> };
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

/** Stream composed slides unchanged and allow server-side Reel encoding beyond the rewrite timeout. */
export async function POST(request: Request, { params }: Params) {
  const { id, adaptationId, format } = await params;
  if (!uuid.test(id) || !uuid.test(adaptationId) || !["carousel", "reel"].includes(format))
    return new Response(null, { status: 404 });
  const type = request.headers.get("content-type") ?? "";
  const contentType = type.split(";")[0]?.trim().toLowerCase();
  if (
    request.headers.get("x-pubrick-studio") !== "prepare" ||
    contentType !== (format === "carousel" ? "multipart/form-data" : "application/json")
  )
    return new Response(null, { status: 415 });
  const headers = new Headers({ "content-type": type, "x-pubrick-studio": "prepare" });
  for (const name of ["cookie", "origin", "sec-fetch-site"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const origin = process.env.API_INTERNAL_URL ?? "http://localhost:3001";
  try {
    const upstream = await fetch(
      `${origin}/api/content/${id}/adaptations/${adaptationId}/instagram/${format}`,
      {
        method: "POST",
        headers,
        body: request.body,
        duplex: "half",
        cache: "no-store",
        redirect: "manual",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(300000)]),
      } as RequestInit & { duplex: "half" },
    );
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") ?? "application/json",
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      },
    });
  } catch {
    return Response.json(
      { message: "Instagram preparation is unavailable." },
      { status: 503, headers: { "cache-control": "private, no-store" } },
    );
  }
}
