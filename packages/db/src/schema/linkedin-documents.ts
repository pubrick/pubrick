import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  customType,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { adaptations, contentItems } from "./content-items.js";
import { mediaAssets } from "./media.js";

// A working copy for manual export or a separate native delivery. Editing it never changes the reviewed post.
export const linkedinDocuments = pgTable(
  "linkedin_documents",
  {
    orgId: text("org_id").notNull(),
    brandId: uuid("brand_id").notNull(),
    contentItemId: uuid("content_item_id").primaryKey(),
    revision: integer("revision").notNull(),
    documentTitle: text("document_title").notNull(),
    pageUrn: text("page_urn"),
    pageName: text("page_name"),
    reviewed: boolean("reviewed").default(false).notNull(),
    caption: text("caption").notNull(),
  },
  (t) => [
    foreignKey({
      name: "linkedin_documents_item_fk",
      columns: [t.orgId, t.brandId, t.contentItemId],
      foreignColumns: [contentItems.orgId, contentItems.brandId, contentItems.id],
    }).onDelete("cascade"),
    unique("linkedin_documents_item_brand_key").on(t.orgId, t.brandId, t.contentItemId),
    check("linkedin_documents_revision_check", sql`${t.revision} > 0`),
    check("linkedin_documents_title_check", sql`length(trim(${t.documentTitle})) between 1 and 58`),
    check(
      "linkedin_documents_page_check",
      sql`(${t.pageUrn} is null and ${t.pageName} is null) or
      (${t.pageUrn} is not null and ${t.pageUrn} ~ '^urn:li:organization:[1-9][0-9]{0,30}$' and ${t.pageName} is not null and length(trim(${t.pageName})) between 1 and 300)`,
    ),
    check("linkedin_documents_caption_check", sql`length(${t.caption}) <= 2200`),
  ],
);

export const linkedinDocumentSlides = pgTable(
  "linkedin_document_slides",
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
    unique("linkedin_document_slides_position_key").on(t.contentItemId, t.position),
    foreignKey({
      name: "linkedin_document_slides_document_fk",
      columns: [t.orgId, t.brandId, t.contentItemId],
      foreignColumns: [
        linkedinDocuments.orgId,
        linkedinDocuments.brandId,
        linkedinDocuments.contentItemId,
      ],
    }).onDelete("cascade"),
    foreignKey({
      // Migration 0143 defers this NO ACTION check until commit: a brand/org
      // deletion can cascade through media before it reaches content slides.
      name: "linkedin_document_slides_media_fk",
      columns: [t.orgId, t.brandId, t.mediaId],
      foreignColumns: [mediaAssets.orgId, mediaAssets.brandId, mediaAssets.id],
    }).onDelete("no action"),
    index("linkedin_document_slides_media_idx").on(t.mediaId),
    check("linkedin_document_slides_position_check", sql`${t.position} between 0 and 9`),
    check("linkedin_document_slides_text_check", sql`length(${t.text}) <= 140`),
  ],
);

// A transaction commits both the approved PDF and its single-destination outbox job.
// Keep it off the general content and queue projections. Removing the source must
// never turn a queued PDF into a text-only post.
const binary = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });
export const linkedinDocumentDeliveries = pgTable(
  "linkedin_document_deliveries",
  {
    orgId: text("org_id").notNull(),
    brandId: uuid("brand_id").notNull(),
    sourceItemId: uuid("source_item_id").notNull(),
    revision: integer("revision").notNull(),
    deliveryItemId: uuid("delivery_item_id").notNull(),
    adaptationId: uuid("adaptation_id").primaryKey(),
    pageUrn: text("page_urn").notNull(),
    pageName: text("page_name").notNull(),
    title: text("title").notNull(),
    caption: text("caption").notNull(),
    sha256: text("sha256").notNull(),
    pdf: binary("pdf").notNull(),
  },
  (t) => [
    unique("linkedin_document_deliveries_revision_key").on(t.orgId, t.sourceItemId, t.revision),
    unique("linkedin_document_deliveries_item_key").on(t.deliveryItemId),
    foreignKey({
      name: "linkedin_document_deliveries_item_fk",
      columns: [t.orgId, t.brandId, t.deliveryItemId],
      foreignColumns: [contentItems.orgId, contentItems.brandId, contentItems.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "linkedin_document_deliveries_adaptation_fk",
      columns: [t.adaptationId, t.deliveryItemId],
      foreignColumns: [adaptations.id, adaptations.contentItemId],
    }).onDelete("cascade"),
    check(
      "linkedin_document_deliveries_identity_check",
      sql`${t.sourceItemId}<>${t.deliveryItemId} and ${t.revision}>0 and ${t.pageUrn} ~ '^urn:li:organization:[1-9][0-9]{0,30}$' and length(trim(${t.pageName})) between 1 and 300`,
    ),
    check(
      "linkedin_document_deliveries_pdf_check",
      sql`length(trim(${t.title})) between 1 and 58 and length(trim(${t.caption})) between 1 and 2200 and ${t.sha256} ~ '^[0-9a-f]{64}$' and octet_length(${t.pdf}) between 1 and 25000000`,
    ),
  ],
);
