import {
  AI_CALL_OUTCOMES,
  AI_COST_SOURCES,
  AI_PROVIDERS,
  type AiTextSnapshot,
  CONTENT_ORIGINS,
  KEY_OWNERSHIPS,
  LEDGER_STATUSES,
  type PromptRole,
  RUN_STATUSES,
  type RunSteps,
  type StoredRunInput,
  VERSION_SCOPES,
} from "@pubrick/shared";
import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { analysisAdmissions } from "./analysis-admissions.js";
import { organization, user } from "./auth.js";
import { brands, channels } from "./content.js";
import { adaptations, contentItems } from "./content-items.js";
import { enumCheck } from "./enum-check.js";
import type { RoleTemplateRunSnapshot } from "./role-templates.js";
import { topics } from "./topics.js";

/** One BYOK provider key per org. */
export const aiCredentials = pgTable(
  "ai_credentials",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: AI_PROVIDERS }).notNull(),
    // AES-256-GCM blob produced by @pubrick/shared encryptJson; never exposed via API.
    credentialsEncrypted: text("credentials_encrypted").notNull(),
    /** Null falls back to the provider's built-in default model. */
    defaultModel: text("default_model"),
    revision: integer("revision").notNull().default(1),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => new Date())
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("ai_credentials_org_id_idx").on(t.orgId),
    uniqueIndex("ai_credentials_org_id_provider_idx").on(t.orgId, t.provider),
    /**
     * Pinned in the database as well as in the types — see `enumCheck`. The
     * provider selects which client decrypts and spends this key, and the
     * unique index above is what makes "one key per provider" mean one key per
     * REAL provider rather than one per spelling of it.
     */
    enumCheck("ai_credentials_provider_check", t.provider, AI_PROVIDERS),
    check("ai_credentials_revision_check", sql`${t.revision} > 0`),
  ],
);

