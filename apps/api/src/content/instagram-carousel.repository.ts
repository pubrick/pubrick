import { Injectable } from "@nestjs/common";
import { schema } from "@pubrick/db";
import type { InstagramCarousel, InstagramCarouselSave } from "@pubrick/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { conflict, notFound } from "../api-error";
import { db } from "../db";

const {
  contentItems,
  instagramCarousels: projects,
  instagramCarouselSlides: slides,
  mediaAssets,
} = schema;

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
    return db.transaction(async (tx) => {
      // Parent deletes can reach the media branch of their cascade before
      // content. Admit the write before locking children in either branch.
      const [organization] = await tx
        .select({ id: schema.organization.id })
        .from(schema.organization)
        .where(eq(schema.organization.id, orgId))
        .for("key share");
      if (!organization) throw notFound("content_not_found", "Content item not found");
      const [brand] = await tx
        .select({ id: schema.brands.id })
        .from(schema.brands)
        .innerJoin(
          contentItems,
          and(eq(contentItems.orgId, orgId), eq(contentItems.brandId, schema.brands.id)),
        )
        .where(and(eq(schema.brands.orgId, orgId), eq(contentItems.id, contentItemId)))
        .for("key share", { of: schema.brands });
      if (!brand) throw notFound("content_not_found", "Content item not found");
      // A stable lock exists even before the first carousel save. Two creators
      // racing with expectedRevision zero cannot both create revision one.
      const [item] = await tx
        .select({ brandId: contentItems.brandId, status: contentItems.status })
        .from(contentItems)
        .where(and(eq(contentItems.orgId, orgId), eq(contentItems.id, contentItemId)))
        .for("no key update");
      if (!item) throw notFound("content_not_found", "Content item not found");
      if (item.status === "archived")
        throw conflict("content_archived", "Restore this archived content before changing it");
      const projectScope = and(
        eq(projects.orgId, orgId),
        eq(projects.contentItemId, contentItemId),
      );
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
      const mediaIds = [
        ...new Set(data.slides.flatMap((slide) => (slide.mediaId ? [slide.mediaId] : []))),
      ];
      if (mediaIds.length) {
        const assets = await tx
          .select({ id: mediaAssets.id })
          .from(mediaAssets)
          .where(
            and(
              eq(mediaAssets.orgId, orgId),
              eq(mediaAssets.brandId, item.brandId),
              eq(mediaAssets.kind, "image"),
              inArray(mediaAssets.id, mediaIds),
            ),
          )
          .orderBy(asc(mediaAssets.id))
          .for("key share");
        if (assets.length !== mediaIds.length)
          throw notFound("media_not_found", "Image not found in this brand");
      }
      const revision = data.expectedRevision + 1;
      const header = { revision, caption: data.caption };
      if (current) {
        await tx.update(projects).set(header).where(projectScope);
        await tx
          .delete(slides)
          .where(and(eq(slides.orgId, orgId), eq(slides.contentItemId, contentItemId)));
      } else {
        await tx
          .insert(projects)
          .values({ orgId, brandId: item.brandId, contentItemId, ...header });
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
    });
  }
}
