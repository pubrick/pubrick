import { Injectable } from "@nestjs/common";
import { schema } from "@pubrick/db";
import type { InstagramCarousel, InstagramCarouselSave } from "@pubrick/shared";
import { and, asc, eq } from "drizzle-orm";
import { conflict, notFound } from "../api-error";
import { db } from "../db";
import { lockCarouselImages } from "./carousel-media";
import { lockProjectItem, type ProjectTransaction } from "./project-lock";

const { contentItems, instagramCarousels: projects, instagramCarouselSlides: slides } = schema;

@Injectable()
export class InstagramCarouselRepository {
  async get(orgId: string, contentItemId: string): Promise<InstagramCarousel | null> {
    return db.transaction(
      async (tx) => {
        const [row] = await tx
          .select({ id: contentItems.id, revision: projects.revision, caption: projects.caption })
          .from(contentItems)
          .leftJoin(
            projects,
            and(eq(projects.orgId, orgId), eq(projects.contentItemId, contentItems.id)),
          )
          .where(and(eq(contentItems.orgId, orgId), eq(contentItems.id, contentItemId)));
        if (!row) throw notFound("content_not_found", "Content item not found");
        if (row.revision === null || row.caption === null) return null;
        const ordered = await tx
          .select({ id: slides.id, text: slides.text, mediaId: slides.mediaId })
          .from(slides)
          .where(and(eq(slides.orgId, orgId), eq(slides.contentItemId, contentItemId)))
          .orderBy(asc(slides.position));
        return { revision: row.revision, caption: row.caption, slides: ordered };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async save(
    orgId: string,
    contentItemId: string,
    data: InstagramCarouselSave,
  ): Promise<InstagramCarousel> {
    return db.transaction((tx) => this.saveInTransaction(orgId, tx, contentItemId, data));
  }

  async saveInTransaction(
    orgId: string,
    tx: ProjectTransaction,
    contentItemId: string,
    data: InstagramCarouselSave,
  ): Promise<InstagramCarousel> {
    const item = await lockProjectItem(tx, orgId, contentItemId);
    const projectScope = and(eq(projects.orgId, orgId), eq(projects.contentItemId, contentItemId));
    const [current] = await tx
      .select({ revision: projects.revision })
      .from(projects)
      .where(projectScope);
    if ((current?.revision ?? 0) !== data.expectedRevision) {
      throw conflict(
        "instagram_carousel_changed",
        "The carousel was changed in another session. Reload its saved version.",
      );
    }
    await lockCarouselImages(tx, orgId, item.brandId, data.slides);
    const revision = data.expectedRevision + 1;
    const header = { revision, caption: data.caption };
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
}
