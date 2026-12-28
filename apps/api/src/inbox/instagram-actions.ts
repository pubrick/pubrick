import { NotFoundException } from "@nestjs/common";
import { type BillingTransaction, schema } from "@pubrick/db";
import { inspectInstagramComment, writeInstagramComment } from "@pubrick/integrations";
import {
  decryptJson,
  type InboxMessageDto,
  type InstagramActionDto,
  type InstagramActionInput,
  type InstagramActionResolution,
} from "@pubrick/shared";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { conflict } from "../api-error";
import { db } from "../db";
import { env } from "../env";
import {
  actor,
  assertSessionCurrent,
  claimPublication,
  databaseNow,
  messageFingerprint,
} from "./inbox-authority";
import { instagramPublication, requireInstagramAccess } from "./instagram-inbox.repository";

const {
  inboxInstagramActions: actions,
  inboxConversations: threads,
  inboxMessages: messages,
  inboxCollectionClaims: leases,
} = schema;
type Tx = BillingTransaction;
type Receipt = typeof actions.$inferSelect;
type Scope = { orgId: string; brandId: string; conversationId: string };
const changed = () =>
  conflict("inbox_snapshot_changed", "Collect the current comment and review it again");
const scope = (s: Scope) =>
  and(
    eq(actions.orgId, s.orgId),
    eq(actions.brandId, s.brandId),
    eq(actions.conversationId, s.conversationId),
  );
const messageScope = (s: Scope, id: string) =>
  and(
    eq(messages.orgId, s.orgId),
    eq(messages.brandId, s.brandId),
    eq(messages.conversationId, s.conversationId),
    eq(messages.id, id),
  );

function dto(r: Receipt, now: Date): InstagramActionDto {
  return {
    id: r.id,
    messageId: r.messageId,
    action: r.action,
    body: r.body,
    status: r.status,
    senderLabel: r.senderLabel,
    createdAt: r.createdAt.toISOString(),
    externalId: r.externalId,
    canResolve:
      r.status === "unknown" ||
      (r.status === "sending" && now.getTime() - r.createdAt.getTime() >= 120_000),
  };
}

