import {
  ADAPTATION_STATUSES,
  CONTENT_ORIGINS,
  CONTENT_STATUSES,
  type InstagramPublication,
  PUBLICATION_STATUSES,
  PUBLISH_FAILURE_REASONS,
  TELEGRAM_FOLLOWUP_OUTCOMES,
  TELEGRAM_PARTIAL_PRIMARY_KINDS,
} from "@pubrick/shared";
import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { organization, user } from "./auth.js";
import { brands, channels } from "./content.js";
import { enumCheck } from "./enum-check.js";
import { mediaAssets } from "./media.js";

/**
 * Name of the "at most one PUBLISHED RECORD per adaptation" unique index
 * defined below. Exported so callers that need to recognize a write
 * conflicting with it — the worker's duplicate-publication guard matches
 * this exact name against a 23505 unique_violation's `constraint` field —
 * import the name instead of restating the string as a second, driftable
 * definition of the same constant. See the index's own doc comment for why
 * it exists.
 */
export const PUBLISHED_PUBLICATION_INDEX_NAME = "publications_one_published_per_adaptation";

export const contentItems = pgTable(
  "content_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    title: text("title"),
    coverMediaId: uuid("cover_media_id").references(() => mediaAssets.id, { onDelete: "restrict" }),
    videoMediaId: uuid("video_media_id").references(() => mediaAssets.id, { onDelete: "restrict" }),
    body: text("body").notNull(),
    richBody: jsonb("rich_body"),
    bodyRevision: integer("body_revision").notNull().default(0),
    /** Editor's optional self-rating, not a verified quality or approval verdict. */
    qualityScore: doublePrecision("quality_score"),
    /** Compare-and-swap token for whole-set inline image edits. */
    imagesRevision: integer("images_revision").default(0),
    status: text("status", { enum: CONTENT_STATUSES }).notNull().default("draft"),
    /** Original status while archived; cleared when the item is restored. */
    archivedFromStatus: text("archived_from_status", { enum: CONTENT_STATUSES }),
    /**
     * Durable deletion gate. Rows from before migration 0060 are false because
     * a channel delete may already have erased the only item-to-receipt link.
     * New rows start true. Deleting a delivery adaptation turns this false
     * permanently, even if the channel is removed. While an adaptation still
     * exists, the API checks its attempt count, status, and receipts directly.
     * A database trigger refuses false -> true, including for historical rows.
     */
    isSafeToDelete: boolean("is_safe_to_delete").notNull().default(true),
    /** Defaults to `human`, which is what every row written before AI existed is. */
    origin: text("origin", { enum: CONTENT_ORIGINS }).notNull().default("human"),
    /** Permanent opening requirement for externally supplied text, independent of mutable origin. */
    requiresImportedReview: boolean("requires_imported_review").notNull().default(false),
    /** Website used by the generation-time link policy; null means none ran. */
    linkPolicyWebsite: text("link_policy_website"),
    /**
     * Stamped by an explicit `POST /content/:id/opened` the item page fires once
     * after render — never as a side effect of the GET, which the future public
     * API and MCP server would also trip. Null here is half of the refusal to
     * publish text no human has read.
     */
    firstOpenedAt: timestamp("first_opened_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => new Date())
      .defaultNow()
      .notNull(),
  },
  (t) => [
    check(
      "content_items_external_review_check",
      sql`${t.origin} <> 'external' OR ${t.requiresImportedReview}`,
    ),
    check("content_items_body_revision_check", sql`${t.bodyRevision} >= 0`),
    check(
      "content_items_quality_score_check",
      sql`${t.qualityScore} >= 0 AND ${t.qualityScore} <= 1`,
    ),
    index("content_items_org_id_idx").on(t.orgId),
    index("content_items_brand_id_idx").on(t.brandId),
    uniqueIndex("content_items_org_brand_id_idx").on(t.orgId, t.brandId, t.id),
    /**
     * THE ORDER THE QUEUE IS READ IN — newest first, ties broken by `id`.
     *
     * `ContentRepository.list` had no `ORDER BY` at all until design 0009: the
     * queue's card order was whatever the planner returned, which is stable
     * enough on a small table to look deliberate and is not a promise. Now it
     * sorts `created_at DESC, id DESC`, and this index is that sort — the
     * leading `org_id` because every read of this table is one tenant's, and
     * the trailing `id` because `created_at` is not a total order: the generate
     * worker writes an item and its adaptations in ONE transaction, where
     * `now()` is identical across every row it touches.
     *
     * `content_items_org_id_idx` is the prefix of this one and is therefore
     * redundant as a filter index — left standing all the same, because
     * dropping it is a decision about every other reader of this table and not
     * part of making the queue's order deterministic.
     *
     * It is also what the keyset page of 0009's second commit will seek with;
     * an index built for a sort the product does not have yet would be
     * speculative, and this one is paid for by the sort that lands with it.
     *
     * `.nullsFirst()` ON BOTH DESCENDING COLUMNS, WHICH IS NOT DECORATION.
     * Both columns are `NOT NULL`, so the placement cannot change a single row
     * — it decides whether the index is USABLE for the sort at all. A btree
     * serves an `ORDER BY` only when direction AND nulls placement match, SQL's
     * `DESC` means `DESC NULLS FIRST`, and drizzle's bare `.desc()` here emits
     * `DESC NULLS LAST`. Declared that way, this index could not serve
     * `.orderBy(desc(createdAt), desc(id))` — measured: a `Sort` over a bitmap
     * scan of `content_items_org_id_idx` even with `enable_sort` off. Written
     * as it is, the ordinary drizzle `desc()` a query is written with matches,
     * and the planner seeks (pinned in `content-list-cost.e2e.spec.ts`). Fixing
     * it from the other end — spelling `desc nulls last` in every query that
     * reads this index — would make the ergonomic spelling the wrong one.
     */
    index("content_items_org_id_created_at_id_idx").on(
      t.orgId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    /**
     * Both value sets pinned in the database as well as in the types — see
     * `enumCheck`. `status` is the sharper of the two: `PINNED_ITEM_MESSAGE` in
     * apps/api is a `Record` over the statuses in which text is pinned, written
     * that way so a new status without a decision is a compile error, and a row
     * outside this set makes that lookup return `undefined` at runtime.
     */
    enumCheck("content_items_status_check", t.status, CONTENT_STATUSES),
    enumCheck("content_items_archived_from_status_check", t.archivedFromStatus, CONTENT_STATUSES),
    check(
      "content_items_archive_pair_check",
      sql`(${t.status} = 'archived') = (${t.archivedFromStatus} IS NOT NULL)
        AND (${t.archivedFromStatus} IS NULL OR ${t.archivedFromStatus} <> 'archived')`,
    ),
    enumCheck("content_items_origin_check", t.origin, CONTENT_ORIGINS),
    check(
      "content_items_one_media_check",
      sql`${t.coverMediaId} IS NULL OR ${t.videoMediaId} IS NULL`,
    ),
  ],
);

export const adaptations = pgTable(
  "adaptations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contentItemId: uuid("content_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => channels.id, { onDelete: "cascade" }),
    /** Per-channel override; falls back to the content item body when null. */
    body: text("body"),
    instagramPublication: jsonb("instagram_publication").$type<InstagramPublication>(),
    /** Normalized channel tags; the canonical body includes their final suffix. */
    hashtags: text("hashtags").array().notNull().default([]),
    /** Editorial suggestion only; never appended to the sent body. */
    cta: text("cta"),
    status: text("status", { enum: ADAPTATION_STATUSES }).notNull().default("pending"),
    /**
     * The adaptation body is what actually reaches the platform, so provenance
     * tracks it separately from the master item: an item a human wrote can still
     * carry AI-adapted channel bodies.
     */
    origin: text("origin", { enum: CONTENT_ORIGINS }).notNull().default("human"),
    /**
     * WHEN THIS CHANNEL'S POST GOES OUT — an INSTANT, and stored as one.
     *
     * `timestamptz`, like every other timestamp in this table, and the reason
     * is sharpest here. The value is an instant from the moment it is picked:
     * the browser turns the reader's local choice into one, the api parses it
     * into a `Date`, and pg-boss holds the same instant on its own
     * `timestamptz` `start_after`. Only the column was zoneless, and a zoneless
     * column does not hold an instant — it holds a wall clock plus an
     * assumption about whose.
     *
     * The assumption was drizzle's: it writes a `Date` as `toISOString()` and
     * reads a bare value back as if it were UTC, so the round trip agreed with
     * itself and with the queue. Nothing else did. `created_at` on this same
     * row is written by `now()`, which is the SESSION's wall clock, so on a
     * self-hosted Postgres running in a local zone the two columns of one row
     * sat hours apart — and any SQL that asked the obvious question
     * (`scheduled_at > now()`: is this post still in the future?) got the wrong
     * answer, silently, while every screen showed the time the user asked for.
     * The project's own compose file pins the database to UTC, which is what
     * made this survivable for a private deployment and stops being an argument
     * the moment somebody else runs the product on their own machine.
     *
     * `timestamptz` removes the assumption rather than documenting it: Postgres
     * stores the instant, and every writer — a `Date` from the api, `now()`
     * from either process — and every reader agrees on it in any session zone.
     * See `packages/db/src/timestamp-zone.test.ts`, which asserts exactly that
     * from a session that is deliberately not in UTC.
     */
    scheduledAt: timestamp("scheduled_at", { withTimezone: true }),
    attemptCount: integer("attempt_count").notNull().default(0),
    lastError: text("last_error"),
    /**
     * WHY the delivery ended, as a code — the class of failure, beside the
     * `last_error` sentence about it.
     *
     * Nullable, and `null` is not an "other" bucket: every terminal write of
     * `status` names one of `PUBLISH_FAILURE_REASONS`, and every write that
     * moves the row off a verdict clears this in the same statement that clears
     * `lastError` (a ratchet over `.set({ status:` asserts exactly that —
     * `adaptation-failure-reason.test.ts`). What `null` means is "this row's
     * verdict predates the column", i.e. rows that failed before migration
     * 0019, which the screens still render from `last_error` as they always
     * did.
     *
     * A COLUMN RATHER THAN A SENTENCE, because a reader that has to ask which
     * KIND of failure this was cannot ask `last_error`: it is free text, printed
     * verbatim, and written by the platform on the one class where it must
     * remain free (`platform_rejected`). Keying behaviour off a worker
     * sentence's prefix is a defect this product has already shipped once —
     * `apps/web/src/lib/adaptations.ts` carries the note.
     */
    failureReason: text("failure_reason", { enum: PUBLISH_FAILURE_REASONS }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .$onUpdate(() => new Date())
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("adaptations_org_id_idx").on(t.orgId),
    index("adaptations_content_item_id_idx").on(t.contentItemId),
    index("adaptations_channel_id_idx").on(t.channelId),
    /**
     * ONE UNDELIVERED ADAPTATION PER (ITEM, CHANNEL). The invariant every
     * writer already believed, and the only one here with a demonstrated
     * exploit.
     *
     * An adaptation IS the delivery: `approve` locks every adaptation of the
     * item in `pending | failed | scheduled` and enqueues one publish job for
     * each (`enqueuePublish`, keyed on the adaptation's own id), and the
     * worker sends `adaptations.body ?? contentItems.body` to
     * `adaptations.channel_id`. So a second row naming the same channel is not
     * a duplicate record — it is a second post. The publications indexes
     * cannot see it: `publications_one_in_flight_per_adaptation` and its
     * `published` sibling are both scoped to ONE adaptation, and two
     * adaptations are two claims, two sends and two live posts in a channel
     * whose reviewer approved one.
     *
     * Nothing in the product deliberately writes such a row, and that was the
     * whole problem: the only thing standing in the way was accidental.
     * `contentCreateSchema` had no duplicate refine (the run schema does), and
     * `create()` caught a repeated id only as a side effect of comparing the
     * resolved channel COUNT against the requested one — which reported it as
     * "one or more channels do not belong to this brand", a sentence about
     * tenancy for a request whose channels were all perfectly valid. Both are
     * fixed, and neither is the guarantee: any other writer (the generate
     * worker's fan-out, a future re-adaptation, the public API, a script) is
     * one bug away from the same row. This index is the guarantee.
     *
     * PARTIAL, AND SCOPED TO EXACTLY THE ROWS THAT NEED IT. `published` is
     * excluded because a published adaptation is history, not a delivery: it
     * is the one status `approve` never re-enqueues, `reject` never cancels
     * and the worker never picks up. Everything else IS deliverable — `failed`
     * included, and that is the point of writing the predicate this way round:
     * `approve` re-targets `failed`, so two failed rows for one channel would
     * still be two posts on the next Publish.
     *
     * Written `<> 'published'` rather than as a list of the deliverable
     * statuses, so it fails safe: a status added later is INSIDE the
     * constraint by default. A list would silently exempt it, which is the
     * failure mode that opened this hole in the first place.
     *
     * WHAT THIS DOES TO RE-ADAPTATION (increment 2c). Re-adapting a channel
     * that has not published yet is a rewrite of the text that channel will
     * ship — an UPDATE of the row's `body`, which is what `updateAdaptation`
     * already does and what this index is indifferent to. Re-adapting a
     * channel that HAS published is a new delivery, and it may insert a new
     * row alongside the `published` one: the old row is outside the predicate,
     * so the new one is the only live entry for that pair and the index admits
     * it. Neither case has to drop this index. What 2c must not do is leave
     * two deliverable rows for one channel at the same time — which is not a
     * restriction it could want, because that is the exploit.
     */
    uniqueIndex("adaptations_one_live_per_item_channel")
      .on(t.contentItemId, t.channelId)
      .where(sql`${t.status} <> 'published'`),
    /**
     * Both value sets pinned in the database as well as in the types — see
     * `enumCheck`. `status` carries the same `Record`-over-statuses argument as
     * the item's, via `PINNED_ADAPTATION_MESSAGE`, and one more that is
     * specific to this column: the index above is written as a predicate OVER
     * this value set, and a status outside the set would sit inside the
     * predicate meaning nothing anybody wrote down.
     */
    check(
      "adaptations_instagram_publication_check",
      sql`${t.instagramPublication} is null or public.pubrick_valid_instagram_publication(${t.instagramPublication})`,
    ),
    enumCheck("adaptations_status_check", t.status, ADAPTATION_STATUSES),
    enumCheck("adaptations_origin_check", t.origin, CONTENT_ORIGINS),
    /**
     * Nullable, which the CHECK admits for free (`NULL in (…)` is NULL, and a
     * CHECK admits NULL) — so the constraint lands on a live table with no
     * back-fill and no preflight, while still refusing a misspelling that every
     * `Record<PublishFailureReason, …>` reader would silently stop seeing.
     */
    enumCheck("adaptations_failure_reason_check", t.failureReason, PUBLISH_FAILURE_REASONS),
    /**
     * The parent key of `content_versions`' composite foreign key — see
     * `contentVersions` in generation.ts, which is where the invariant it
     * enforces is argued.
     *
     * Redundant as a UNIQUENESS claim: `id` alone is the primary key, so a pair
     * containing it cannot repeat. It exists because a composite FK must
     * reference a declared unique key on the parent, and this is the smallest
     * one that includes the column being tied down. The cost is one extra btree
     * on a low-volume table; the alternative is the invariant staying in a
     * comment.
     */
    unique("adaptations_id_content_item_id_key").on(t.id, t.contentItemId),
    /**
     * NOT CONSTRAINED, AND DELIBERATELY: that `channel_id`'s channel belongs to
     * the same brand as `content_item_id`'s item. The code does assume it —
     * `create()` resolves the requested channels with `WHERE org_id = ? AND
     * brand_id = ?` and the generate worker's fan-out does the same — and the
     * database does not enforce it. Weighed, and left to the application, for
     * three reasons that compound:
     *
     * 1. It is not expressible as a constraint between these two tables. The
     *    brand is a fact about the ITEM and about the CHANNEL, and neither is
     *    reachable from a row of this one. Making it expressible means
     *    denormalising `brand_id` ONTO adaptations, plus unique keys on
     *    `content_items (brand_id, id)` and `channels (brand_id, id)`, plus two
     *    composite foreign keys — a copy of a fact, kept in step by hand, in
     *    exchange for pinning the original.
     * 2. The new column would have to be NOT NULL to enforce anything at all
     *    (MATCH SIMPLE skips a pair containing a NULL), so every writer in
     *    apps/api and apps/worker would have to start filling it — a change to
     *    two other packages to enforce something neither of them gets wrong.
     * 3. apps/api's tenancy suite PLANTS the violating row on purpose
     *    (`otherOrgAdaptation` in content.e2e.spec.ts, filed from underneath the
     *    API because no endpoint will write it) to prove that the repository's
     *    own `org_id` predicate refuses to serve it. A constraint here would
     *    delete the premise of the tests that watch the real defence.
     *
     * What would change the answer: a second, independent writer of this table
     * — a public API, an importer, an MCP server — that does not go through
     * `create()`. Then the invariant would have more than one place to be got
     * wrong, and the denormalised column would start paying for itself.
     */
  ],
);

