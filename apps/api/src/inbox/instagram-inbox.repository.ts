import { type BillingTransaction, instagramReceiptSql, schema } from "@pubrick/db";
import { type InstagramCommentPage, readInstagramComments } from "@pubrick/integrations";
import { decryptJson, encryptJson, INSTAGRAM_COMMENTS_SCOPE } from "@pubrick/shared";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { conflict } from "../api-error";
import { env, metaApplications } from "../env";

const {
  publications: p,
  channels: c,
  contentItems: i,
  adaptations: a,
  inboxConversations: threads,
  inboxMessages: messages,
} = schema;
type Tx = BillingTransaction;
type Conversation = typeof threads.$inferSelect;
export function commentsGrant() {
  if (!metaApplications.instagram_native) return sql<boolean>`false`;
  return sql<boolean>`coalesce(${c.platform}='instagram_native'
 and ${c.connectionApplicationId}=${metaApplications.instagram_native.clientId}
 and ${c.connectionGeneration}>0 and ${c.connectionExpiresAt}>clock_timestamp() and ${c.credentialsEncrypted} is not null
 and ${c.healthOk} is not false and ${INSTAGRAM_COMMENTS_SCOPE}=any(string_to_array(${c.connectionScopes},' ')),false)`;
}
export function eligibleInstagramReceipt() {
  return sql<boolean>`${p.externalId} ~ '^[1-9][0-9]{0,30}$' and ${instagramReceiptSql()} in ('photo','carousel','reel')`;
}

export async function instagramPublication(
  orgId: string,
  tx: Tx,
  brandId: string,
  publicationId: string,
  lock: boolean,
) {
  const query = () =>
    tx
      .select({
        id: p.id,
        title: i.title,
        channelId: c.id,
        mediaId: p.externalId,
        target: c.connectionTarget,
        generation: c.connectionGeneration,
        expiresAt: c.connectionExpiresAt,
        sender: c.connectionAccount,
        enabled: c.instagramActionsEnabled,
        cipher: c.credentialsEncrypted,
        allowed: commentsGrant(),
        eligible: eligibleInstagramReceipt(),
      })
      .from(p)
      .innerJoin(
        c,
        and(
          eq(c.orgId, orgId),
          eq(c.brandId, brandId),
          eq(c.platform, "instagram_native"),
          eq(c.id, p.channelId),
        ),
      )
      .innerJoin(a, and(eq(a.orgId, orgId), eq(a.id, p.adaptationId), eq(a.channelId, c.id)))
      .innerJoin(i, and(eq(i.orgId, orgId), eq(i.brandId, brandId), eq(i.id, a.contentItemId)))
      .where(and(eq(p.orgId, orgId), eq(p.id, publicationId)));
  const [before] = await query();
  if (!before || !lock) return before;
  // Lock parents before the receipt and recheck all joins after any lock wait.
  await tx
    .select({ id: c.id })
    .from(c)
    .where(and(eq(c.orgId, orgId), eq(c.brandId, brandId), eq(c.id, before.channelId)))
    .for("share");
  await tx
    .select({ id: p.id })
    .from(p)
    .where(and(eq(p.orgId, orgId), eq(p.id, publicationId)))
    .for("share");
  const [current] = await query();
  if (!current || current.channelId !== before.channelId)
    throw conflict("inbox_snapshot_changed", "Publication changed");
  return current;
}
export function requireInstagramAccess(row: Awaited<ReturnType<typeof instagramPublication>>) {
  if (!row?.eligible || !row.mediaId || !row.target)
    throw conflict("inbox_target_changed", "A confirmed Instagram receipt is required");
  if (!row.allowed || !row.cipher)
    throw conflict("inbox_instagram_access", "Reconnect to enable Instagram comments");
  return { ...row, mediaId: row.mediaId, target: row.target, cipher: row.cipher };
}
type Receipt = ReturnType<typeof requireInstagramAccess>;
export async function readInstagramPage(publication: Receipt, previous: Conversation | null) {
  let after: string | null = null;
  if (previous) {
    if (
      previous.instagramMediaId !== publication.mediaId ||
      previous.instagramTarget !== publication.target ||
      previous.instagramGeneration !== publication.generation ||
      !previous.instagramCursorEncrypted
    )
      throw conflict("inbox_snapshot_changed", "Refresh Instagram comments first");
    try {
      const saved: unknown = decryptJson(previous.instagramCursorEncrypted, env.APP_ENCRYPTION_KEY);
      if (typeof saved !== "string") throw new Error();
      after = saved;
    } catch {
      throw conflict("inbox_snapshot_changed", "Refresh Instagram comments first");
    }
  }
  try {
    return await readInstagramComments(
      decryptJson(publication.cipher, env.APP_ENCRYPTION_KEY),
      publication.target,
      publication.mediaId,
      after,
    );
  } catch {
    throw conflict("inbox_instagram_failed", "Instagram comments could not be collected");
  }
}

