import { randomBytes } from "node:crypto";
import { Injectable, NotFoundException } from "@nestjs/common";
import { schema } from "@pubrick/db";
import type {
  ClientReviewCreate,
  ClientReviewGuest,
  ClientReviewStatus,
  ClientReviewVerdictInput,
} from "@pubrick/shared";
import { isOrganizationManager } from "@pubrick/shared";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { badRequest, conflict, forbidden, gone, notFound } from "../api-error";
import {
  type EditorialSnapshot as ReviewSnapshot,
  readEditorialSnapshot as snapshotFor,
  hashEditorialSnapshot as snapshotHash,
} from "../content/editorial-snapshot";
import { renderLinkedinSlide } from "../content/linkedin-pdf-render";
import { db } from "../db";
import { MediaRepository } from "../media/media.repository";
import { holdOrganization } from "../organization-lock";
import { hasReviewAsset, instagramGuestChannels, reviewSelection } from "./instagram-review-media";
import { linkedinReview } from "./linkedin-review";
import {
  LINK_COLUMNS,
  lockItemForLink,
  lockReviewLinks,
  matchesReview,
  type Reader,
  requireReviewable,
  reviewIsOpen,
  sha256,
  type Tx,
} from "./review-links";

async function latestLink(
  reader: Reader,
  orgId: string,
  itemId: string,
  linkedinDocument: boolean,
) {
  const [link] = await reader
    .select(LINK_COLUMNS)
    .from(schema.clientReviewLinks)
    .where(
      and(
        eq(schema.clientReviewLinks.orgId, orgId),
        eq(schema.clientReviewLinks.contentItemId, itemId),
        eq(schema.clientReviewLinks.linkedinDocument, linkedinDocument),
      ),
    )
    .orderBy(
      sql`(${schema.clientReviewLinks.revokedAt} IS NULL) DESC`,
      desc(schema.clientReviewLinks.createdAt),
      desc(schema.clientReviewLinks.id),
    )
    .limit(1);
  return link ?? null;
}

/** Called from ContentRepository.approve after its adaptation and item locks. */
export async function requireClientReviewApproval(tx: Tx, orgId: string, itemId: string) {
  const [link] = await tx
    .select(LINK_COLUMNS)
    .from(schema.clientReviewLinks)
    .where(
      and(
        eq(schema.clientReviewLinks.orgId, orgId),
        eq(schema.clientReviewLinks.contentItemId, itemId),
        eq(schema.clientReviewLinks.linkedinDocument, false),
        isNull(schema.clientReviewLinks.revokedAt),
      ),
    )
    .limit(1)
    .for("update");
  if (!link) return;
  const snapshot = await snapshotFor(tx, orgId, itemId);
  if (!snapshot || link.verdict !== "approved" || !(await matchesReview(tx, snapshot, link))) {
    throw conflict(
      "client_review_required",
      "Current client approval is required before publishing",
    );
  }
  // A verdict recorded before expiry remains evidence after the link closes.
  // An unanswered expired link still blocks until an owner revokes or reissues it.
}

@Injectable()
export class ClientReviewRepository {
  constructor(private readonly media: MediaRepository) {}

