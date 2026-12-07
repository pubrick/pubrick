import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { contentItems } from "./content-items.js";
import { mediaAssets } from "./media.js";

// A working copy for manual export. Editing it never changes the reviewed post.
export const instagramCarousels = pgTable(
  "instagram_carousels",
  {
    orgId: text("org_id").notNull(),
    brandId: uuid("brand_id").notNull(),
    contentItemId: uuid("content_item_id").primaryKey(),
    revision: integer("revision").notNull(),
    caption: text("caption").notNull(),
  },
  (t) => [
    foreignKey({
      name: "instagram_carousels_item_fk",
      columns: [t.orgId, t.brandId, t.contentItemId],
      foreignColumns: [contentItems.orgId, contentItems.brandId, contentItems.id],
    }).onDelete("cascade"),
    unique("instagram_carousels_item_brand_key").on(t.orgId, t.brandId, t.contentItemId),
    check("instagram_carousels_revision_check", sql`${t.revision} > 0`),
    check("instagram_carousels_caption_check", sql`length(${t.caption}) <= 2200`),
  ],
);

export const instagramCarouselSlides = pgTable(
  "instagram_carousel_slides",
  {
    orgId: text("org_id").notNull(),
    brandId: uuid("brand_id").notNull(),
    contentItemId: uuid("content_item_id").notNull(),
    id: uuid("id").notNull(),
    position: integer("position").notNull(),
    text: text("text").notNull(),
    mediaId: uuid("media_id"),
  },
  (t) => [
    primaryKey({ columns: [t.contentItemId, t.id] }),
    unique("instagram_carousel_slides_position_key").on(t.contentItemId, t.position),
    foreignKey({
      name: "instagram_carousel_slides_carousel_fk",
      columns: [t.orgId, t.brandId, t.contentItemId],
      foreignColumns: [
        instagramCarousels.orgId,
        instagramCarousels.brandId,
        instagramCarousels.contentItemId,
      ],
    }).onDelete("cascade"),
    foreignKey({
      // Migration 0137 defers this NO ACTION check until commit: a brand/org
      // deletion can cascade through media before it reaches content slides.
      name: "instagram_carousel_slides_media_fk",
      columns: [t.orgId, t.brandId, t.mediaId],
      foreignColumns: [mediaAssets.orgId, mediaAssets.brandId, mediaAssets.id],
    }).onDelete("no action"),
    index("instagram_carousel_slides_media_idx").on(t.mediaId),
    check("instagram_carousel_slides_position_check", sql`${t.position} between 0 and 9`),
    check("instagram_carousel_slides_text_check", sql`length(${t.text}) <= 140`),
  ],
);