/**
 * Terminal outcome log: one row per delivery attempt that ended for good.
 *
 * **THIS TABLE OUTLIVES WHAT IT POINTS AT.** It is the durable record that a
 * platform accepted a message — the external id and the link the product's
 * "published, here it is" claim rests on — and that fact does not stop being
 * true when the channel is removed afterwards. `usage_ledger` already reasons
 * this way about money (`run_id`, `content_item_id`, `adaptation_id` and
 * `channel_id` are all `SET NULL` there: the money was spent whatever happened
 * next); a post that went out is the same kind of fact.
 *
 * Both of its own foreign keys are therefore nullable and `SET NULL`. Both are
 * load-bearing and neither is enough alone: `adaptations.channel_id` is
 * `CASCADE`, so a channel delete used to take the adaptations with it and the
 * publications with THEM — nulling `channel_id` alone would have left the row
 * to die one hop further along. Deleting a channel now leaves the receipt
 * standing with both pointers null.
 *
 * `org_id` stays `NOT NULL`/`CASCADE`, deliberately: deleting an organization
 * is tenant erasure, not bookkeeping, and a receipt no tenant owns is a row no
 * query in this codebase is allowed to reach.
 */
export const publications = pgTable(
  "publications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /**
     * Null once the adaptation is gone — which a channel delete causes
     * (`adaptations.channel_id` cascades) and a brand delete causes twice over.
     * Every live reader matches on a concrete id (`eq(adaptationId, x)`), so an
     * orphan is invisible to all of them, and both partial unique indexes below
     * are btree indexes where NULLs are distinct: any number of orphans may sit
     * beside the one live `published` row of a still-existing adaptation.
     */
    adaptationId: uuid("adaptation_id").references(() => adaptations.id, {
      onDelete: "set null",
    }),
    channelId: uuid("channel_id").references(() => channels.id, { onDelete: "set null" }),
    /**
     * Brand snapshot for read-only archived history after a channel is deleted.
     * Null while the channel is live: its brand is authoritative. The channel
     * tombstone trigger stamps this at deletion. Pre-existing orphaned receipts
     * cannot be attributed safely and stay null. Deliberately no FK: brand
     * deletion must not erase or reassign a historical receipt, and archive
     * reads still require a live brand in the requesting organization.
     */
    brandId: uuid("brand_id"),
    /**
     * WHICH CHANNEL THIS WENT TO, ONCE `channel_id` CAN NO LONGER SAY.
     *
     * A surviving row whose every pointer is null is a receipt with no
     * addressee: it still carries the link and the timestamp, but it can no
     * longer answer the question the reader actually asks, which is "where did
     * this post go?". So the channel's identity is copied onto the row at the
     * moment the channel is deleted, by the `publications_stamp_deleted_channel`
     * BEFORE DELETE trigger on `channels` (migration 0011).
     *
     * A TRIGGER RATHER THAN REPOSITORY CODE, for one reason: the API's own
     * `DELETE /channels/:id` is not the only way a channel row disappears. A
     * brand delete cascades into `channels` without any of this app's code
     * seeing it, and so does a hand-run `DELETE`. Stamping from the repository
     * would cover the one path and silently miss the rest — and the ones it
     * misses are exactly the bulk deletions where the most receipts are
     * orphaned at once.
     *
     * Null on every live row, and that is the rule rather than an omission:
     * while the channel exists it is the authority on its own name, and a copy
     * kept beside it would be a second answer free to drift. These two columns
     * are a TOMBSTONE — write-once, at the death of the thing they describe —
     * so a reader resolves the channel through `channel_id` when it is set and
     * falls back to these when it is not.
     *
     * `channel_platform` is plain `text`, with no `{ enum: ... }` and no check
     * constraint, unlike every other platform column in this schema. That is
     * deliberate: it records what a channel WAS, and pinning history to the
     * platform list of the day the row is read would make retiring a platform
     * fail on the tombstones of channels that used it.
     *
     * What is still lost, and is not pretended otherwise: an orphaned row's
     * link back to the CONTENT ITEM. The only path to it was the adaptation,
     * which a channel delete cascades away. The receipt says what went out and
     * where; it no longer says which draft it came from.
     */
    channelName: text("channel_name"),
    channelPlatform: text("channel_platform"),
    status: text("status", { enum: PUBLICATION_STATUSES }).notNull(),
    /** Platform message id; null when the platform returned no usable id. */
    externalId: text("external_id"),
    externalUrl: text("external_url"),
    error: text("error"),
    /** First accepted Telegram request. Null on old photo checkpoints. */
    partialPrimaryKind: text("partial_primary_kind", {
      enum: TELEGRAM_PARTIAL_PRIMARY_KINDS,
    }),
    /** Compatibility storage for the first accepted message ID/URL and remaining suffix. */
    partialPhotoId: text("partial_photo_id"),
    partialPhotoUrl: text("partial_photo_url"),
    partialFollowupText: text("partial_followup_text"),
    partialFollowupOutcome: text("partial_followup_outcome", {
      enum: TELEGRAM_FOLLOWUP_OUTCOMES,
    }),
    /**
     * WHO SAID SO, when no platform did.
     *
     * Null on every receipt the worker writes, and that is the ordinary case:
     * a platform accepted the post, or refused it, and the row records what it
     * answered. It is set only by the delivery resolver
     * (`POST /api/content/:id/adaptations/:adaptationId/delivery`), where an
     * attempt whose answer never came back is settled by a person who opened
     * the channel and looked.
     *
     * Without it the receipt would be indistinguishable from a platform's own,
     * and the item screen would render a human's word about a post as
     * "published — link unavailable": a platform-confirmed delivery whose link
     * went missing, which is exactly what a human assertion is not. The api
     * joins this to the person's name and the screen says whose word it is.
     *
     * `set null`, never `cascade`, and the difference is the whole receipt.
     * This table outlives what it points at — that is its own docstring's first
     * sentence — so destroying the record of a delivery because the person who
     * vouched for it left the organisation would re-open migration 0011's loss
     * from a new side. What is lost when they go is the name, not the fact.
     *
     * Nullable by construction, so there is no CHECK to write and nothing for
     * `schema-invariants` to pin: every row that predates the column reads
     * null, which is what a worker-written receipt means anyway.
     */
    assertedBy: text("asserted_by").references(() => user.id, { onDelete: "set null" }),
    /**
     * WHEN THEY SAID IT — and the reason this is a column of its own rather
     * than `created_at` read through `asserted_by`.
     *
     * `set null` above means the pointer goes when the account does. Derive the
     * DATE from the pointer and the fact goes with it: the api's `assertedAt`
     * would answer null for a receipt a person really did settle, and the item
     * screen would fall back to "published — link unavailable" — a
     * platform-confirmed delivery, which is exactly the claim `asserted_by`
     * exists to keep the product from making. Nothing points at this column, so
     * nothing can null it: after the asserter is deleted the row still says a
     * person settled this delivery, and when, and the screen says so without a
     * name.
     *
     * Written by the resolver in the same statement as `asserted_by`, from the
     * same `now()` the receipt's `created_at` defaults to, so the two are one
     * instant rather than two readings of a clock. Null on every worker-written
     * receipt, exactly as `asserted_by` is: the pair travels together, and the
     * api reads this one.
     */
    assertedAt: timestamp("asserted_at", { withTimezone: true }),
    attempt: integer("attempt").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("publications_org_id_idx").on(t.orgId),
    uniqueIndex("publications_org_id_id_idx").on(t.orgId, t.id),
    index("publications_adaptation_id_idx").on(t.adaptationId),
    /**
     * Postgres does not index a referencing column for you, and TWO things now
     * scan by it on every channel delete: the foreign key's own `SET NULL`
     * action, and the tombstone trigger's `UPDATE ... WHERE channel_id = OLD.id`.
     * Both used to be one seq scan of the whole table per deleted channel — a
     * brand delete multiplies that by its channel count. It is also the index a
     * reader listing one channel's publications will want.
     */
    index("publications_channel_id_idx").on(t.channelId),
    index("publications_archived_brand_created_idx")
      .on(t.orgId, t.brandId, t.createdAt, t.id)
      .where(sql`${t.channelId} is null and ${t.brandId} is not null`),
    /**
     * At most one PUBLISHED RECORD per adaptation, as a database invariant
     * rather than a convention.
     *
     * This bounds the bookkeeping, not the sending. The worker's guards
     * (checking for an existing published publication, completing rather than
     * retrying a job once a platform accepted the post) are read-then-writes
     * that two workers can interleave, and this index is what stops such a
     * race from producing two contradictory `published` rows. What it cannot do
     * is stop a duplicate POST, because the send happens between the check and
     * the insert and this index only exists once the insert lands: any second
     * attempt inside that window posts again, and the index merely makes the
     * two posts agree on one row afterwards. The in-flight claim below is the
     * index that covers the window itself.
     *
     * Partial, so the many `failed` rows one adaptation may accumulate across
     * retries are unaffected.
     */
    uniqueIndex(PUBLISHED_PUBLICATION_INDEX_NAME)
      .on(t.adaptationId)
      .where(sql`${t.status} = 'published'`),
    /**
     * At most one IN-FLIGHT CLAIM per adaptation — the half the index above
     * could never cover, because it is scoped to `published` and a claim is
     * written before anyone knows whether there will be a published row at all.
     *
     * This is what bounds the SENDING rather than the bookkeeping. The worker
     * inserts an `in_flight` row inside the same attempt that is about to call
     * the platform, and it is inserted BEFORE the call: whoever wins this index
     * is the only attempt allowed to send. The rows that used to be here — a
     * `published` row written after the send, and nothing at all before it —
     * left an attempt that died mid-send indistinguishable from an attempt that
     * never happened, and pg-boss redelivers on exactly that ambiguity (a
     * process killed after the send, a `complete()` that could not reach the
     * database, a graceful stop failing work in progress). A redelivered
     * attempt now finds the claim its predecessor never resolved, and refuses
     * to send instead of posting a second time.
     *
     * An attempt that gets a KNOWN-not-posted answer deletes its own claim
     * before handing the job back for a retry, so an honest transient failure
     * is not turned into a permanent block; every other ending resolves the
     * claim in place to `published`, `failed` or `unknown`. A claim that
     * outlives its attempt is therefore itself the evidence that the outcome is
     * unknown — see `claimSend` in
     * apps/worker/src/publish/publish.repository.ts.
     *
     * Partial, like its sibling: terminal rows are unaffected, and one
     * adaptation may accumulate as many of them as it has attempts.
     */
    uniqueIndex("publications_one_in_flight_per_adaptation")
      .on(t.adaptationId)
      .where(sql`${t.status} = 'in_flight'`),
    /**
     * Pinned in the database as well as in the types — see `enumCheck`. Both
     * indexes above are predicates over THIS value set, and `in_flight` is the
     * one status in it that means "an attempt is out there right now": a row
     * whose status is a near-miss of it is outside the partial index, claims
     * nothing, and lets a redelivered attempt send again.
     */
    enumCheck("publications_status_check", t.status, PUBLICATION_STATUSES),
    enumCheck(
      "publications_partial_followup_outcome_check",
      t.partialFollowupOutcome,
      TELEGRAM_FOLLOWUP_OUTCOMES,
    ),
    enumCheck(
      "publications_partial_primary_kind_check",
      t.partialPrimaryKind,
      TELEGRAM_PARTIAL_PRIMARY_KINDS,
    ),
    check(
      "publications_partial_telegram_check",
      sql`(${t.partialFollowupText} is null and ${t.partialPhotoId} is null and ${t.partialPhotoUrl} is null and ${t.partialFollowupOutcome} is null)
        or (${t.status} in ('in_flight', 'unknown') and ${t.partialFollowupText} is not null
          and length(${t.partialFollowupText}) between 0 and 12000
          and ${t.partialFollowupOutcome} is not null
          and ((${t.partialFollowupOutcome} = 'confirmed' and length(${t.partialFollowupText}) = 0)
            or (${t.partialFollowupOutcome} in ('pending', 'not_sent', 'rejected', 'unknown')
              and length(${t.partialFollowupText}) >= 1)))`,
    ),
  ],
);