  private async requireOwner(orgId: string, userId: string) {
    const memberships = await db
      .select({ role: schema.member.role })
      .from(schema.member)
      .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, userId)));
    if (!memberships.some((membership) => isOrganizationManager(membership.role))) {
      throw forbidden("client_review_role_required", "Organization owner or admin required");
    }
  }

  async create(orgId: string, itemId: string, userId: string, input: ClientReviewCreate) {
    await this.requireOwner(orgId, userId);
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + input.expiresInHours * 3_600_000);
    await db.transaction(async (tx) => {
      await holdOrganization(tx, orgId);
      const snapshot = await lockItemForLink(tx, orgId, itemId);
      await requireReviewable(tx, snapshot);
      const [current] = await lockReviewLinks(tx, orgId, [itemId]);
      if (current?.seriesHash)
        throw conflict(
          "client_review_invalid",
          "Revoke the weekly review before replacing its link",
        );
      await tx
        .update(schema.clientReviewLinks)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(schema.clientReviewLinks.orgId, orgId),
            eq(schema.clientReviewLinks.contentItemId, itemId),
            eq(schema.clientReviewLinks.linkedinDocument, false),
            isNull(schema.clientReviewLinks.revokedAt),
          ),
        );
      await tx.insert(schema.clientReviewLinks).values({
        orgId,
        contentItemId: itemId,
        tokenHash: sha256(token),
        snapshotHash: snapshotHash(snapshot),
        expiresAt,
        createdBy: userId,
      });
    });
    return { token, expiresAt: expiresAt.toISOString(), status: "pending" as const };
  }

  async status(
    orgId: string,
    itemId: string,
    linkedinDocument = false,
  ): Promise<ClientReviewStatus> {
    const snapshot = await snapshotFor(db, orgId, itemId);
    if (!snapshot) throw notFound("content_not_found", "Content item not found");
    const link = await latestLink(db, orgId, itemId, linkedinDocument);
    if (!link) return { status: "none", expiresAt: null, reviewedAt: null, comment: null };
    const status = link.revokedAt
      ? "revoked"
      : !(await matchesReview(db, snapshot, link))
        ? "stale"
        : (link.verdict ?? (link.expiresAt.getTime() <= Date.now() ? "expired" : "pending"));
    return {
      status,
      ...(!link.revokedAt && link.reviewDay ? { reviewDay: link.reviewDay } : {}),
      expiresAt: link.expiresAt.toISOString(),
      reviewedAt: link.reviewedAt?.toISOString() ?? null,
      comment: link.comment,
    };
  }

  async revoke(orgId: string, itemId: string, userId: string): Promise<void> {
    await this.requireOwner(orgId, userId);
    await db.transaction(async (tx) => {
      await lockItemForLink(tx, orgId, itemId);
      const [current] = await lockReviewLinks(tx, orgId, [itemId]);
      if (current?.seriesHash)
        throw conflict("client_review_invalid", "Revoke the entire weekly review instead");
      await tx
        .update(schema.clientReviewLinks)
        .set({ revokedAt: new Date() })
        .where(
          and(
            eq(schema.clientReviewLinks.orgId, orgId),
            eq(schema.clientReviewLinks.contentItemId, itemId),
            eq(schema.clientReviewLinks.linkedinDocument, false),
            isNull(schema.clientReviewLinks.revokedAt),
          ),
        );
    });
  }

  private async guestLink(token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw notFound("client_review_link_invalid", "Review link not found");
    }
    // The hash is the only value queried. Neither database nor logs receive the capability.
    const [link] = await db
      .select(LINK_COLUMNS)
      .from(schema.clientReviewLinks)
      .where(eq(schema.clientReviewLinks.tokenHash, sha256(token)))
      .limit(1);
    if (!link) throw notFound("client_review_link_invalid", "Review link not found");
    return link;
  }

  private async livePreview(
    token: string,
    cached?: Awaited<ReturnType<ClientReviewRepository["guestLink"]>>,
  ) {
    const link = cached ?? (await this.guestLink(token));
    if (link.linkedinDocument || link.revokedAt || link.expiresAt.getTime() <= Date.now()) {
      throw gone("client_review_link_closed", "Review link is no longer available");
    }
    const snapshot = await snapshotFor(db, link.orgId, link.contentItemId);
    if (
      !snapshot ||
      !reviewIsOpen(snapshot.status, link) ||
      !(await matchesReview(db, snapshot, link))
    ) {
      throw gone("client_review_link_closed", "Review link is no longer available");
    }
    return { link, snapshot };
  }

  async instagramMedia(token: string, channel: number, position: number) {
    const { link, snapshot } = await this.livePreview(token);
    const destination = snapshot.channels[channel];
    const asset = destination && reviewSelection(destination, link.storyReview)?.assets[position];
    if (!asset || !(await hasReviewAsset(db, snapshot, asset))) throw new NotFoundException();
    return {
      asset,
      stillVisible: async () => {
        const current = await this.livePreview(token);
        return current.link.id === link.id && hasReviewAsset(db, current.snapshot, asset);
      },
    };
  }

  private async liveDocument(
    token: string,
    cached?: Awaited<ReturnType<ClientReviewRepository["guestLink"]>>,
  ) {
    const link = cached ?? (await this.guestLink(token));
    if (!link.linkedinDocument || link.revokedAt || link.expiresAt.getTime() <= Date.now())
      throw gone("client_review_link_closed", "Review link is no longer available");
    const document = await linkedinReview(db, link.orgId, link.contentItemId);
    if (!document || document.hash !== link.snapshotHash)
      throw gone("client_review_link_closed", "Review link is no longer available");
    return { link, document };
  }

  async linkedinImage(token: string, position: number) {
    const { document } = await this.liveDocument(token);
    const slide = document.slides[position];
    if (!slide) throw new NotFoundException();
    // Only the rendered page may leave this route, never the uncropped photo.
    const bytes = await renderLinkedinSlide(slide, position + 1, document.slides.length).catch(
      () => {
        throw new NotFoundException();
      },
    );
    await this.liveDocument(token);
    return bytes;
  }

  async guest(token: string): Promise<ClientReviewGuest> {
    const link = await this.guestLink(token);
    const decision = {
      status: link.verdict ?? ("pending" as const),
      expiresAt: link.expiresAt.toISOString(),
      comment: link.comment,
      reviewedAt: link.reviewedAt?.toISOString() ?? null,
    };
    if (link.linkedinDocument) {
      const { document } = await this.liveDocument(token, link);
      return {
        ...decision,
        preview: {
          title: document.documentTitle,
          body: document.caption,
          channels: [],
          coverUrl: null,
          videoUrl: null,
          images: [],
          linkedinDocument: {
            revision: document.revision,
            pageName: document.pageName,
            pageId: document.pageUrn?.split(":").at(-1) ?? null,
            slides: document.slides.map(({ text, mediaId }) => ({ text, hasImage: !!mediaId })),
          },
        },
      };
    }
    const { snapshot } = await this.livePreview(token, link);
    return {
      ...decision,
      preview: {
        title: snapshot.title,
        body: snapshot.body,
        channels: instagramGuestChannels(token, snapshot, link.storyReview),
        coverUrl: snapshot.coverMediaId ? `/api/client-review/${token}/cover` : null,
        videoUrl: snapshot.videoMediaId ? `/api/client-review/${token}/video` : null,
        images: snapshot.images.map(({ mediaId: _mediaId, ...image }) => image),
      },
    };
  }

  async cover(token: string): Promise<Buffer> {
    const { snapshot } = await this.livePreview(token);
    if (!snapshot.coverMediaId) throw notFound("client_review_link_invalid", "Cover not found");
    const [asset] = await db
      .select({ id: schema.mediaAssets.id })
      .from(schema.mediaAssets)
      .where(
        and(
          eq(schema.mediaAssets.id, snapshot.coverMediaId),
          eq(schema.mediaAssets.orgId, snapshot.orgId),
          eq(schema.mediaAssets.brandId, snapshot.brandId),
        ),
      )
      .limit(1);
    if (!asset) throw notFound("client_review_link_invalid", "Cover not found");
    return this.media.file(snapshot.orgId, asset.id);
  }

  async inlineImage(token: string, slotId: string): Promise<Buffer> {
    const { snapshot } = await this.livePreview(token);
    const slot = snapshot.images.find((image) => image.id === slotId);
    if (!slot) throw notFound("client_review_link_invalid", "Image not found");
    const [asset] = await db
      .select({ id: schema.mediaAssets.id })
      .from(schema.mediaAssets)
      .where(
        and(
          eq(schema.mediaAssets.id, slot.mediaId),
          eq(schema.mediaAssets.orgId, snapshot.orgId),
          eq(schema.mediaAssets.brandId, snapshot.brandId),
          eq(schema.mediaAssets.kind, "image"),
        ),
      )
      .limit(1);
    if (!asset) throw notFound("client_review_link_invalid", "Image not found");
    return this.media.file(snapshot.orgId, asset.id);
  }

  async video(token: string): Promise<string> {
    const { snapshot } = await this.livePreview(token);
    if (!snapshot.videoMediaId) throw notFound("client_review_link_invalid", "Video not found");
    return this.media.videoForReview(snapshot.orgId, snapshot.brandId, snapshot.videoMediaId);
  }

  async verdict(token: string, input: ClientReviewVerdictInput) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw notFound("client_review_link_invalid", "Review link not found");
    }
    const comment = input.comment?.trim() || null;
    if (input.verdict === "changes_requested" && !comment) {
      throw badRequest("client_review_invalid", "Requesting changes requires a comment");
    }
    return db.transaction(async (tx) => {
      const [candidate] = await tx
        .select(LINK_COLUMNS)
        .from(schema.clientReviewLinks)
        .where(eq(schema.clientReviewLinks.tokenHash, sha256(token)))
        .limit(1);
      if (!candidate) {
        throw notFound("client_review_link_invalid", "Review link not found");
      }
      // Match the internal approval and link-management lock order. Taking the
      // link first while approval holds the item can otherwise deadlock.
      let snapshot: ReviewSnapshot;
      try {
        snapshot = await lockItemForLink(tx, candidate.orgId, candidate.contentItemId);
      } catch (error) {
        if (!(error instanceof NotFoundException)) throw error;
        throw gone("client_review_link_closed", "Review link is no longer available");
      }
      const [link] = await tx
        .select(LINK_COLUMNS)
        .from(schema.clientReviewLinks)
        .where(eq(schema.clientReviewLinks.id, candidate.id))
        .limit(1)
        .for("update");
      if (!link) throw gone("client_review_link_closed", "Review link is no longer available");
      if (link.revokedAt || link.expiresAt.getTime() <= Date.now()) {
        throw gone("client_review_link_closed", "Review link is no longer available");
      }
      if (link.verdict !== null) {
        throw conflict("client_review_link_closed", "Review decision has already been recorded");
      }
      if (!reviewIsOpen(snapshot.status, link) || !(await matchesReview(tx, snapshot, link))) {
        throw gone("client_review_link_closed", "Review link is no longer available");
      }
      const reviewedAt = new Date();
      await tx
        .update(schema.clientReviewLinks)
        .set({ verdict: input.verdict, comment, reviewedAt })
        .where(eq(schema.clientReviewLinks.id, link.id));
      return { status: input.verdict, comment, reviewedAt: reviewedAt.toISOString() };
    });
  }
}
