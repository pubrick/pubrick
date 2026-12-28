import { createHash } from "node:crypto";
import { schema } from "@pubrick/db";
import type { StoryReview } from "@pubrick/shared";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { conflict, notFound } from "../api-error";
import {
  type EditorialSnapshot as ReviewSnapshot,
  readEditorialSnapshot as snapshotFor,
  hashEditorialSnapshot as snapshotHash,
} from "../content/editorial-snapshot";
import type { db } from "../db";
import { isReviewableInstagram, requireReviewableInstagram } from "./instagram-review-media";

import { linkedinReview } from "./linkedin-review";

export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export type Reader = Tx | typeof db;

export const LINK_COLUMNS = {
  id: schema.clientReviewLinks.id,
  orgId: schema.clientReviewLinks.orgId,
  contentItemId: schema.clientReviewLinks.contentItemId,
  seriesHash: schema.clientReviewLinks.seriesHash,
  reviewDay: schema.clientReviewLinks.reviewDay,
  linkedinDocument: schema.clientReviewLinks.linkedinDocument,
  storyReview: schema.clientReviewLinks.storyReview,
  snapshotHash: schema.clientReviewLinks.snapshotHash,
  expiresAt: schema.clientReviewLinks.expiresAt,
  revokedAt: schema.clientReviewLinks.revokedAt,
  verdict: schema.clientReviewLinks.verdict,
  comment: schema.clientReviewLinks.comment,
  reviewedAt: schema.clientReviewLinks.reviewedAt,
};

export const OPEN_ITEM_STATUSES = new Set(["draft", "rejected", "failed"]);

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function reviewIsOpen(status: string, link: { linkedinDocument: boolean }) {
  return link.linkedinDocument ? status !== "archived" : OPEN_ITEM_STATUSES.has(status);
}

export async function matchesReview(
  reader: Reader,
  snapshot: ReviewSnapshot,
  link: { linkedinDocument: boolean; snapshotHash: string; storyReview: StoryReview | null },
) {
  if (link.linkedinDocument)
    return (
      (await linkedinReview(reader, snapshot.orgId, snapshot.itemId))?.hash === link.snapshotHash
    );
  return (
    snapshotHash(snapshot) === link.snapshotHash &&
    (await isReviewableInstagram(reader, snapshot, link.storyReview))
  );
}

export async function requireReviewable(
  tx: Tx,
  snapshot: ReviewSnapshot,
  storyReview?: StoryReview,
) {
  if (!OPEN_ITEM_STATUSES.has(snapshot.status) || snapshot.channels.length === 0) {
    throw conflict(
      "client_review_invalid",
      "Only an unsent post with channels can be sent for client review",
    );
  }
  await requireReviewableInstagram(tx, snapshot, storyReview);
}

/** Lock the entire set in the same order as approval, regardless of calendar order. */
export async function lockReviewItems(tx: Tx, orgId: string, itemIds: string[], brandId?: string) {
  await tx
    .select({ id: schema.adaptations.id })
    .from(schema.adaptations)
    .where(
      and(eq(schema.adaptations.orgId, orgId), inArray(schema.adaptations.contentItemId, itemIds)),
    )
    .orderBy(asc(schema.adaptations.id))
    .for("update");
  const items = await tx
    .select({ id: schema.contentItems.id, brandId: schema.contentItems.brandId })
    .from(schema.contentItems)
    .where(and(eq(schema.contentItems.orgId, orgId), inArray(schema.contentItems.id, itemIds)))
    .orderBy(asc(schema.contentItems.id))
    .for("update");
  if (items.length !== itemIds.length)
    throw notFound("content_not_found", "Content item not found");
  if (brandId && items.some((item) => item.brandId !== brandId))
    throw conflict("client_review_invalid", "Choose posts from one brand");
}

export async function lockItemForLink(
  tx: Tx,
  orgId: string,
  itemId: string,
): Promise<ReviewSnapshot> {
  await lockReviewItems(tx, orgId, [itemId]);
  const snapshot = await snapshotFor(tx, orgId, itemId);
  if (!snapshot) throw notFound("content_not_found", "Content item not found");
  return snapshot;
}

export async function lockReviewLinks(
  tx: Tx,
  orgId: string,
  itemIds: string[],
  kind: "post" | "all" = "post",
) {
  const links = schema.clientReviewLinks;
  return tx
    .select(LINK_COLUMNS)
    .from(links)
    .where(
      and(
        eq(links.orgId, orgId),
        inArray(links.contentItemId, itemIds),
        kind === "post" ? eq(links.linkedinDocument, false) : undefined,
        isNull(links.revokedAt),
      ),
    )
    .orderBy(asc(links.id))
    .for("update");
}