export async function instagramReceipts(
  tx: Tx,
  orgId: string,
  brandId: string,
  conversationId: string,
  rows: InboxMessageDto[],
) {
  if (!rows.length) return rows;
  const latest = await tx
    .selectDistinctOn([actions.messageId])
    .from(actions)
    .where(
      and(
        scope({ orgId, brandId, conversationId }),
        inArray(
          actions.messageId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(actions.messageId, desc(actions.messageRevision));
  const now = await databaseNow(tx);
  const receipts = new Map(latest.map((r) => [r.messageId, dto(r, now)]));
  return rows.map((row) => ({ ...row, instagramAction: receipts.get(row.id) ?? null }));
}

async function replay(tx: Tx, s: Scope, userId: string, input: InstagramActionInput) {
  const [saved] = await tx
    .select()
    .from(actions)
    .where(
      and(
        eq(actions.orgId, s.orgId),
        eq(actions.actorId, userId),
        eq(actions.operationKey, input.operationKey),
      ),
    );
  if (!saved) return null;
  if (
    saved.brandId !== s.brandId ||
    saved.conversationId !== s.conversationId ||
    saved.messageId !== input.messageId ||
    saved.action !== input.action ||
    saved.body !== (input.action === "reply" ? input.body : null) ||
    saved.messageRevision !== input.expectedMessageRevision ||
    saved.messageFingerprint !== input.expectedMessageFingerprint ||
    saved.generation !== input.expectedGeneration
  )
    throw changed();
  return dto(saved, await databaseNow(tx));
}

async function review(tx: Tx, s: Scope, input: InstagramActionInput, commit: boolean) {
  const { orgId, brandId, conversationId } = s;
  const user = await actor(tx, orgId, brandId);
  const prior = await replay(tx, s, user.userId, input);
  if (prior) return { kind: "replay" as const, receipt: prior };
  const threadScope = and(
    eq(threads.orgId, orgId),
    eq(threads.brandId, brandId),
    eq(threads.id, conversationId),
  );
  const [source] = await tx.select({ id: threads.publicationId }).from(threads).where(threadScope);
  if (!source) throw new NotFoundException();
  const publication = requireInstagramAccess(
    await instagramPublication(orgId, tx, brandId, source.id, commit),
  );
  const sender = publication.sender?.replace(/^@/, "");
  if (!publication.enabled || !sender)
    throw conflict(
      "inbox_instagram_disabled",
      "Enable Instagram replies and moderation in channel settings",
    );
  if (publication.generation !== input.expectedGeneration) throw changed();
  const lease = commit ? await claimPublication(tx, orgId, brandId, source.id, true) : null;
  const [thread] = await tx
    .select({
      publication: threads.publicationId,
      media: threads.instagramMediaId,
      target: threads.instagramTarget,
    })
    .from(threads)
    .where(threadScope)
    .for("update");
  if (
    !thread ||
    thread.publication !== source.id ||
    thread.media !== publication.mediaId ||
    thread.target !== publication.target
  )
    throw changed();
  const [message] = await tx
    .select()
    .from(messages)
    .where(messageScope(s, input.messageId))
    .for("update");
  if (!message?.instagramCommentId) throw new NotFoundException();
  const [pending] = await tx
    .select({ id: actions.id })
    .from(actions)
    .where(
      and(
        scope(s),
        eq(actions.messageId, message.id),
        inArray(actions.status, ["sending", "unknown"]),
      ),
    );
  if (pending)
    throw conflict(
      "inbox_instagram_pending",
      "Check the prior action on Instagram before continuing",
    );
  if (
    message.bodyTruncated ||
    message.instagramHidden !== (input.action === "show") ||
    message.revision !== input.expectedMessageRevision ||
    messageFingerprint(message) !== input.expectedMessageFingerprint
  )
    throw changed();
  await assertSessionCurrent(tx);
  return {
    kind: "target" as const,
    publication,
    message,
    commentId: message.instagramCommentId,
    sender,
    user,
    lease,
  };
}

export async function actOnInstagramComment(
  orgId: string,
  brandId: string,
  conversationId: string,
  input: InstagramActionInput,
) {
  const s = { orgId, brandId: brandId.toLowerCase(), conversationId: conversationId.toLowerCase() };
  input = { ...input, messageId: input.messageId.toLowerCase() };
  const before = await db.transaction((tx) => review(tx, s, input, false));
  if (before.kind === "replay") return before.receipt;
  const { publication: p, commentId } = before;
  let credentials: unknown;
  let snapshot: Awaited<ReturnType<typeof inspectInstagramComment>>;
  try {
    credentials = decryptJson(p.cipher, env.APP_ENCRYPTION_KEY);
    snapshot = await inspectInstagramComment(credentials, p.target, p.mediaId, commentId);
  } catch {
    throw conflict("inbox_instagram_failed", "Instagram could not verify the current comment");
  }
  if (input.action === "hide" && snapshot.owner)
    throw conflict(
      "inbox_instagram_owner",
      "Instagram keeps comments by the account owner visible",
    );
  if (snapshot.body !== before.message.body || snapshot.hidden !== before.message.instagramHidden)
    throw changed();

  const inspectedAt = performance.now();
  // Reauthorize after the provider read. The committed receipt is the dispatch boundary.
  const admission = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select set_config('lock_timeout','3000ms',true),set_config('statement_timeout','5000ms',true)`,
    );
    const current = await review(tx, s, input, true);
    if (current.kind === "replay") return current;
    const c = current.publication;
    if (
      !current.lease ||
      current.user.userId !== before.user.userId ||
      current.user.sessionId !== before.user.sessionId ||
      current.sender !== before.sender ||
      current.commentId !== commentId ||
      c.id !== p.id ||
      c.channelId !== p.channelId ||
      c.target !== p.target ||
      c.mediaId !== p.mediaId ||
      c.cipher !== p.cipher ||
      !c.expiresAt ||
      c.expiresAt <= (await databaseNow(tx))
    )
      throw changed();
    const [saved] = await tx
      .insert(actions)
      .values({
        ...s,
        createdAt: sql`clock_timestamp()`,
        messageId: input.messageId,
        actorId: current.user.userId,
        operationKey: input.operationKey,
        generation: c.generation,
        senderLabel: current.sender,
        commentId,
        messageRevision: current.message.revision,
        messageFingerprint: input.expectedMessageFingerprint,
        targetBody: current.message.body,
        action: input.action,
        body: input.action === "reply" ? input.body : null,
      })
      .onConflictDoNothing()
      .returning();
    if (!saved) throw changed();
    await tx
      .update(messages)
      .set({ revision: sql`${messages.revision}+1` })
      .where(messageScope(s, input.messageId));
    // Anchor deadlines after lock waits. Refuse admission if the original lease ran out.
    const [lease] = await tx
      .update(leases)
      .set({ expiresAt: sql`clock_timestamp()+interval '90 seconds'` })
      .where(
        and(
          eq(leases.orgId, orgId),
          eq(leases.brandId, brandId),
          eq(leases.id, current.lease),
          sql`${leases.expiresAt}>clock_timestamp()`,
        ),
      )
      .returning({ id: leases.id });
    if (!lease || (await databaseNow(tx)).getTime() - saved.createdAt.getTime() > 10_000)
      throw changed();
    await assertSessionCurrent(tx);
    return { kind: "dispatch" as const, saved, lease: current.lease };
  });
  if (admission.kind === "replay") return admission.receipt;

  // COMMIT can succeed long before its acknowledgement reaches this process.
  // Never start a delayed request near lease expiry or after manual recovery.
  const outcome =
    performance.now() - inspectedAt > 15_000
      ? { status: "failed" as const }
      : await writeInstagramComment(
          credentials,
          p.target,
          p.mediaId,
          commentId,
          input.action === "reply"
            ? { action: "reply", body: input.body }
            : { action: input.action },
        ).catch(() => ({ status: "unknown" as const }));
  // Persist the provider outcome even if the initiating session has since expired.
  const persist = async (tx: Tx) => {
    await tx.execute(
      sql`select set_config('lock_timeout','1000ms',true),set_config('statement_timeout','2000ms',true)`,
    );
    const exact = and(scope(s), eq(actions.id, admission.saved.id));
    await tx
      .delete(leases)
      .where(
        and(eq(leases.orgId, orgId), eq(leases.brandId, brandId), eq(leases.id, admission.lease)),
      );
    const target = messageScope(s, input.messageId);
    const [message] = await tx
      .select({ revision: messages.revision })
      .from(messages)
      .where(target)
      .for("update");
    if (!message) return;
    const [settled] = await tx
      .update(actions)
      .set({
        status: outcome.status,
        finishedAt: sql`clock_timestamp()`,
        externalId: outcome.status === "sent" ? outcome.externalId : null,
      })
      .where(and(exact, eq(actions.status, "sending")))
      .returning({ id: actions.id });
    if (!settled) {
      // Keep a late reply ID as evidence without replacing a human verdict.
      if (outcome.status === "sent" && outcome.externalId)
        await tx.update(actions).set({ externalId: outcome.externalId }).where(exact);
      return;
    }
    if (
      input.action !== "reply" &&
      outcome.status !== "failed" &&
      message.revision === input.expectedMessageRevision + 1
    ) {
      await tx
        .update(messages)
        .set({
          instagramHidden: outcome.status === "sent" ? input.action === "hide" : null,
          revision: sql`${messages.revision}+1`,
        })
        .where(target);
    }
  };
  // Only retry the idempotent database write. The network operation stays outside this loop.
  const deadline = Date.now() + 6000;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await db.transaction(persist);
      break;
    } catch (error) {
      if (attempt === 2 || Date.now() >= deadline) throw error;
    }
  }
  return db.transaction(async (tx) => {
    const user = await actor(tx, orgId, s.brandId);
    const saved = await replay(tx, s, user.userId, input);
    if (!saved) throw new NotFoundException();
    return saved;
  });
}

export async function resolveInstagramAction(
  orgId: string,
  brandId: string,
  conversationId: string,
  id: string,
  input: InstagramActionResolution,
) {
  const s = { orgId, brandId: brandId.toLowerCase(), conversationId: conversationId.toLowerCase() };
  return db.transaction(async (tx) => {
    const { userId } = await actor(tx, orgId, s.brandId);
    const exact = and(scope(s), eq(actions.id, id));
    const [source] = await tx.select({ id: actions.messageId }).from(actions).where(exact);
    if (!source) throw new NotFoundException();
    const target = messageScope(s, source.id);
    await tx.select({ id: messages.id }).from(messages).where(target).for("update");
    const [saved] = await tx.select().from(actions).where(exact).for("update");
    if (!saved) throw new NotFoundException();
    const now = await databaseNow(tx);
    if (!dto(saved, now).canResolve) throw changed();
    const [resolved] = await tx
      .update(actions)
      .set({
        status: input.outcome === "sent" ? "confirmed_sent" : "confirmed_not_sent",
        resolvedBy: userId,
        resolvedAt: now,
        finishedAt: saved.finishedAt ?? now,
      })
      .where(exact)
      .returning();
    if (!resolved) throw changed();
    // Discard any stale local visibility. Only a fresh collection can establish it again.
    await tx
      .update(messages)
      .set({
        revision: sql`${messages.revision}+1`,
        ...(saved.action === "reply" ? {} : { instagramHidden: null }),
      })
      .where(target);
    await assertSessionCurrent(tx);
    return dto(resolved, now);
  });
}
