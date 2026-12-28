export const runtime = "nodejs";
export const dynamic = "force-dynamic";
type Context = { params: Promise<{ id: string; action?: string[] }> };

// A week may include several Story renders. Keep the request alive beyond the rewrite timeout.
async function forward(request: Request, { params }: Context, method: "POST" | "DELETE") {
  const { id, action } = await params;
  if (
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id) ||
    (action && (method !== "POST" || action.length !== 1 || action[0] !== "refresh"))
  )
    return new Response(null, { status: 404 });
  const headers = new Headers();
  if (method === "POST") {
    if (
      request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
      "application/json"
    )
      return new Response(null, { status: 415 });
    headers.set("content-type", "application/json");
  }
  for (const name of ["cookie", "origin", "sec-fetch-site"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  const origin = process.env.API_INTERNAL_URL ?? "http://localhost:3001";
  const targets = new URL(request.url).searchParams.getAll("linkedinDocument");
  if (targets.length > 1 || targets.some((value) => value !== "true" && value !== "false"))
    return new Response(null, { status: 400 });
  const target = targets[0] === "true" ? "?linkedinDocument=true" : "";
  const path = `/api/content/${id}/client-review-week${action ? "/refresh" : ""}${target}`;
  const responseHeaders = {
    "cache-control": "private, no-store",
    "content-type": "application/json",
    "x-content-type-options": "nosniff",
  };
  try {
    const result = await fetch(origin + path, {
      method,
      headers,
      body: method === "POST" ? request.body : null,
      duplex: "half",
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(10 * 60 * 1000)]),
    } as RequestInit & { duplex: "half" });
    return new Response(result.body, { status: result.status, headers: responseHeaders });
  } catch {
    return Response.json(
      { message: "Review week is unavailable." },
      { status: 503, headers: responseHeaders },
    );
  }
}
export function POST(request: Request, context: Context) {
  return forward(request, context, "POST");
}
export function DELETE(request: Request, context: Context) {
  return forward(request, context, "DELETE");
}
