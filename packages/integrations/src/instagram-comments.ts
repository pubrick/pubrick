import { hasInstagramCommentsScope, META_GRAPH_API_VERSION } from "@pubrick/shared";
import { z } from "zod";
import {
  instagramCredentialTarget,
  instagramNativeCredentialsSchema,
  metaAccountIdSchema,
} from "./meta-credentials.js";
import { metaRequest } from "./meta-transport.js";
import { PermanentPublishError, TransientPublishError } from "./types.js";

const origin = "https://graph.instagram.com";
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
        hidden: z.boolean().nullable().catch(null),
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
    hidden: boolean | null;
    publishedAt: Date;
  }[];
};

function commentAccessToken(credentials: unknown, target: string, mediaId: string): string | null {
  const parsed = instagramNativeCredentialsSchema.safeParse(credentials);
  if (
    !parsed.success ||
    instagramCredentialTarget(parsed.data) !== target ||
    !metaAccountIdSchema.safeParse(mediaId).success ||
    !hasInstagramCommentsScope(parsed.data.scopes) ||
    !parsed.data.scopes?.split(/\s+/).includes("instagram_business_basic") ||
    !parsed.data.expiresAt ||
    !(Date.parse(parsed.data.expiresAt) > Date.now())
  )
    return null;
  return parsed.data.accessToken;
}

/** Read one top-level page. Never follow or persist a provider continuation URL. */
export async function readInstagramComments(
  credentials: unknown,
  target: string,
  mediaId: string,
  after: string | null,
): Promise<InstagramCommentPage> {
  const token = commentAccessToken(credentials, target, mediaId);
  if (!token || (after !== null && !cursor.safeParse(after).success))
    throw new Error("Instagram comment access unavailable");
  const params = new URLSearchParams({ fields: "id,text,timestamp,username,hidden", limit: "50" });
  if (after) params.set("after", after);
  const page = response.safeParse(
    await metaRequest(
      origin,
      `${META_GRAPH_API_VERSION}/${mediaId}/comments`,
      token,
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
      hidden: entry.hidden,
      publishedAt: new Date(entry.timestamp),
    });
  }
  return { after: next, messages: [...messages.values()] };
}

const snapshot = z.object({
  id: metaAccountIdSchema,
  media: z.object({ id: metaAccountIdSchema }),
  parent_id: z.never().optional(),
  user: z.union([metaAccountIdSchema, z.object({ id: metaAccountIdSchema })]).nullish(),
  text: z
    .string()
    .trim()
    .min(1)
    .refine((value) => !value.includes("\0")),
  hidden: z.boolean(),
  error: z.never().optional(),
});

/** Return the full text so the caller can compare against the collected comment before admission. */
export async function inspectInstagramComment(
  credentials: unknown,
  target: string,
  mediaId: string,
  commentId: string,
): Promise<{ body: string; hidden: boolean; owner?: boolean }> {
  const token = commentAccessToken(credentials, target, mediaId);
  if (!token || !metaAccountIdSchema.safeParse(commentId).success)
    throw new Error("Instagram comment access unavailable");
  const result = snapshot.safeParse(
    await metaRequest(
      origin,
      `${META_GRAPH_API_VERSION}/${commentId}`,
      token,
      "read",
      new URLSearchParams({ fields: "id,media,parent_id,text,hidden,user" }),
    ),
  );
  if (!result.success || result.data.id !== commentId || result.data.media.id !== mediaId)
    throw new Error("Invalid Instagram comment");
  // Meta only returns user for comments by the app user. Its ID may be app-scoped.
  return {
    body: result.data.text,
    hidden: result.data.hidden,
    ...(result.data.user ? { owner: true } : {}),
  };
}

const replyReceipt = z.object({
  id: metaAccountIdSchema,
  error: z.never().optional(),
  success: z.literal(true).optional(),
});
const moderationReceipt = z.object({ success: z.literal(true), error: z.never().optional() });

/** Dispatch once after the caller inspected the snapshot and persisted its claim. */
export async function writeInstagramComment(
  credentials: unknown,
  target: string,
  mediaId: string,
  commentId: string,
  input: { action: "reply"; body: string } | { action: "hide" | "show" },
): Promise<{ status: "sent"; externalId: string | null } | { status: "failed" | "unknown" }> {
  const token = commentAccessToken(credentials, target, mediaId);
  if (!token || !metaAccountIdSchema.safeParse(commentId).success) return { status: "failed" };
  const path = `${META_GRAPH_API_VERSION}/${commentId}`;
  const hide = input.action === "hide";
  let receipt: unknown;
  try {
    receipt = await metaRequest(
      origin,
      input.action === "reply" ? `${path}/replies` : path,
      token,
      "finalize",
      input.action === "reply" ? { message: input.body } : { hide },
    );
  } catch (error) {
    // In the finalize phase these errors only cover pre-send failures and explicit refusals.
    if (error instanceof PermanentPublishError || error instanceof TransientPublishError)
      return { status: "failed" };
    return { status: "unknown" };
  }
  if (input.action === "reply") {
    const reply = replyReceipt.safeParse(receipt);
    if (!reply.success || reply.data.id === commentId) return { status: "unknown" };
    return { status: "sent", externalId: reply.data.id };
  }
  if (!moderationReceipt.safeParse(receipt).success) return { status: "unknown" };
  // Losing verification after an acknowledged POST can never establish refusal.
  const verified = await inspectInstagramComment(credentials, target, mediaId, commentId).catch(
    () => null,
  );
  return verified?.hidden === hide && !(hide && verified.owner)
    ? { status: "sent", externalId: null }
    : { status: "unknown" };
}
