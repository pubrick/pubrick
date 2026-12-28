import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { schema } from "@pubrick/db";
import { VISUAL_FORMATS, type VisualSeriesCreate, type VisualSeriesSource } from "@pubrick/shared";
import { and, eq, exists, notExists } from "drizzle-orm";
import { conflict, notFound } from "../api-error";
import { db } from "../db";
import { lockCarouselImages } from "./carousel-media";
import { InstagramCarouselRepository } from "./instagram-carousel.repository";
import { InstagramStudioRepository } from "./instagram-studio.repository";
import { LinkedinDocumentRepository } from "./linkedin-document.repository";
import { lockProjectItem, type ProjectTransaction } from "./project-lock";

const {
  contentItems: items,
  instagramCarousels: carousels,
  instagramStudios: studios,
  linkedinDocuments: documents,
  linkedinDocumentDeliveries: deliveries,
} = schema;

@Injectable()
export class VisualSeriesRepository {
  constructor(
    private readonly carousel: InstagramCarouselRepository,
    private readonly studio: InstagramStudioRepository,
    private readonly linkedin: LinkedinDocumentRepository,
  ) {}

  async source(
    orgId: string,
    itemId: string,
    reader: typeof db | ProjectTransaction = db,
  ): Promise<VisualSeriesSource> {
    // Use explicit parameters in the subqueries. A bare id there belongs to the inner table.
    const studio = (format: "reel" | "stories") =>
      exists(
        reader
          .select({ id: studios.contentItemId })
          .from(studios)
          .where(
            and(
              eq(studios.orgId, orgId),
              eq(studios.contentItemId, itemId),
              eq(studios.format, format),
            ),
          ),
      );
    const [item] = await reader
      .select({
        body: items.body,
        title: items.title,
        bodyRevision: items.bodyRevision,
        coverMediaId: items.coverMediaId,
        carousel: exists(
          reader
            .select({ id: carousels.contentItemId })
            .from(carousels)
            .where(and(eq(carousels.orgId, orgId), eq(carousels.contentItemId, itemId))),
        ),
        reel: studio("reel"),
        stories: studio("stories"),
        linkedin: exists(
          reader
            .select({ id: documents.contentItemId })
            .from(documents)
            .where(and(eq(documents.orgId, orgId), eq(documents.contentItemId, itemId))),
        ),
      })
      .from(items)
      .where(
        and(
          eq(items.orgId, orgId),
          eq(items.id, itemId),
          notExists(
            reader
              .select({ id: deliveries.deliveryItemId })
              .from(deliveries)
              .where(and(eq(deliveries.orgId, orgId), eq(deliveries.deliveryItemId, itemId))),
          ),
        ),
      );
    if (!item) throw notFound("content_not_found", "Source post not found");
    const { body, title, bodyRevision, coverMediaId } = item;
    return {
      body,
      title,
      bodyRevision,
      coverMediaId,
      saved: VISUAL_FORMATS.filter((f) => item[f]),
    };
  }

  async create(orgId: string, itemId: string, input: VisualSeriesCreate) {
    return db.transaction(async (tx) => {
      const item = await lockProjectItem(tx, orgId, itemId);
      const source = await this.source(orgId, itemId, tx);
      if (
        source.bodyRevision !== input.expectedBodyRevision ||
        input.formats.some((f) => source.saved.includes(f))
      ) {
        throw conflict(
          "visual_series_changed",
          "The post or selected formats changed. Reopen the series.",
        );
      }
      const header = { caption: input.caption, expectedRevision: 0 };
      const slides = () => input.slides.map((slide) => ({ ...slide, id: randomUUID() }));
      // Require images even for a studio-only selection. Video replacement
      // remains available in the dedicated shot editor.
      if (!input.formats.includes("carousel") && !input.formats.includes("linkedin")) {
        await lockCarouselImages(tx, orgId, item.brandId, input.slides);
      }
      for (const format of VISUAL_FORMATS) {
        if (!input.formats.includes(format)) continue;
        if (format === "carousel") {
          await this.carousel.saveInTransaction(orgId, tx, itemId, { ...header, slides: slides() });
        } else if (format === "linkedin") {
          if (!input.documentTitle)
            throw conflict("visual_series_changed", "A document title is required");
          await this.linkedin.saveInTransaction(orgId, tx, itemId, {
            ...header,
            slides: slides(),
            documentTitle: input.documentTitle,
            pageUrn: null,
          });
        } else {
          const shots = slides().map((slide) => ({ ...slide, direction: "", durationSeconds: 3 }));
          await this.studio.saveInTransaction(orgId, tx, itemId, format, { ...header, shots });
        }
      }
      return { created: input.formats };
    });
  }
}
