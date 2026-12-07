export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string; format: string }> };

/** Media encoding can outlast the default 30-second Next rewrite timeout. */
export async function POST(request: Request, { params }: Params): Promise<Response> {
  const { id, format } = await params;
  if (
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ||
    !["reel", "stories"].includes(format)
  )
    return new Response(null, { status: 404 });
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json"
  )
    return new Response(null, { status: 415 });
  const origin = process.env.API_INTERNAL_URL ?? "http://localhost:3001";
  const headers = new Headers({ "content-type": "application/json" });
  for (const name of ["cookie", "origin", "sec-fetch-site"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    const upstream = await fetch(`${origin}/api/content/${id}/instagram-studio/${format}/export`, {
      method: "POST",
      headers,
      body: request.body,
      duplex: "half",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(10 * 60 * 1000)]),
    } as RequestInit & { duplex: "half" });
    const responseHeaders = new Headers({
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
    for (const name of ["content-type", "content-disposition"]) {
      const value = upstream.headers.get(name);
      if (value) responseHeaders.set(name, value);
    }
    return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
  } catch {
    return Response.json(
      { message: "The video export is unavailable." },
      { status: 503, headers: { "Cache-Control": "private, no-store" } },
    );
  }
}
