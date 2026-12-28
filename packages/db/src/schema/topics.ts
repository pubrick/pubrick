import type { AiTextSnapshot } from "@pubrick/shared";
import {
  TOPIC_CONTENT_TYPES,
  TOPIC_INSPIRATION_KINDS,
  TOPIC_ORIGINS,
  TOPIC_STATUSES,
  TOPIC_SUGGESTION_REQUEST_STATUSES,
  TOPIC_SUGGESTION_SCAN_DECISIONS,
} from "@pubrick/shared";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organization } from "./auth.js";
import { brands } from "./content.js";
import { enumCheck } from "./enum-check.js";
import { inboxMessages } from "./inbox.js";
import { newsItems } from "./sources.js";

export const topics = pgTable(
  "topics",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    newsItemId: uuid("news_item_id").references(() => newsItems.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    contentType: text("content_type", { enum: TOPIC_CONTENT_TYPES })
      .notNull()
      .default("social_post"),
    seoKeywords: jsonb("seo_keywords").$type<string[]>().notNull().default([]),
    sourceUrl: text("source_url"),
    status: text("status", { enum: TOPIC_STATUSES }).notNull().default("idea"),
    blockedAt: timestamp("blocked_at", { withTimezone: true }),
    blockReason: text("block_reason"),
    plannedDate: date("planned_date"),
    priority: integer("priority").notNull().default(5),
    origin: text("origin", { enum: TOPIC_ORIGINS }).notNull().default("manual"),
    suggestionKey: text("suggestion_key"),
    /** Immutable context snapshot for AI suggestions, independent of source retention. */
    inspirationKind: text("inspiration_kind", { enum: TOPIC_INSPIRATION_KINDS })
      .notNull()
      .default("none"),
    inspirationRefId: uuid("inspiration_ref_id"),
    inspirationLabel: text("inspiration_label"),
    inspirationDate: date("inspiration_date"),
    revision: integer("revision").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("topics_scope_id_idx").on(t.orgId, t.brandId, t.id),
    index("topics_org_brand_created_idx").on(t.orgId, t.brandId, t.createdAt),
    uniqueIndex("topics_org_brand_news_item_idx").on(t.orgId, t.brandId, t.newsItemId),
    uniqueIndex("topics_org_brand_suggestion_key_idx").on(t.orgId, t.brandId, t.suggestionKey),
    enumCheck("topics_status_check", t.status, TOPIC_STATUSES),
    check(
      "topics_block_state_check",
      sql`(${t.blockedAt} is null and ${t.blockReason} is null) or (${t.blockedAt} is not null and ${t.status} = 'archived' and ${t.blockReason} is not null and length(${t.blockReason}) between 1 and 500)`,
    ),
    enumCheck("topics_content_type_check", t.contentType, TOPIC_CONTENT_TYPES),
    check(
      "topics_seo_keywords_check",
      sql`jsonb_typeof(${t.seoKeywords}) = 'array' and jsonb_array_length(${t.seoKeywords}) <= 8 and (${t.contentType} = 'expert_article' or ${t.seoKeywords} = '[]'::jsonb)`,
    ),
    enumCheck("topics_origin_check", t.origin, TOPIC_ORIGINS),
    enumCheck("topics_inspiration_kind_check", t.inspirationKind, TOPIC_INSPIRATION_KINDS),
    check(
      "topics_inspiration_snapshot_check",
      sql`(${t.inspirationKind} = 'none' and ${t.inspirationRefId} is null and ${t.inspirationLabel} is null and ${t.inspirationDate} is null)
        or (${t.inspirationKind} = 'news' and ${t.inspirationRefId} is not null and ${t.inspirationLabel} is not null and ${t.inspirationDate} is null)
        or (${t.inspirationKind} in ('editorial_placeholder', 'memorable_date') and ${t.inspirationRefId} is not null and ${t.inspirationLabel} is not null and ${t.inspirationDate} is not null)`,
    ),
    check("topics_priority_check", sql`${t.priority} BETWEEN 1 AND 10`),
  ],
);