/** The selected text provider persists even when its key is removed. */
export const aiTextSettings = pgTable(
  "organization_ai_text_settings",
  {
    orgId: text("org_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    provider: text("provider", { enum: AI_PROVIDERS }),
    model: text("model"),
    revision: integer("revision").notNull().default(0),
  },
  (t) => [
    enumCheck("organization_ai_text_settings_provider_check", t.provider, AI_PROVIDERS),
    check("organization_ai_text_settings_revision_check", sql`${t.revision} >= 0`),
    check(
      "organization_ai_text_settings_model_check",
      sql`${t.model} IS NULL OR (length(${t.model}) BETWEEN 1 AND 200)`,
    ),
  ],
);

/** One row per generation. */
export const pipelineRuns = pgTable(
  "pipeline_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    brandId: uuid("brand_id")
      .notNull()
      .references(() => brands.id, { onDelete: "cascade" }),
    /** Originating approved topic, when one exists. Cleared when its draft is permanently deleted. */
    topicId: uuid("topic_id").references(() => topics.id, { onDelete: "set null" }),
    textSelection: jsonb("text_selection").$type<AiTextSnapshot>(),
    /**
     * A snapshot of the request until its archived draft is permanently
     * deleted, then exactly `{ kind: "redacted" }`. The worker accepts only the
     * executable brief/source members; the DTO can read the tombstone.
     */
    input: jsonb("input").$type<StoredRunInput>().notNull(),
    status: text("status", { enum: RUN_STATUSES }).notNull().default("queued"),
    currentStep: text("current_step"),
    /** Typed from `runStepsSchema` (`@pubrick/shared`) — see `input` above. */
    steps: jsonb("steps").$type<RunSteps>().notNull().default({}),
    /**
     * The active organization guidance as it stood at the first successful
     * worker claim. NULL means never claimed (including runs from before this
     * column existed); an empty object means claimed with no role guidance.
     * A delivery resumed after a checkpoint must not silently change prompts.
     */
    guidanceSnapshot:
      jsonb("guidance_snapshot").$type<
        Partial<Record<PromptRole, { revisionId: string; version: number; text: string }>>
      >(),
    /** Null means not pinned; claim-time template state is never backfilled. */
    templateSnapshot: jsonb("template_snapshot").$type<RoleTemplateRunSnapshot>(),
    /**
     * Set on success. `set null` rather than cascade: a run is a record of what
     * was spent and when, and it must outlive the draft it produced.
     */
    contentItemId: uuid("content_item_id").references(() => contentItems.id, {
      onDelete: "set null",
    }),
    /**
     * Why the run failed, as a `RunFailure` CODE — `invalid_key`,
     * `too_long_for_channel`, … — never a sentence.
     *
     * The column predates that rule and its name still says "error". What goes
     * in it is a closed set (`@pubrick/shared`'s `RUN_FAILURES`) because the API
     * hands this value straight to a browser, and a provider's own error prose
     * quotes the submitted API key back at us. The prose stays in the worker's
     * log, redacted; a code is also the only form the four locales can
     * translate.
     */
    error: text("error"),
    /** A failed or cancelled run stays on the queue strip until a human dismisses it. */
    dismissedAt: timestamp("dismissed_at"),
    /**
     * How many of this run's model calls were billed and could NOT be written
     * to `usage_ledger`.
     *
     * The ledger insert is deliberately allowed to fail without destroying the
     * text the org has already paid for (`GenerateRepository.recordUsage`, and
     * `generateStructured`'s `onUsageError` before it). What was missing was
     * anywhere for that loss to LAND: the worker reported it down a channel
     * that ended in a bare `console.error`, so an org whose spend is understated
     * had no way to learn it. A log line is not a record.
     *
     * The run row is the one row that outlives the step. `run_id` on the ledger
     * is `ON DELETE SET NULL` and the money is summed by `org_id`, so a lost row
     * is lost from BOTH totals — this counter is the only thing left that can
     * say "and there were N more". Incremented in place (`+ 1` in SQL, never a
     * read-modify-write) and deliberately NOT fenced: the loss is an accounting
     * fact about this run's money, not a state transition, and a handler that
     * has just lost the fence is exactly the one whose loss would otherwise
     * vanish.
     *
     * NULLABLE, and NULL is a different claim from 0 — the same distinction
     * `usage_ledger.outcome` draws, for the same reason. A run that predates
     * this column carries NULL: losses on it went to a `console.error` and
     * nothing else, so nothing is known about it and a back-filled 0 would be
     * the product asserting "nothing was lost here" about the very runs where a
     * loss could not be seen. A run that has executed since carries 0 or more,
     * because the DEFAULT applies to inserts.
     */
    unrecordedCalls: integer("unrecorded_calls").default(0),
    /**
     * Fencing. A pg-boss heartbeat does not extend `expireInSeconds`, so a run
     * that outlives its expiry can be handed to a second handler while the
     * first is still working. The handler claims the run by writing its job id
     * and a lease here; every checkpoint and the terminal write carry
     * `AND active_job_id = $jobId`.
     */
    activeJobId: text("active_job_id"),
    leaseExpiresAt: timestamp("lease_expires_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => new Date())
      .defaultNow()
      .notNull(),
  },
  (t) => [
    index("pipeline_runs_org_id_idx").on(t.orgId),
    uniqueIndex("pipeline_runs_scope_id_idx").on(t.orgId, t.brandId, t.id),
    index("pipeline_runs_brand_id_idx").on(t.brandId),
    index("pipeline_runs_content_idx")
      .on(t.orgId, t.brandId, t.contentItemId)
      .where(sql`${t.contentItemId} is not null`),
    index("pipeline_runs_topic_id_idx").on(t.topicId),
    /** Observational template cohorts scan only runs pinned at claim time. */
    index("pipeline_runs_template_cohort_idx")
      .on(t.orgId, t.brandId, t.createdAt, t.id)
      .where(sql`${t.templateSnapshot} IS NOT NULL`),
    /** The queue strip reads open runs by status on every poll. */
    index("pipeline_runs_status_idx").on(t.status),
    /**
     * Pinned in the database as well as in the types — see `enumCheck`. This
     * enum's own docstring already says `awaiting_review` arrives "with its own
     * migration"; this constraint is what makes that sentence enforceable
     * rather than aspirational. Every write the generate handler makes is
     * guarded `status in ('queued','running')`, so a run whose status is
     * outside the set is a run no fence can claim, no sweep can reclaim and no
     * DLQ consumer can fail — it just sits there.
     */
    enumCheck("pipeline_runs_status_check", t.status, RUN_STATUSES),
  ],
);

/**
 * One row per model call, including calls that failed after the provider had
 * counted tokens. Rows are written in their own transaction, immediately,
 * before the step's checkpoint: a failed run must not lose the record of what
 * it already spent.
 */
export const usageLedger = pgTable(
  "usage_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Links new comment-analysis calls to their prepaid admission; null on legacy rows. */
    analysisAdmissionId: uuid("analysis_admission_id").references(() => analysisAdmissions.id, {
      onDelete: "set null",
    }),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Set on new paid reply calls; legacy unattributed spend remains null. */
    brandId: uuid("brand_id"),
    /**
     * Null for calls made outside a run (the editor's refine verbs). `set null`
     * on delete, never cascade: the money was spent whatever happened to the run,
     * and the org's spend-to-date is summed from these rows.
     */
    runId: uuid("run_id").references(() => pipelineRuns.id, { onDelete: "set null" }),
    step: text("step").notNull(),
    /** Set for adapter calls, which are made once per channel. */
    channelId: uuid("channel_id").references(() => channels.id, { onDelete: "set null" }),
    /**
     * What the call was spent on, for calls made outside a run: an editor
     * refine has no `run_id`, so without these nothing can answer what refining
     * a given draft cost. `set null` on delete for the same reason `run_id` is —
     * the money was spent whatever happened to the draft, and the org's
     * spend-to-date is summed from these rows.
     */
    contentItemId: uuid("content_item_id").references(() => contentItems.id, {
      onDelete: "set null",
    }),
    /**
     * Set when a call targeted one channel's override rather than the master
     * body. Whether a refine can target an adaptation at all is still 2b-2's to
     * decide; the column is added while this migration is open, because an
     * unused nullable column is cheaper than a second migration.
     */
    adaptationId: uuid("adaptation_id").references(() => adaptations.id, { onDelete: "set null" }),
    /** 2 for a structured-output repair retry of the same step. */
    attempt: integer("attempt").notNull().default(1),
    provider: text("provider", { enum: AI_PROVIDERS }).notNull(),
    modelId: text("model_id").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    /** Kept because Gemini 3.x bills thinking tokens at the output rate. */
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    /** Null when nothing could price the call; read `cost_source` before summing. */
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    costSource: text("cost_source", { enum: AI_COST_SOURCES }).notNull(),
    status: text("status", { enum: LEDGER_STATUSES }).notNull(),
    /**
     * What became of the round trip — see `AI_CALL_OUTCOMES` in
     * `@pubrick/shared`. Nullable ONLY so this column could be added to a
     * populated table; every writer sets it.
     *
     * It is what separates the two failures a zero-token row cannot otherwise
     * tell apart: a 429 the provider rejected before counting anything (free)
     * from a call it may have generated and billed in full while we were
     * hanging up (`unknown`). Both readers count an `unknown` row as unpriced,
     * which is what puts the "≥" on the org's total.
     */
    outcome: text("outcome", { enum: AI_CALL_OUTCOMES }),
    responseMs: integer("response_ms").notNull().default(0),
    keyOwnership: text("key_ownership", { enum: KEY_OWNERSHIPS }).notNull().default("byok"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("usage_ledger_analysis_admission_idx")
      .on(t.analysisAdmissionId)
      .where(sql`${t.analysisAdmissionId} is not null`),
    index("usage_ledger_org_id_idx").on(t.orgId),
    index("usage_ledger_org_brand_created_idx").on(t.orgId, t.brandId, t.createdAt),
    // Brand history reads the newest org calls before checking live brand links.
    // Match ORDER BY created_at DESC, id DESC (PostgreSQL defaults to NULLS
    // FIRST for DESC, even though both columns are non-nullable).
    index("usage_ledger_org_recent_idx").on(
      t.orgId,
      t.createdAt.desc().nullsFirst(),
      t.id.desc().nullsFirst(),
    ),
    /** The finished draft shows a cost summed over one run's rows. */
    index("usage_ledger_run_id_idx").on(t.runId),
    /**
     * "What did refining this draft cost" filters on `content_item_id` alone —
     * a refine has no run, so neither index above can serve it. `spend()` sums
     * by `org_id` and is why nothing has needed this yet; the first per-draft
     * query is the editor's, and the index is cheaper to add now, while the
     * column's own migration lane is open, than after the ledger is big enough
     * for the sequential scan to read as a slow page rather than a missing
     * index.
     *
     * `adaptation_id` gets none, deliberately. Every index is paid for on
     * INSERT, and this is the hot insert path — one row per physical model
     * call, written in its own transaction ahead of the step's checkpoint. A
     * btree indexes NULLs too, so an index on a column no writer sets buys
     * that per-row cost to serve one all-NULL entry. Whoever lets a refine
     * target an adaptation writes the column, and adds its index then.
     */
    index("usage_ledger_content_item_id_idx").on(t.contentItemId),
    /**
     * NO composite `(content_item_id, adaptation_id)` foreign key here, unlike
     * `content_versions`, and for a reason specific to what a delete has to do.
     * Both columns are `ON DELETE SET NULL`, because the money was spent
     * whatever became of the draft — and a composite `SET NULL` blanks EVERY
     * column of the key, so deleting one adaptation would also erase the
     * `content_item_id` of every ledger row that named it, taking with it the
     * only answer to "what did refining this draft cost". Pinning the pair
     * would cost the column its meaning; the pair is also unwritten today, as
     * `adaptation_id`'s own note above says.
     *
     * All four value sets pinned in the database as well as in the types — see
     * `enumCheck`. `cost_source` is the one that costs real money to get wrong:
     * `cost_usd` is nullable precisely so an unpriced call cannot read as free,
     * and the readers decide whether a null is honest by looking at THIS
     * column. A value outside the set is a row that every cost summary has to
     * guess about.
     */
    enumCheck("usage_ledger_provider_check", t.provider, AI_PROVIDERS),
    enumCheck("usage_ledger_cost_source_check", t.costSource, AI_COST_SOURCES),
    enumCheck("usage_ledger_status_check", t.status, LEDGER_STATUSES),
    enumCheck("usage_ledger_key_ownership_check", t.keyOwnership, KEY_OWNERSHIPS),
    /**
     * Pinned like the rest, and it holds for a nullable column: `NULL in (…)`
     * evaluates to NULL, which a CHECK admits, so the pre-existing rows stay
     * legal while a misspelled `unkown` is refused. A value outside the set
     * would read as `completed` to both readers — silently free.
     */
    enumCheck("usage_ledger_outcome_check", t.outcome, AI_CALL_OUTCOMES),
  ],
);

/**
 * Append-only text history, covering both the item and its adaptations. The
 * first `ai` row of each is the provenance reference: a sentence still matching
 * it verbatim is untouched AI text.
 */
export const contentVersions = pgTable(
  "content_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    contentItemId: uuid("content_item_id")
      .notNull()
      .references(() => contentItems.id, { onDelete: "cascade" }),
    /** Null for a version of the master body; set for a per-channel adaptation. */
    adaptationId: uuid("adaptation_id").references(() => adaptations.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    richBody: jsonb("rich_body"),
    title: text("title"),
    hashtags: text("hashtags").array().notNull().default([]),
    cta: text("cta"),
    origin: text("origin", { enum: CONTENT_ORIGINS }).notNull(),
    /**
     * Whole body or refine fragment. Defaulted so every row written before this
     * column keeps exactly the meaning it had: a whole body. Restore, history
     * and the gate's deletion clause all read `full` rows only — a fragment is
     * shorter than the body it edits, and counting its sentences as the body's
     * would read every refine as a deletion.
     */
    scope: text("scope", { enum: VERSION_SCOPES }).notNull().default("full"),
    /**
     * How many sentence-units this row's body replaced, at the moment a
     * refine proposal was accepted: `n(merged) − n(pre-merge)`, signed.
     *
     * NOT "how many units were removed" — the spec's own phrasing — because
     * `introduced − removed` and `n(merged) − n(pre-merge)` are the same
     * number, and storing the difference is what lets the publish gate's
     * deletion clause (`allSentencesAi`) sum a column instead of re-splitting
     * every fragment body on every read. "Two things that must agree will
     * stop agreeing" is this repository's own argument against exactly that
     * shape (see the credential comparator's docstring); one stored integer
     * cannot disagree with itself.
     *
     * NULL on a `full` row: a whole body anchors the deletion clause against
     * ITSELF, so it has nothing to have "replaced". Non-null on a `fragment`
     * row, by the CHECK below — the CHECK is what makes that an invariant
     * rather than a convention, and it is why `allSentencesAi` (Task 2) is
     * allowed to sum this column without first asking what kind of row it is
     * reading. A NULL on a `fragment` row is therefore unreachable while the
     * CHECK stands; reachable only if the CHECK is ever dropped, and the
     * gate must keep treating that shape as degenerate evidence — MISSING,
     * not zero — refusing rather than guessing what a silent NULL meant.
     *
     * Authored exactly once, by `planRefineAccept` at Accept, and never
     * recomputed at read time.
     */
    unitDelta: integer("unit_delta"),
    runId: uuid("run_id").references(() => pipelineRuns.id, { onDelete: "set null" }),
    /** Null for AI-written versions. */
    createdBy: text("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("content_versions_org_id_idx").on(t.orgId),
    index("content_versions_content_item_id_idx").on(t.contentItemId),
    /** The publish rule compares each adaptation against its own first AI version. */
    index("content_versions_adaptation_id_idx").on(t.adaptationId),
    /**
     * Both value sets pinned in the database as well as in the types — see
     * `enumCheck`. These two columns are the publish gate's own filters: it
     * reads `origin = 'ai'` rows and anchors the deletion clause on the first
     * `scope = 'full'` one. A row outside either set is evidence the gate
     * cannot see, and missing evidence is what makes the gate refuse a draft a
     * human really did write.
     */
    enumCheck("content_versions_origin_check", t.origin, CONTENT_ORIGINS),
    enumCheck("content_versions_scope_check", t.scope, VERSION_SCOPES),
    /**
     * NON-NULL EXACTLY WHEN THE ROW IS A FRAGMENT. `unit_delta` answers "how
     * many units did THIS row replace", and that question has an answer only
     * for a `fragment` row — a `full` row is the deletion clause's anchor,
     * not a replacement of anything.
     *
     * Written as a boolean equality, `(scope = 'fragment') = (unit_delta is
     * not null)`, rather than the `OR` of two conjunctions it is shorthand
     * for: `scope` is `NOT NULL` (no third value to worry about — see
     * `enumCheck`'s constraint above), so the equality is total, and it says
     * in one expression what Task 2's fail-safe branch says in code — a
     * `fragment` row missing its delta and a `full` row carrying one are the
     * SAME shape, "the row's two facts disagree", not two shapes to check
     * separately.
     *
     * NOT `enumCheck`, despite living beside two of its constraints: that
     * helper pins ONE column into a value SET, and this pins a relationship
     * BETWEEN two columns — there is no list of legal `unit_delta` values to
     * name.
     *
     * NO PREFLIGHT, unlike 0009's enum constraints, for `usage_ledger
     * .outcome` (0012)'s reason: this column and its CHECK arrive in the same
     * migration, so every row that predates it reads `unit_delta IS NULL` by
     * construction — there is no historical value for a preflight to find.
     * What 0012 could not also lean on is confirmed rather than assumed
     * here: nothing in this codebase has ever written `scope = 'fragment'`
     * (grepped before this migration was written — every `content_versions`
     * write site sets `scope: "full"` or leaves the column at its default),
     * and a running deployment's database was read the same day and holds
     * zero `content_versions` rows of any scope. Every row this migration
     * will ever meet is therefore `scope <> 'fragment'` paired with
     * `unit_delta IS NULL` — `false = false` — which the CHECK admits by
     * construction, not by an accident it happens to share with 0012.
     */
    check(
      "content_versions_unit_delta_scope_check",
      sql`(${t.scope} = 'fragment') = (${t.unitDelta} is not null)`,
    ),
    /**
     * A VERSION'S ADAPTATION BELONGS TO THE VERSION'S ITEM. Two independent
     * references — `content_item_id` and `adaptation_id` — that every reader
     * treats as one fact, tied together in the database instead of in a hope.
     *
     * The pair is not decoration on either side. The publish gate and the lens
     * both read this table BY `content_item_id` and then GROUP the rows by
     * `adaptation_id`, so a row filing item A's id against item B's adaptation
     * is counted as evidence about a channel it has nothing to do with. What
     * that produces is not a crash: the group is keyed by an id that is not
     * among the item's adaptations, so the row is silently dropped, the real
     * adaptation is left with no `ai` evidence, and the gate takes its
     * missing-evidence branch and refuses a draft a human really did write. The
     * fail-safe direction, which is why nobody has seen it — a wrong answer
     * that looks like caution. `groupAiVersionBodies` in
     * apps/api/src/content/content.repository.ts carries an explicit fallback
     * for exactly this row ("the fallback keeps the body rather than dropping
     * it silently if that ever stops being true"), which is the code saying out
     * loud that it could not prove what it needed.
     *
     * MATCH SIMPLE (the default) is load-bearing rather than incidental: a
     * master-level version has `adaptation_id IS NULL`, and a composite FK with
     * any NULL column is satisfied without a lookup. So this constrains exactly
     * the adaptation-level rows and leaves the master ones alone — no partial
     * index, no trigger, no second nullable column to keep in step.
     *
     * `ON DELETE CASCADE`, matching the single-column reference on
     * `adaptation_id` that stays beside it: deleting an adaptation still takes
     * its version rows, and deleting an item still reaches them by both paths.
     * The single-column FK is now implied by this one and is kept anyway — it
     * is what drizzle renders for a fresh database and what the query builder
     * reads as the relation; the redundancy costs one more constraint check on
     * a table written once per save.
     *
     * NOT keyed on `org_id`, deliberately. The tempting stronger version —
     * `(org_id, adaptation_id)` — would refuse a row whose own `org_id` is this
     * org's while the adaptation it names belongs to a stranger's, and
     * apps/api's tenancy suite PLANTS exactly that row (`otherOrgAdaptation`)
     * to prove the repository's `org_id` predicate is doing the work where the
     * database does not. That predicate is a real defence with its own tests;
     * turning it into a constraint would delete the test that watches it.
     */
    foreignKey({
      columns: [t.adaptationId, t.contentItemId],
      foreignColumns: [adaptations.id, adaptations.contentItemId],
      name: "content_versions_adaptation_belongs_to_item_fk",
    }).onDelete("cascade"),
  ],
);
