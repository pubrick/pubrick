import { Injectable } from "@nestjs/common";
import { schema } from "@pubrick/db";
import type { LinkedinDocument, LinkedinDocumentSave } from "@pubrick/shared";
import { and, asc, eq, gt, isNotNull, isNull, or, sql } from "drizzle-orm";
import { badRequest, conflict, notFound } from "../api-error";
import { requireLinkedinClientApproval } from "../client-review/linkedin-review";
import { db } from "../db";
import { lockCarouselImages } from "./carousel-media";
import { lockProjectItem, type ProjectTransaction } from "./project-lock";

const {
  channels,
  contentItems,
  linkedinDocumentDeliveries: deliveries,
  linkedinDocuments: projects,
  linkedinDocumentSlides: slides,
} = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
export async function pageIdentity(tx: Tx, orgId: string, brandId: string, pageUrn: string | null) {
  if (!pageUrn) return null;
  const [page] = await tx
    .select({ id: channels.id, name: channels.connectionAccount })
    .from(channels)
    .where(
      and(
        eq(channels.orgId, orgId),
        eq(channels.brandId, brandId),
        eq(channels.platform, "linkedin"),
        eq(channels.connectionTarget, pageUrn),
        isNotNull(channels.credentialsEncrypted),
        isNull(channels.connectionDisconnectedAt),
        or(isNull(channels.healthOk), eq(channels.healthOk, true)),
        gt(channels.connectionExpiresAt, sql`clock_timestamp()`),
      ),
    )
    .orderBy(asc(channels.id))
    .limit(1);
  if (!page?.name)
    throw notFound("channel_not_found", "Choose a connected LinkedIn Page in this brand");
  return { id: page.id, name: page.name };
}
const changed = () =>
  conflict("linkedin_document_changed", "Reload the saved LinkedIn document before continuing");

@Injectable()
export class LinkedinDocumentRepository {
  async get(orgId: string, contentItemId: string): Promise<LinkedinDocument | null> {
    return db.transaction(
      async (tx) => {
        const [row] = await tx
          .select({
            revision: projects.revision,
            caption: projects.caption,
            documentTitle: projects.documentTitle,
            pageUrn: projects.pageUrn,
            pageName: projects.pageName,
            reviewed: projects.reviewed,
          })
          .from(contentItems)
          .leftJoin(
            projects,
            and(eq(projects.orgId, orgId), eq(projects.contentItemId, contentItems.id)),
          )
          .where(and(eq(contentItems.orgId, orgId), eq(contentItems.id, contentItemId)));
        if (!row) throw notFound("content_not_found", "Content item not found");
        if (
          row.revision === null ||
          row.caption === null ||
          row.documentTitle === null ||
          row.reviewed === null
        )
          return null;
        const [delivery] = await tx
          .select({ deliveryItemId: deliveries.deliveryItemId })
          .from(deliveries)
          .where(
            and(
              eq(deliveries.orgId, orgId),
              eq(deliveries.sourceItemId, contentItemId),
              eq(deliveries.revision, row.revision),
            ),
          );
        const ordered = await tx
          .select({ id: slides.id, text: slides.text, mediaId: slides.mediaId })
          .from(slides)
          .where(and(eq(slides.orgId, orgId), eq(slides.contentItemId, contentItemId)))
          .orderBy(asc(slides.position));
        return {
          ...row,
          ...delivery,
          revision: row.revision,
          caption: row.caption,
          documentTitle: row.documentTitle,
          reviewed: row.reviewed,
          slides: ordered,
        };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async save(
    orgId: string,
    contentItemId: string,
    data: LinkedinDocumentSave,
  ): Promise<LinkedinDocument> {
    return db.transaction((tx) => this.saveInTransaction(orgId, tx, contentItemId, data));
  }

  async saveInTransaction(
    orgId: string,
    tx: ProjectTransaction,
    contentItemId: string,
    data: LinkedinDocumentSave,
  ): Promise<LinkedinDocument> {
    const item = await lockProjectItem(tx, orgId, contentItemId);
    const projectScope = and(eq(projects.orgId, orgId), eq(projects.contentItemId, contentItemId));
    const [current] = await tx
      .select({ revision: projects.revision })
      .from(projects)
      .where(projectScope);
    if ((current?.revision ?? 0) !== data.expectedRevision) {
      throw changed();
    }
    const pageName = (await pageIdentity(tx, orgId, item.brandId, data.pageUrn))?.name ?? null;
    await lockCarouselImages(tx, orgId, item.brandId, data.slides);
    const revision = data.expectedRevision + 1;
    const header = {
      revision,
      caption: data.caption,
      documentTitle: data.documentTitle,
      pageUrn: data.pageUrn,
      pageName,
      reviewed: false,
    };
    if (current) {
      await tx.update(projects).set(header).where(projectScope);
      await tx
        .delete(slides)
        .where(and(eq(slides.orgId, orgId), eq(slides.contentItemId, contentItemId)));
    } else {
      await tx.insert(projects).values({ orgId, brandId: item.brandId, contentItemId, ...header });
    }
    await tx.insert(slides).values(
      data.slides.map((slide, position) => ({
        ...slide,
        orgId,
        brandId: item.brandId,
        contentItemId,
        position,
      })),
    );
    return { ...header, slides: data.slides };
  }

  async checkRevision(
    orgId: string,
    contentItemId: string,
    expectedRevision: number,
    action: "review" | "export",
  ) {
    return db.transaction(async (tx) => {
      const item = await lockProjectItem(tx, orgId, contentItemId);
      const scope = and(eq(projects.orgId, orgId), eq(projects.contentItemId, contentItemId));
      const [current] = await tx
        .select({
          revision: projects.revision,
          reviewed: projects.reviewed,
          pageUrn: projects.pageUrn,
          pageName: projects.pageName,
        })
        .from(projects)
        .where(scope);
      if (
        !current ||
        current.revision !== expectedRevision ||
        (action === "export" && !current.reviewed)
      )
        throw changed();
      if (
        ((await pageIdentity(tx, orgId, item.brandId, current.pageUrn))?.name ?? null) !==
        current.pageName
      )
        throw changed();
      if (action === "export") await requireLinkedinClientApproval(tx, orgId, contentItemId);
      if (action === "review") {
        const pages = await tx
          .select({ text: slides.text, mediaId: slides.mediaId })
          .from(slides)
          .where(and(eq(slides.orgId, orgId), eq(slides.contentItemId, contentItemId)));
        if (pages.length < 2 || pages.some((p) => !p.text.trim() && !p.mediaId))
          throw badRequest("invalid_request", "Complete each slide before approval");
        await tx.update(projects).set({ reviewed: true }).where(scope);
      }
      return { revision: current.revision, reviewed: true };
    });
  }
}
