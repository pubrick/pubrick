import { createHash, randomUUID } from "node:crypto";
import { ForbiddenException } from "@nestjs/common";
import { type BillingTransaction, schema } from "@pubrick/db";
import { and, eq, sql } from "drizzle-orm";
import { conflict } from "../api-error";
import { holdOrganization } from "../organization-lock";
import { currentRequestAuthority } from "../request-authority";
import { authorizeRequestActor } from "../request-authority-admission";
import { authorizeTelegramSessionActor } from "../telegram-decisions/telegram-session-actor";
export async function actor(tx: BillingTransaction, orgId: string, brandId: string) {
  await holdOrganization(tx, orgId);
  const userId = await authorizeTelegramSessionActor(tx, orgId);
  const authority = currentRequestAuthority();
  if (
    authority?.kind !== "session" ||
    authority.brandId !== brandId ||
    !(await authorizeRequestActor(tx, orgId))
  )
    throw new ForbiddenException("Current brand permission is required");
  return { userId, sessionId: authority.sessionId };
}
export async function assertSessionCurrent(tx: BillingTransaction) {
  const authority = currentRequestAuthority();
  if (authority?.kind !== "session") throw new ForbiddenException("A current session is required");
  const [current] = await tx
    .select({ id: schema.session.id })
    .from(schema.session)
    .where(
      and(
        eq(schema.session.id, authority.sessionId),
        sql`${schema.session.expiresAt} > clock_timestamp()`,
      ),
    );
  if (!current) throw new ForbiddenException("Session expired");
}
export async function databaseNow(tx: BillingTransaction) {
  const result = await tx.execute<{ now: Date }>(sql`select clock_timestamp() as now`);
  if (!result.rows[0]) throw new Error("Missing database clock");
  return new Date(result.rows[0].now);
}
export function messageFingerprint(row: typeof schema.inboxMessages.$inferSelect) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        row.orgId,
        row.brandId,
        row.conversationId,
        row.id,
        row.providerMessageId,
        ...(row.instagramCommentId
          ? [row.instagramCommentId, row.instagramHidden, row.instagramUsername]
          : []),
        row.revision,
        row.body,
        row.bodyTruncated,
        row.publishedAt.toISOString(),
        row.editedAt?.toISOString() ?? null,
      ]),
    )
    .digest("hex");
}

export async function claimPublication(
  tx: BillingTransaction,
  orgId: string,
  brandId: string,
  publicationId: string,
  write = false,
) {
  const collections = schema.inboxCollectionClaims;
  const expiry = write
    ? sql`clock_timestamp() + interval '90 seconds'`
    : sql`clock_timestamp() + interval '30 seconds'`;
  const id = randomUUID();
  const [claim] = await tx
    .insert(collections)
    .values({
      id,
      orgId,
      brandId,
      publicationId,
      expiresAt: expiry,
    })
    .onConflictDoUpdate({
      target: collections.publicationId,
      set: { id, expiresAt: expiry },
      setWhere: and(
        eq(collections.orgId, orgId),
        eq(collections.brandId, brandId),
        sql`${collections.expiresAt} <= clock_timestamp()`,
      ),
    })
    .returning({ id: collections.id });
  if (!claim)
    throw conflict("inbox_collection_busy", "A discussion collection is already in progress");

  return id;
}
