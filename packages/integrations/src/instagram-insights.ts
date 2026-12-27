import { hasInstagramInsightsScope, RESULT_COUNTERS } from "@pubrick/shared";
import { z } from "zod";
import {
  instagramCredentialTarget,
  instagramNativeCredentialsSchema,
  metaAccountIdSchema,
} from "./meta-credentials.js";
import { metaRequest } from "./meta-transport.js";

const responseSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string(),
        name: z.enum(RESULT_COUNTERS),
        period: z.literal("lifetime"),
        values: z.array(z.object({ value: z.number().int().nonnegative().max(2147483647) })).max(1),
      }),
    )
    .max(RESULT_COUNTERS.length),
});

/** Media insights are lifetime observations. Only the final media ID is eligible. */
export async function readInstagramMediaInsights(
  credentials: unknown,
  target: string,
  mediaId: string,
) {
  const parsed = instagramNativeCredentialsSchema.safeParse(credentials);
  if (
    !parsed.success ||
    instagramCredentialTarget(parsed.data) !== target ||
    !metaAccountIdSchema.safeParse(mediaId).success ||
    !hasInstagramInsightsScope(parsed.data.scopes) ||
    !parsed.data.expiresAt ||
    Date.parse(parsed.data.expiresAt) <= Date.now()
  )
    throw new Error("Instagram insights unavailable");
  const result = responseSchema.safeParse(
    await metaRequest(
      "https://graph.instagram.com",
      `v26.0/${mediaId}/insights`,
      parsed.data.accessToken,
      "read",
      new URLSearchParams({ metric: RESULT_COUNTERS.join(",") }),
    ),
  );
  if (!result.success) throw new Error("Invalid Instagram observation");
  const counters: Record<(typeof RESULT_COUNTERS)[number], number | null> = {
    views: null,
    likes: null,
    comments: null,
    shares: null,
  };
  const seen = new Set<string>();
  for (const entry of result.data.data) {
    if (entry.id !== `${mediaId}/insights/${entry.name}/lifetime` || seen.has(entry.name))
      throw new Error("Invalid Instagram observation");
    seen.add(entry.name);
    counters[entry.name] = entry.values[0]?.value ?? null;
  }
  return Object.values(counters).some((value) => value !== null) ? counters : null;
}