/** Deleting either side removes only the link. No message text or author metadata is copied here. */
export const inboxTopicLinks = pgTable(
  "inbox_topic_links",
  {
    orgId: text("org_id").notNull(),
    brandId: uuid("brand_id").notNull(),
    conversationId: uuid("conversation_id").notNull(),
    messageId: uuid("message_id").primaryKey(),
    topicId: uuid("topic_id").notNull().unique(),
  },
  (t) => [
    foreignKey({
      name: "inbox_topic_links_message_fk",
      columns: [t.orgId, t.brandId, t.conversationId, t.messageId],
      foreignColumns: [
        inboxMessages.orgId,
        inboxMessages.brandId,
        inboxMessages.conversationId,
        inboxMessages.id,
      ],
    }).onDelete("cascade"),
    foreignKey({
      name: "inbox_topic_links_topic_fk",
      columns: [t.orgId, t.brandId, t.topicId],
      foreignColumns: [topics.orgId, topics.brandId, topics.id],
    }).onDelete("cascade"),
  ],
);

export const topicSuggestionRequests = pgTable(
  "topic_suggestion_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    textSelection: jsonb("text_selection").$type<AiTextSnapshot>(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    status: text("status", { enum: TOPIC_SUGGESTION_REQUEST_STATUSES }).notNull().default("queued"),
    origin: text("origin", { enum: ["manual", "automatic"] })
      .notNull()
      .default("manual"),
    localDate: text("local_date"),
    /** Enqueue-time opt-in snapshot; never consult mutable settings in the handler. */
    semanticFilterBlockedTopics: boolean("semantic_filter_blocked_topics").notNull().default(false),
    errorCode: text("error_code", {
      enum: ["configuration_changed", "no_api_key", "unreadable_key", "model_failed"],
    }),
    suggestionCount: integer("suggestion_count").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("topic_suggestion_requests_org_brand_created_idx").on(t.orgId, t.brandId, t.createdAt),
    uniqueIndex("topic_suggestion_requests_org_brand_id_idx").on(t.orgId, t.brandId, t.id),
    uniqueIndex("topic_suggestion_requests_org_brand_local_date_idx")
      .on(t.orgId, t.brandId, t.localDate)
      .where(sql`${t.origin} = 'automatic' and ${t.localDate} is not null`),
    enumCheck(
      "topic_suggestion_requests_status_check",
      t.status,
      TOPIC_SUGGESTION_REQUEST_STATUSES,
    ),
    enumCheck("topic_suggestion_requests_origin_check", t.origin, ["manual", "automatic"]),
    enumCheck("topic_suggestion_requests_error_code_check", t.errorCode, [
      "no_api_key",
      "configuration_changed",
      "unreadable_key",
      "model_failed",
    ]),
  ],
);

/** One meaningful automatic admission outcome per brand-local day. */
export const topicSuggestionScanDecisions = pgTable(
  "topic_suggestion_scan_decisions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id").notNull(),
    localDate: date("local_date").notNull(),
    decision: text("decision", { enum: TOPIC_SUGGESTION_SCAN_DECISIONS }).notNull(),
    requestId: uuid("request_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("topic_suggestion_scan_decisions_org_brand_day_idx").on(
      t.orgId,
      t.brandId,
      t.localDate,
    ),
    index("topic_suggestion_scan_decisions_org_brand_created_idx").on(
      t.orgId,
      t.brandId,
      t.createdAt,
    ),
    foreignKey({
      name: "topic_suggestion_scan_decisions_brand_org_fk",
      columns: [t.orgId, t.brandId],
      foreignColumns: [brands.orgId, brands.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "topic_suggestion_scan_decisions_request_org_brand_fk",
      columns: [t.orgId, t.brandId, t.requestId],
      foreignColumns: [
        topicSuggestionRequests.orgId,
        topicSuggestionRequests.brandId,
        topicSuggestionRequests.id,
      ],
    }).onDelete("cascade"),
    enumCheck(
      "topic_suggestion_scan_decisions_decision_check",
      t.decision,
      TOPIC_SUGGESTION_SCAN_DECISIONS,
    ),
    check(
      "topic_suggestion_scan_decisions_request_check",
      sql`(${t.decision} = 'queued' and ${t.requestId} is not null) or (${t.decision} <> 'queued' and ${t.requestId} is null)`,
    ),
  ],
);
