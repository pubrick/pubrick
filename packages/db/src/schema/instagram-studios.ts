import { INSTAGRAM_STUDIO_FORMATS } from "@pubrick/shared";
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
import { enumCheck } from "./enum-check.js";
import { mediaAssets } from "./media.js";

// A working copy for manual export. Editing it never changes the reviewed post.
export const instagramStudios = pgTable(
  "instagram_studios",
  {
    orgId: text("org_id").notNull(),
    brandId: uuid("brand_id").notNull(),
    format: text("format", { enum: INSTAGRAM_STUDIO_FORMATS }).notNull(),
    contentItemId: uuid("content_item_id").notNull(),
    revision: integer("revision").notNull(),
    caption: text("caption").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.contentItemId, t.format] }),
    enumCheck("instagram_studios_format_check", t.format, INSTAGRAM_STUDIO_FORMATS),
    foreignKey({
      name: "instagram_studios_item_fk",
      columns: [t.orgId, t.brandId, t.contentItemId],
      foreignColumns: [contentItems.orgId, contentItems.brandId, contentItems.id],
    }).onDelete("cascade"),
    unique("instagram_studios_item_brand_key").on(t.orgId, t.brandId, t.contentItemId, t.format),
    check("instagram_studios_revision_check", sql`${t.revision} > 0`),
    check("instagram_studios_caption_check", sql`length(${t.caption}) <= 2200`),
  ],
);

export const instagramStudioShots = pgTable(
  "instagram_studio_shots",
  {
    orgId: text("org_id").notNull(),
    brandId: uuid("brand_id").notNull(),
    format: text("format", { enum: INSTAGRAM_STUDIO_FORMATS }).notNull(),
    contentItemId: uuid("content_item_id").notNull(),
    id: uuid("id").notNull(),
    position: integer("position").notNull(),
    text: text("text").notNull(),
    direction: text("direction").notNull(),
    durationSeconds: integer("duration_seconds").notNull(),
    mediaId: uuid("media_id"),
  },
  (t) => [
    primaryKey({ columns: [t.contentItemId, t.format, t.id] }),
    unique("instagram_studio_shots_position_key").on(t.contentItemId, t.format, t.position),
    foreignKey({
      name: "instagram_studio_shots_studio_fk",
      columns: [t.orgId, t.brandId, t.contentItemId, t.format],
      foreignColumns: [
        instagramStudios.orgId,
        instagramStudios.brandId,
        instagramStudios.contentItemId,
        instagramStudios.format,
      ],
    }).onDelete("cascade"),
    foreignKey({
      // Migration 0138 defers this NO ACTION check until commit: a brand/org
      // deletion can cascade through media before it reaches storyboard shots.
      name: "instagram_studio_shots_media_fk",
      columns: [t.orgId, t.brandId, t.mediaId],
      foreignColumns: [mediaAssets.orgId, mediaAssets.brandId, mediaAssets.id],
    }).onDelete("no action"),
    index("instagram_studio_shots_media_idx").on(t.mediaId),
    check("instagram_studio_shots_position_check", sql`${t.position} between 0 and 9`),
    check("instagram_studio_shots_text_check", sql`length(${t.text}) <= 120`),
    check("instagram_studio_shots_direction_check", sql`length(${t.direction}) <= 500`),
    check("instagram_studio_shots_duration_check", sql`${t.durationSeconds} between 1 and 15`),
    enumCheck("instagram_studio_shots_format_check", t.format, INSTAGRAM_STUDIO_FORMATS),
  ],
);
