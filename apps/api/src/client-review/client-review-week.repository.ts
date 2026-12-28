import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { schema, withTenantResourceAdmissionWithHeldLocks } from "@pubrick/db";
import {
  type ClientReviewWeekCreate,
  type ClientReviewWeekGuest,
  isOrganizationManager,
  parseKeyRing,
  RUN_ADMISSION_LOCK_NAMESPACE,
} from "@pubrick/shared";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { badRequest, conflict, forbidden, gone, notFound } from "../api-error";
import {
  type EditorialSnapshot,
  hashEditorialSnapshot,
  readEditorialSnapshot,
} from "../content/editorial-snapshot";
import { InstagramStudioExportService } from "../content/instagram-studio-export.service";
import { db } from "../db";
import { env } from "../env";
import { holdOrganization } from "../organization-lock";
import { currentRequestAuthority } from "../request-authority";
import { authorizeRequestActor } from "../request-authority-admission";
import { tenantQuotaMode, withQuotaErrors } from "../tenant-quota";
import { linkedinReview } from "./linkedin-review";
import {
  LINK_COLUMNS,
  lockReviewItems,
  lockReviewLinks,
  matchesReview,
  requireReviewable,
  reviewIsOpen,
  sha256,
  type Tx,
} from "./review-links";
import { type PreparedStoryReview, prepareStoryReview } from "./story-review";

const { clientReviewLinks: links, instagramStudios: studios } = schema;
const closed = () => gone("client_review_link_closed", "Review link is no longer available");
const invalid = () => notFound("client_review_link_invalid", "Review link not found");
const chooseInstagram = () =>
  conflict("client_review_invalid", "Choose an Instagram draft for each day");
const changed = () =>
  conflict("client_review_invalid", "The current review changed. Reload the draft.");
type WeekItem = ClientReviewWeekCreate["items"][number];
type Series = { seriesHash: string; expiresAt: Date; replaceId?: string };

// An owner can rotate a single revision without seeing the original week URL.
// The DB holds only hashes. Try previous keys on reads during key rotation.
function itemTokens(seriesHash: string, itemId: string, id: string) {
  return parseKeyRing(env.APP_ENCRYPTION_KEY).map((key) =>
    createHmac("sha256", Buffer.from(key, "base64"))
      .update(`pubrick:client-review-week:v1:${seriesHash}:${itemId}:${id}`)
      .digest("base64url"),
  );
}

async function currentWeek(orgId: string, itemId: string, linkedinDocument: boolean) {
  const [link] = await db
    .select(LINK_COLUMNS)
    .from(links)
    .where(
      and(
        eq(links.orgId, orgId),
        eq(links.contentItemId, itemId),
        eq(links.linkedinDocument, linkedinDocument),
        isNull(links.revokedAt),
      ),
    );
  if (!link?.seriesHash || !link.reviewDay) throw changed();
  return { ...link, seriesHash: link.seriesHash, reviewDay: link.reviewDay };
}

