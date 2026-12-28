import { createHash } from "node:crypto";
import { schema } from "@pubrick/db";
import { and, asc, eq, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { conflict } from "../api-error";
import type { Reader, Tx } from "./review-links";

const {
  channels,
  contentItems,
  mediaAssets,
  clientReviewLinks: links,
  linkedinDocuments: documents,
  linkedinDocumentSlides: slides,
} = schema;

// Read the header, ordered slides and current Page together. Never bind a guest
// decision to the source draft, its channel versions or internal approval flag.
export async function linkedinReview(reader: Reader, orgId: string, itemId: string) {
  const page = reader
    .select({ name: channels.connectionAccount })
    .from(channels)
    .where(
      and(
        eq(channels.orgId, orgId),
        eq(channels.brandId, documents.brandId),
        eq(channels.platform, "linkedin"),
        eq(channels.connectionTarget, documents.pageUrn),
        isNotNull(channels.credentialsEncrypted),
        isNull(channels.connectionDisconnectedAt),
        or(isNull(channels.healthOk), eq(channels.healthOk, true)),
        gt(channels.connectionExpiresAt, sql`clock_timestamp()`),
      ),
    )
    .orderBy(asc(channels.id))
    .limit(1);
  const rows = await reader
    .select({
      revision: documents.revision,
      pageUrn: documents.pageUrn,
      pageName: documents.pageName,
      documentTitle: documents.documentTitle,
      caption: documents.caption,
      id: slides.id,
      position: slides.position,
      text: slides.text,
      mediaId: slides.mediaId,
      imageId: mediaAssets.id,
    })
    .from(documents)
    .innerJoin(
      contentItems,
      and(eq(contentItems.orgId, orgId), eq(contentItems.id, documents.contentItemId)),
    )
    .innerJoin(
      slides,
      and(eq(slides.orgId, orgId), eq(slides.contentItemId, documents.contentItemId)),
    )
    .leftJoin(
      mediaAssets,
      and(
        eq(mediaAssets.id, slides.mediaId),
        eq(mediaAssets.orgId, orgId),
        eq(mediaAssets.brandId, documents.brandId),
        eq(mediaAssets.kind, "image"),
      ),
    )
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.contentItemId, itemId),
        ne(contentItems.status, "archived"),
        or(isNull(documents.pageUrn), sql`${documents.pageName} = (${page})`),
      ),
    )
    .orderBy(asc(slides.position));
  const first = rows[0];
  if (
    !first ||
    rows.length < 2 ||
    rows.some(
      (row, index) =>
        row.position !== index || row.mediaId !== row.imageId || (!row.text.trim() && !row.mediaId),
    )
  )
    return null;
  const { revision, pageUrn, pageName, documentTitle, caption } = first;
  const document = {
    revision,
    pageUrn,
    pageName,
    documentTitle,
    caption,
    slides: rows.map(({ id, text, mediaId }) => ({ id, text, mediaId })),
  };
  return {
    ...document,
    hash: createHash("sha256")
      .update("linkedin-review:v1:")
      .update(JSON.stringify(document))
      .digest("hex"),
  };
}

/** Run under the project item lock before handing off an internally reviewed PDF. */
export async function requireLinkedinClientApproval(tx: Tx, orgId: string, itemId: string) {
  const [link] = await tx
    .select({ verdict: links.verdict, snapshotHash: links.snapshotHash })
    .from(links)
    .where(
      and(
        eq(links.orgId, orgId),
        eq(links.contentItemId, itemId),
        eq(links.linkedinDocument, true),
        isNull(links.revokedAt),
      ),
    )
    .for("update");
  if (
    link &&
    (link.verdict !== "approved" ||
      (await linkedinReview(tx, orgId, itemId))?.hash !== link.snapshotHash)
  )
    throw conflict(
      "client_review_required",
      "Current client approval is required for this LinkedIn document",
    );
}