export async function saveInstagramPage(
  orgId: string,
  tx: Tx,
  brandId: string,
  receipt: Receipt,
  page: InstagramCommentPage,
  previous: Conversation | null,
) {
  const [created] = await tx
    .insert(threads)
    .values({
      orgId,
      brandId,
      publicationId: receipt.id,
      title: (receipt.title || "Instagram").slice(0, 512),
      instagramMediaId: receipt.mediaId,
      instagramTarget: receipt.target,
      instagramGeneration: receipt.generation,
    })
    .onConflictDoNothing()
    .returning({ id: threads.id });
  const [thread] = await tx
    .select({
      id: threads.id,
      revision: threads.collectionRevision,
      mediaId: threads.instagramMediaId,
      target: threads.instagramTarget,
    })
    .from(threads)
    .where(
      and(
        eq(threads.orgId, orgId),
        eq(threads.brandId, brandId),
        eq(threads.publicationId, receipt.id),
        isNotNull(threads.instagramMediaId),
      ),
    )
    .for("update");
  if (
    !thread ||
    thread.mediaId !== receipt.mediaId ||
    thread.target !== receipt.target ||
    (previous && (thread.id !== previous.id || thread.revision !== previous.collectionRevision))
  )
    throw conflict("inbox_snapshot_changed", "Instagram publication changed");
  const revision = thread.revision + 1;
  const writes = page.messages.length
    ? await tx
        .insert(messages)
        .values(
          page.messages.map((message) => ({
            orgId,
            brandId,
            conversationId: thread.id,
            instagramCommentId: message.id,
            instagramUsername: message.username,
            instagramHidden: message.hidden ?? null,
            body: message.body,
            bodyTruncated: message.bodyTruncated,
            publishedAt: message.publishedAt,
            firstCollectionRevision: revision,
          })),
        )
        .onConflictDoUpdate({
          target: [messages.conversationId, messages.instagramCommentId],
          set: {
            body: sql`excluded.body`,
            bodyTruncated: sql`excluded.body_truncated`,
            instagramHidden: sql`excluded.instagram_hidden`,
            instagramUsername: sql`excluded.instagram_username`,
            revision: sql`${messages.revision}+1`,
          },
          setWhere: sql`(${messages.body},${messages.bodyTruncated},${messages.instagramUsername},${messages.instagramHidden}) is distinct from (excluded.body,excluded.body_truncated,excluded.instagram_username,excluded.instagram_hidden)`,
        })
        .returning({ id: messages.id })
    : [];
  const changed = Boolean(created) || writes.length > 0;
  const [result] = await tx
    .update(threads)
    .set({
      collectionRevision: revision,
      collectedAt: sql`clock_timestamp()`,
      instagramGeneration: receipt.generation,
      instagramCursorEncrypted: page.after ? encryptJson(page.after, env.APP_ENCRYPTION_KEY) : null,
      hasOlder: !!page.after,
      ...(changed
        ? {
            activityRevision: sql`${threads.activityRevision}+1`,
            lastActivityAt: sql`clock_timestamp()`,
          }
        : {}),
    })
    .where(and(eq(threads.orgId, orgId), eq(threads.brandId, brandId), eq(threads.id, thread.id)))
    .returning({ id: threads.id, at: threads.lastActivityAt });
  if (!result) throw new Error("Missing locked conversation");
  if (changed)
    await tx
      .insert(schema.inboxActivities)
      .values({ orgId, brandId, conversationId: thread.id, activityAt: result.at });
  return thread.id;
}