async function managerTransaction<T>(orgId: string, run: (tx: Tx, brandId: string) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(${RUN_ADMISSION_LOCK_NAMESPACE},hashtext(${orgId}))`,
    );
    await holdOrganization(tx, orgId);
    // Each week route declares manager-only content scope. Recheck the actor
    // under the admission lock after waiting for any concurrent role changes.
    const actor = currentRequestAuthority();
    if (actor?.kind !== "session" || !actor.brandId || !(await authorizeRequestActor(tx, orgId)))
      throw forbidden("client_review_role_required", "Organization owner or admin required");
    const members = await tx
      .select({ role: schema.member.role })
      .from(schema.member)
      .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, actor.userId)))
      .orderBy(asc(schema.member.id))
      .for("share");
    if (!members.some((row) => isOrganizationManager(row.role)))
      throw forbidden("client_review_role_required", "Organization owner or admin required");
    return run(tx, actor.brandId);
  });
}

function requireInstagram(snapshot: EditorialSnapshot, stories?: boolean) {
  if (
    !snapshot.channels.some(
      (channel) =>
        channel.platform === "instagram" || (!stories && channel.platform === "instagram_native"),
    )
  )
    throw chooseInstagram();
}

@Injectable()
export class ClientReviewWeekRepository {
  constructor(private readonly exporter: InstagramStudioExportService) {}

  async create(
    orgId: string,
    itemId: string,
    userId: string,
    input: ClientReviewWeekCreate,
    signal: AbortSignal,
  ) {
    if (input.items[0]?.itemId.toLowerCase() !== itemId.toLowerCase())
      throw badRequest("client_review_invalid", "The first post must match the request");
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + input.expiresInHours * 3_600_000);
    await this.write(orgId, userId, input.items, { seriesHash: sha256(token), expiresAt }, signal);
    return { token, expiresAt: expiresAt.toISOString(), status: "pending" as const };
  }

  async refresh(
    orgId: string,
    itemId: string,
    userId: string,
    signal: AbortSignal,
    linkedinDocument = false,
    expectedRevision?: number,
  ) {
    const link = await currentWeek(orgId, itemId, linkedinDocument);
    if (link.expiresAt.getTime() <= Date.now()) throw closed();
    const item: WeekItem = {
      itemId,
      day: link.reviewDay,
      ...(link.linkedinDocument
        ? { linkedinDocument: true, linkedinRevision: expectedRevision }
        : { stories: !!link.storyReview }),
    };
    await this.write(
      orgId,
      userId,
      [item],
      { seriesHash: link.seriesHash, expiresAt: link.expiresAt, replaceId: link.id },
      signal,
    );
  }

  private async write(
    orgId: string,
    userId: string,
    items: WeekItem[],
    series: Series,
    signal: AbortSignal,
  ) {
    const prepared = new Map<string, PreparedStoryReview>();
    try {
      // Render outside the transaction. Recheck the source revision, role,
      // brand and current link under locks before saving any output.
      for (const item of items) {
        if (!item.stories) continue;
        const actor = currentRequestAuthority();
        const snapshot = await readEditorialSnapshot(db, orgId, item.itemId);
        if (!snapshot || actor?.kind !== "session" || actor.brandId !== snapshot.brandId)
          throw notFound("content_not_found", "Content item not found");
        requireInstagram(snapshot, true);
        const [project] = await db
          .select({ revision: studios.revision })
          .from(studios)
          .where(
            and(
              eq(studios.orgId, orgId),
              eq(studios.brandId, snapshot.brandId),
              eq(studios.contentItemId, item.itemId),
              eq(studios.format, "stories"),
            ),
          );
        if (!project)
          throw conflict("instagram_studio_changed", "Save the Stories project before sharing it.");
        prepared.set(
          item.itemId,
          await prepareStoryReview(orgId, item.itemId, project.revision, this.exporter, signal),
        );
      }
      const additional = [...prepared.values()]
        .flatMap((story) => story.manifest.assets)
        .reduce((sum, asset) => sum + asset.byteSize, 0);
      const save = async (tx: Tx, brandId: string) => {
        signal.throwIfAborted();
        const ids = [...new Set(items.map((item) => item.itemId.toLowerCase()))];
        await lockReviewItems(tx, orgId, ids, brandId);
        const current = await lockReviewLinks(tx, orgId, ids, "all");

        if (series.expiresAt.getTime() <= Date.now()) throw closed();
        for (const item of items) {
          const snapshot = await readEditorialSnapshot(tx, orgId, item.itemId);
          if (!snapshot) throw notFound("content_not_found", "Content item not found");
          const previous = current.find(
            (row) =>
              row.contentItemId === snapshot.itemId &&
              row.linkedinDocument === !!item.linkedinDocument,
          );
          if (series.replaceId ? previous?.id !== series.replaceId : !!previous) throw changed();
          const document = item.linkedinDocument
            ? await linkedinReview(tx, orgId, snapshot.itemId)
            : null;
          if (item.linkedinDocument) {
            if (!document || document.revision !== item.linkedinRevision)
              throw conflict(
                "linkedin_document_changed",
                "Reload and complete this LinkedIn document before sharing",
              );
            // The source lock also serializes enqueue. A new review can only
            // control a future delivery, never recall a job already handed off.
            const d = schema.linkedinDocumentDeliveries;
            const [sent] = await tx
              .select({ id: d.deliveryItemId })
              .from(d)
              .where(
                and(
                  eq(d.orgId, orgId),
                  eq(d.sourceItemId, snapshot.itemId),
                  eq(d.revision, document.revision),
                ),
              );
            if (sent)
              throw conflict(
                "linkedin_delivery_locked",
                "Create a new document revision before requesting another review",
              );
          } else requireInstagram(snapshot, item.stories);
          if (previous) {
            if (await matchesReview(tx, snapshot, previous))
              throw conflict("client_review_invalid", "Only changed drafts need a new review");
            await tx
              .update(links)
              .set({ revokedAt: new Date() })
              .where(and(eq(links.orgId, orgId), eq(links.id, previous.id)));
          }
          const story = item.stories ? prepared.get(item.itemId) : undefined;
          await story?.save(tx);
          if (!document) await requireReviewable(tx, snapshot, story?.manifest);
          const id = randomUUID();
          const [token] = itemTokens(series.seriesHash, snapshot.itemId, id);
          if (!token) throw new Error("Missing review signing key");
          await tx.insert(links).values({
            id,
            orgId,
            contentItemId: snapshot.itemId,
            seriesHash: series.seriesHash,
            reviewDay: item.day,
            storyReview: story?.manifest,
            tokenHash: sha256(token),
            linkedinDocument: !!document,
            snapshotHash: document?.hash ?? hashEditorialSnapshot(snapshot),
            expiresAt: series.expiresAt,
            createdBy: userId,
          });
        }
        signal.throwIfAborted();
      };
      await withQuotaErrors(() =>
        managerTransaction(orgId, (tx, brandId) =>
          additional
            ? withTenantResourceAdmissionWithHeldLocks(
                orgId,
                tx,
                { ...tenantQuotaMode(), authorizeActor: authorizeRequestActor },
                { resource: "mediaBytes", additional },
                (tx) => save(tx, brandId),
              )
            : save(tx, brandId),
        ),
      );
    } catch (error) {
      await Promise.allSettled([...prepared.values()].map((story) => story.cleanup()));
      throw error;
    }
  }

  async revoke(orgId: string, itemId: string, linkedinDocument = false) {
    const target = await currentWeek(orgId, itemId, linkedinDocument);
    await managerTransaction(orgId, async (tx, brandId) => {
      const group = and(
        eq(links.orgId, orgId),
        eq(links.seriesHash, target.seriesHash),
        isNull(links.revokedAt),
      );
      const rows = await tx.select({ id: links.contentItemId }).from(links).where(group);
      if (!rows.length) throw changed();
      const ids = [...new Set(rows.map((row) => row.id))];
      await lockReviewItems(tx, orgId, ids, brandId);
      const current = await lockReviewLinks(tx, orgId, ids, "all");
      if (!current.some((link) => link.id === target.id)) throw changed();
      await tx.update(links).set({ revokedAt: new Date() }).where(group);
    });
  }

  async guest(token: string): Promise<ClientReviewWeekGuest> {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalid();
    const seriesHash = sha256(token);
    const rows = await db
      .select({ ...LINK_COLUMNS, tokenHash: links.tokenHash })
      .from(links)
      .where(and(eq(links.seriesHash, seriesHash), isNull(links.revokedAt)))
      .orderBy(asc(links.reviewDay), asc(links.contentItemId), asc(links.linkedinDocument));
    const first = rows[0];
    if (!first) {
      const [old] = await db
        .select({ id: links.id })
        .from(links)
        .where(eq(links.seriesHash, seriesHash))
        .limit(1);
      throw old ? closed() : invalid();
    }
    if (first.expiresAt.getTime() <= Date.now()) throw closed();
    const items: ClientReviewWeekGuest["items"] = [];
    for (const row of rows) {
      if (!row.reviewDay || row.orgId !== first.orgId || row.expiresAt.getTime() <= Date.now())
        throw closed();
      const snapshot = await readEditorialSnapshot(db, row.orgId, row.contentItemId);
      const live =
        snapshot && reviewIsOpen(snapshot.status, row) && (await matchesReview(db, snapshot, row));
      const child = live
        ? itemTokens(seriesHash, row.contentItemId, row.id).find(
            (value) => sha256(value) === row.tokenHash,
          )
        : null;
      items.push({
        day: row.reviewDay,
        ...(row.linkedinDocument ? { linkedinDocument: true as const } : {}),
        token: child ?? null,
        ...(!snapshot || !reviewIsOpen(snapshot.status, row) ? { closed: true } : {}),
      });
    }
    return { expiresAt: first.expiresAt.toISOString(), items };
  }
}
