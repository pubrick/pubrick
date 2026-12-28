import { createHash } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { schema, withTenantResourceAdmission } from "@pubrick/db";
import { and, eq } from "drizzle-orm";
import { badRequest, conflict, notFound, tooManyRequests } from "../api-error";
import { linkedinReview, requireLinkedinClientApproval } from "../client-review/linkedin-review";
import { db } from "../db";
import { authorizeRequestActor } from "../request-authority-admission";
import { tenantQuotaMode, withQuotaErrors } from "../tenant-quota";
import { ContentRepository } from "./content.repository";
import { LinkedinDocumentRepository, pageIdentity } from "./linkedin-document.repository";
import {
  assembleLinkedinPdf,
  LinkedinSlideTextOverflowError,
  renderLinkedinSlide,
} from "./linkedin-pdf-render";
import { lockProjectItem } from "./project-lock";

const { linkedinDocumentDeliveries: deliveries, adaptations, channels } = schema;
class AlreadyQueued extends Error {
  constructor(readonly deliveryItemId: string) {
    super("This revision is already queued");
  }
}
const changed = () =>
  conflict("linkedin_document_changed", "Reload and review this LinkedIn document");
let rendering = 0;
async function bounded<T>(run: () => Promise<T>) {
  if (rendering >= 4)
    throw tooManyRequests(
      "instagram_studio_export_busy",
      "Another document is rendering. Try again shortly.",
    );
  rendering++;
  try {
    return await run();
  } catch (error) {
    if (error instanceof LinkedinSlideTextOverflowError)
      throw badRequest("instagram_studio_text_overflow", "The slide text does not fit.");
    throw badRequest("linkedin_document_render_failed", "The document could not be rendered.");
  } finally {
    rendering--;
  }
}

@Injectable()
export class LinkedinDocumentDeliveryRepository {
  constructor(
    private readonly documents: LinkedinDocumentRepository,
    private readonly content: ContentRepository,
  ) {}
  async receipt(orgId: string, itemId: string) {
    const [entry] = await db
      .select({ pdf: deliveries.pdf })
      .from(deliveries)
      .where(and(eq(deliveries.orgId, orgId), eq(deliveries.deliveryItemId, itemId)));
    if (!entry) throw notFound("content_not_found", "Document delivery not found");
    return entry.pdf;
  }
  async preview(orgId: string, itemId: string, revision: number, position: number) {
    const doc = await this.documents.get(orgId, itemId);
    const slide = doc?.slides[position - 1];
    if (!doc || doc.revision !== revision || !slide) throw changed();
    return bounded(() => renderLinkedinSlide(slide, position, doc.slides.length));
  }
  private async render(orgId: string, itemId: string, revision: number) {
    const current = await linkedinReview(db, orgId, itemId);
    if (!current || current.revision !== revision) throw changed();
    const pdf = await bounded(async () => {
      const pages: Buffer[] = [];
      for (const [index, slide] of current.slides.entries()) {
        pages.push(await renderLinkedinSlide(slide, index + 1, current.slides.length));
      }
      const bytes = assembleLinkedinPdf(pages, current.documentTitle);
      if (bytes.length > 25_000_000) throw new Error("Document too large");
      return bytes;
    });
    return { current, pdf };
  }
  async review(orgId: string, itemId: string, revision: number) {
    // Refuse an unreadable or oversized page before accepting editorial approval.
    await this.render(orgId, itemId, revision);
    return this.documents.checkRevision(orgId, itemId, revision, "review");
  }
  async download(orgId: string, itemId: string, revision: number) {
    const { pdf } = await this.render(orgId, itemId, revision);
    await this.documents.checkRevision(orgId, itemId, revision, "export");
    return pdf;
  }
  async publish(orgId: string, itemId: string, revision: number) {
    const saved = await this.documents.get(orgId, itemId);
    if (!saved?.reviewed || saved.revision !== revision || !saved.pageUrn || !saved.caption.trim())
      throw changed();
    if (saved.deliveryItemId) return { deliveryItemId: saved.deliveryItemId };
    // Rendering and all filesystem reads precede quota and publication locks.
    const { current, pdf } = await this.render(orgId, itemId, revision);
    const sha256 = createHash("sha256").update(pdf).digest("hex");
    return withQuotaErrors(() =>
      withTenantResourceAdmission(
        orgId,
        db,
        { ...tenantQuotaMode(), authorizeActor: authorizeRequestActor },
        { resource: "mediaBytes", additional: pdf.length },
        async (tx) => {
          let pageId: string | undefined;
          const item = await lockProjectItem(tx, orgId, itemId, async (brandId) => {
            const page = await pageIdentity(tx, orgId, brandId, current.pageUrn);
            if (!page || !current.pageUrn || page.name !== current.pageName) throw changed();
            const [locked] = await tx
              .select({ id: channels.id })
              .from(channels)
              .where(
                and(
                  eq(channels.orgId, orgId),
                  eq(channels.id, page.id),
                  eq(channels.connectionTarget, current.pageUrn),
                  eq(channels.connectionAccount, page.name),
                ),
              )
              .for("share");
            if (!locked) throw changed();
            pageId = locked.id;
          });
          if (!pageId || !current.pageUrn || !current.pageName) throw changed();
          const live = await linkedinReview(tx, orgId, itemId);
          if (!live || live.hash !== current.hash || live.revision !== revision) throw changed();
          await requireLinkedinClientApproval(tx, orgId, itemId);
          // One approved PDF has one durable attempt chain. A new copy has its own
          // content ID so no transition or job can touch the original destinations.
          const [exists] = await tx
            .select({ id: deliveries.deliveryItemId })
            .from(deliveries)
            .where(
              and(
                eq(deliveries.orgId, orgId),
                eq(deliveries.sourceItemId, itemId),
                eq(deliveries.revision, revision),
              ),
            );
          if (exists) throw new AlreadyQueued(exists.id);
          const deliveryItemId = await this.content.createInTx(tx, orgId, {
            brandId: item.brandId,
            title: current.documentTitle,
            body: current.caption,
            channelIds: [pageId],
          });
          const [target] = await tx
            .select({ id: adaptations.id })
            .from(adaptations)
            .where(
              and(
                eq(adaptations.orgId, orgId),
                eq(adaptations.contentItemId, deliveryItemId),
                eq(adaptations.channelId, pageId),
              ),
            );
          if (!target) throw notFound("adaptation_not_found", "Missing LinkedIn destination");
          await tx.insert(deliveries).values({
            orgId,
            brandId: item.brandId,
            sourceItemId: itemId,
            revision,
            deliveryItemId,
            adaptationId: target.id,
            pageUrn: current.pageUrn,
            pageName: current.pageName,
            title: current.documentTitle,
            caption: current.caption,
            sha256,
            pdf,
          });
          await this.content.approveInTransaction(orgId, tx, deliveryItemId, null);
          return { deliveryItemId };
        },
      ),
    ).catch((cause) => {
      if (cause instanceof AlreadyQueued) return { deliveryItemId: cause.deliveryItemId };
      throw cause;
    });
  }
}
