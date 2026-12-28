import { hasInstagramCommentsScope, META_GRAPH_API_VERSION } from "@pubrick/shared";
import { z } from "zod";
import {
  instagramCredentialTarget,
  instagramNativeCredentialsSchema,
  metaAccountIdSchema,
} from "./meta-credentials.js";
import { metaRequest } from "./meta-transport.js";

const cursor = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[!-~]+$/);
const response = z.object({
  data: z
    .array(
      z.object({
        id: metaAccountIdSchema,
        timestamp: z
          .string()
          .transform((value) => value.replace(/([+-]\d\d)(\d\d)$/, "$1:$2"))
          .pipe(z.iso.datetime({ offset: true })),
        text: z.string().nullish(),
        username: z.string().max(128).nullish(),
      }),
    )
    .max(50),
  paging: z
    .object({
      next: z.string().optional(),
      cursors: z.object({ after: cursor.optional() }).optional(),
    })
    .optional(),
});
export type InstagramCommentPage = {
  after: string | null;
  messages: {
    id: string;
    body: string;
    username: string | null;
    bodyTruncated: boolean;
    publishedAt: Date;
  }[];
};

/** Read one top-level page. Never follow or persist a provider continuation URL. */
export async function readInstagramComments(
  credentials: unknown,
  target: string,
  mediaId: string,
  after: string | null,
): Promise<InstagramCommentPage> {
  const parsed = instagramNativeCredentialsSchema.safeParse(credentials);
  if (
    !parsed.success ||
    instagramCredentialTarget(parsed.data) !== target ||
    !metaAccountIdSchema.safeParse(mediaId).success ||
    !hasInstagramCommentsScope(parsed.data.scopes) ||
    !parsed.data.scopes?.split(/\s+/).includes("instagram_business_basic") ||
    !parsed.data.expiresAt ||
    Date.parse(parsed.data.expiresAt) <= Date.now() ||
    (after !== null && !cursor.safeParse(after).success)
  )
    throw new Error("Instagram comment access unavailable");
  const params = new URLSearchParams({ fields: "id,text,timestamp,username", limit: "50" });
  if (after) params.set("after", after);
  const page = response.safeParse(
    await metaRequest(
      "https://graph.instagram.com",
      `${META_GRAPH_API_VERSION}/${mediaId}/comments`,
      parsed.data.accessToken,
      "read",
      params,
    ),
  );
  if (!page.success) throw new Error("Invalid Instagram comment page");
  const paging = page.data.paging;
  const next = paging?.next ? paging.cursors?.after : null;
  if (next === undefined || (next && next === after))
    throw new Error("Invalid Instagram continuation");
  const messages = new Map<string, InstagramCommentPage["messages"][number]>();
  for (const entry of page.data.data) {
    const text = entry.text?.trim();
    if (!text) continue;
    if (text.includes("\0") || entry.username?.includes("\0"))
      throw new Error("Invalid Instagram comment");
    const body = text.slice(0, 4000).replace(/[\uD800-\uDBFF]$/, "");
    messages.set(entry.id, {
      id: entry.id,
      username: entry.username?.trim() || null,
      body,
      bodyTruncated: body.length !== text.length,
      publishedAt: new Date(entry.timestamp),
    });
  }
  return { after: next, messages: [...messages.values()] };
}
