import { schema } from "@pubrick/db";
import type { InstagramCarouselSlide } from "@pubrick/shared";
import { and, asc, eq, inArray } from "drizzle-orm";
import { notFound } from "../api-error";
import type { db } from "../db";

const { mediaAssets } = schema;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function lockCarouselImages(
  tx: Tx,
  orgId: string,
  brandId: string,
  slides: Pick<InstagramCarouselSlide, "mediaId">[],
) {
  const mediaIds = [...new Set(slides.flatMap((slide) => (slide.mediaId ? [slide.mediaId] : [])))];
  if (mediaIds.length) {
    const assets = await tx
      .select({ id: mediaAssets.id })
      .from(mediaAssets)
      .where(
        and(
          eq(mediaAssets.orgId, orgId),
          eq(mediaAssets.brandId, brandId),
          eq(mediaAssets.kind, "image"),
          inArray(mediaAssets.id, mediaIds),
        ),
      )
      .orderBy(asc(mediaAssets.id))
      .for("key share");
    if (assets.length !== mediaIds.length)
      throw notFound("media_not_found", "Image not found in this brand");
  }
}
