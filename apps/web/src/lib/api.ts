import {
  type ApiErrorCode,
  contentReuseSourcePreviewSchema,
  isApiErrorCode,
  MAX_CONCURRENT_RUNS,
  MAX_REFINE_CALLS_PER_HOUR,
  NEXT_CURSOR_HEADER,
} from "@pubrick/shared";
import { reportUnauthorized } from "./unauthorized";

/**
 * Refusals the WEB writes, not the api.
 *
 * A 401 and a bare 403 never carried a sentence worth showing — `request()`
 * below replaces them with one of its own — so they were English in all four
 * languages for exactly the reason the api's refusals were, and they are the two
 * a person hits most often. They get codes from a separate list because they are
 * not part of the wire contract: no server sends them, and putting them in
 * `API_ERROR_CODES` would advertise a code the api can never emit.
 *
 * `no_active_organization` used to be here too, as the api's refusal read
 * through a sniff on its English sentence. `ActiveOrgGuard` now names it, so it
 * has moved to `API_ERROR_CODES` where a code the server really does send
 * belongs. The union below is unchanged by that move, which is the point: the
 * message map stays total over exactly the same set.
 */
export const TRANSPORT_ERROR_CODES = ["signed_out", "forbidden"] as const;
export type TransportErrorCode = (typeof TRANSPORT_ERROR_CODES)[number];

/** Everything `errorMessage` can translate: the wire's codes plus the web's own. */
const HOSTED_ERROR_CODES = [
  "public_authority_revoked",
  "idempotency_conflict",
  "public_result_gone",
  "public_operation_capacity",
  "public_rate_limited",
  "public_request_unavailable",
  "owned_workspace_limit",
  "creation_rate_limit",
  "last_owner",
  "invitation_unavailable",
  "already_member",
  "invalid_input",
  "not_found",
  "subscription_required",
  "billing_identity_mismatch",
  "resource_limit",
] as const;
export type ErrorCode = ApiErrorCode | TransportErrorCode | (typeof HOSTED_ERROR_CODES)[number];

function isErrorCode(value: string | null): value is ErrorCode {
  return (
    value !== null &&
    (isApiErrorCode(value) ||
      (TRANSPORT_ERROR_CODES as readonly string[]).includes(value) ||
      (HOSTED_ERROR_CODES as readonly string[]).includes(value))
  );
}

export class ApiError extends Error {
  /**
   * The refusal's machine-readable code, or null when the failure carried none —
   * a 5xx, a network failure, an endpoint not yet converted, or an api older
   * than this build.
   *
   * Typed `string | null` rather than `ErrorCode | null` for the same reason
   * `Run.errorCode` is: it arrives OFF THE WIRE, and a released server can be
   * newer than a cached client. Asserting the narrow type here would only hide
   * the unknown value from `errorMessage`, which is the thing that actually
   * decides what a reader sees.
   */
  readonly code: string | null;
  /** Only the bounded UUID recovery inventory from a reuse deletion refusal survives the wire. */
  readonly runIds: readonly string[];
  readonly shotNumber: number | null;

  constructor(
    readonly status: number,
    message: string,
    /**
     * 403 raised by ActiveOrgGuard because the session has no active
     * organization. Screens branch on it to send the reader to onboarding
     * instead of showing a sentence.
     *
     * Still the THIRD parameter and still a boolean because it predates codes
     * and several page tests construct it positionally. It is not a second,
     * disagreeable copy of `code`: with no explicit code it IS one, expanded
     * below, so the flag the screens route on and the sentence the reader gets
     * cannot come apart.
     */
    readonly noActiveOrg = false,
    code: string | null = null,
    runIds: unknown = undefined,
    shotNumber?: unknown,
  ) {
    super(message);
    this.code = code ?? (noActiveOrg ? "no_active_organization" : null);
    this.shotNumber =
      status === 422 &&
      code === "instagram_studio_text_overflow" &&
      typeof shotNumber === "number" &&
      Number.isInteger(shotNumber) &&
      shotNumber >= 1 &&
      shotNumber <= 10
        ? shotNumber
        : null;
    this.runIds =
      status === 409 &&
      this.code === "content_delete_reuse_active" &&
      Array.isArray(runIds) &&
      runIds.length <= 20 &&
      runIds.every((id: unknown) => contentReuseSourcePreviewSchema.shape.id.safeParse(id).success)
        ? Object.freeze([...new Set((runIds as string[]).map((id) => id.toLowerCase()))])
        : Object.freeze([]);
  }
}

/**
 * The message key for every code, in the reader's `Errors` namespace.
 *
 * TOTAL over the union, exactly as `RUN_FAILURE_KEYS` is total over
 * `RunFailure`: a code added to `API_ERROR_CODES` without a sentence here is a
 * COMPILE error, not a key path rendered at a user in four languages.
 */
const ERROR_MESSAGE_KEYS: Record<ErrorCode, string> = {
  inbox_account_unavailable: "inbox_account_unavailable",
  inbox_instagram_access: "inbox_instagram_access",
  inbox_instagram_disabled: "inbox_instagram_disabled",
  inbox_instagram_pending: "inbox_instagram_pending",
  inbox_instagram_owner: "inbox_instagram_owner",
  inbox_instagram_failed: "inbox_instagram_failed",
  inbox_target_changed: "inbox_target_changed",
  inbox_message_changed: "inbox_message_changed",
  inbox_snapshot_changed: "inbox_snapshot_changed",
  inbox_reply_unsettled: "inbox_reply_unsettled",
  inbox_reply_inspection_required: "inbox_reply_inspection_required",
  inbox_collection_busy: "inbox_collection_busy",

  public_authority_revoked: "public_authority_revoked",
  idempotency_conflict: "idempotency_conflict",
  public_result_gone: "public_result_gone",
  public_operation_capacity: "public_operation_capacity",
  public_rate_limited: "public_rate_limited",
  public_request_unavailable: "public_request_unavailable",
  owned_workspace_limit: "owned_workspace_limit",
  creation_rate_limit: "creation_rate_limit",
  last_owner: "last_owner",
  invitation_unavailable: "invitation_unavailable",
  already_member: "already_member",
  invalid_input: "invalid_input",
  not_found: "not_found",
  subscription_required: "subscription_required",
  billing_identity_mismatch: "billing_identity_mismatch",
  resource_limit: "resource_limit",
  client_review_role_required: "client_review_role_required",
  client_review_required: "client_review_required",
  client_review_link_invalid: "client_review_link_invalid",
  client_review_link_closed: "client_review_link_closed",
  client_review_rate_limited: "client_review_rate_limited",
  telegram_challenge_rate_limited: "telegram_challenge_rate_limited",
  client_review_invalid: "client_review_invalid",
  private_source_owner_required: "private_source_owner_required",
  private_source_not_configured: "private_source_not_configured",
  private_source_not_connected: "private_source_not_connected",
  private_source_cooldown: "private_source_cooldown",
  private_source_access_denied: "private_source_access_denied",
  private_source_session_changed: "private_source_session_changed",
  private_source_duplicate: "private_source_duplicate",
  telegram_login_cooldown: "telegram_login_cooldown",
  telegram_login_expired: "telegram_login_expired",
  telegram_login_invalid: "telegram_login_invalid",
  telegram_login_busy: "telegram_login_busy",
  telegram_login_unavailable: "telegram_login_unavailable",
  recheck_busy: "recheck_busy",
  recheck_empty: "recheck_empty",
  recheck_preview_stale: "recheck_preview_stale",
  content_not_found: "content_not_found",
  content_image_not_found: "content_image_not_found",
  editorial_note_stale: "editorial_note_stale",
  assignment_changed: "assignment_changed",
  batch_review_changed: "batch_review_changed",
  batch_review_authority_changed: "batch_review_authority_changed",
  batch_review_not_ready: "batch_review_not_ready",
  assignment_member_unavailable: "assignment_member_unavailable",
  publication_not_found: "publication_not_found",
  publication_comments_unavailable: "publication_comments_unavailable",
  publication_comments_refresh_cooldown: "publication_comments_refresh_cooldown",
  metrics_refresh_cooldown: "metrics_refresh_cooldown",
  metrics_unavailable: "metrics_unavailable",
  content_media_unsupported: "content_media_unsupported",
  content_media_invalid: "content_media_invalid",
  content_meta_invalid: "content_meta_invalid",
  instagram_review_in_editor: "instagram_review_in_editor",
  meta_preparation_changed: "meta_preparation_changed",
  meta_preparation_authority_changed: "meta_preparation_authority_changed",
  meta_preparation_not_found: "meta_preparation_not_found",
  content_image_position_invalid: "content_image_position_invalid",
  content_image_body_conflict: "content_image_body_conflict",
  claim_review_body_changed: "claim_review_body_changed",
  claim_review_not_editable: "claim_review_not_editable",
  claim_review_no_search_key: "claim_review_no_search_key",
  claim_review_no_ai_key: "claim_review_no_ai_key",
  claim_correction_stale: "claim_correction_stale",
  claim_correction_not_found: "claim_correction_not_found",
  claim_correction_ineligible: "claim_correction_ineligible",
  claim_correction_no_credential: "claim_correction_no_credential",
  claim_correction_limit_reached: "claim_correction_limit_reached",
  claim_correction_failed: "claim_correction_failed",
  claim_correction_timed_out: "claim_correction_timed_out",
  content_images_changed: "content_images_changed",
  instagram_carousel_changed: "instagram_carousel_changed",
  visual_series_changed: "visual_series_changed",
  linkedin_document_changed: "linkedin_document_changed",
  linkedin_document_render_failed: "linkedin_document_render_failed",
  linkedin_delivery_locked: "linkedin_delivery_locked",
  instagram_studio_changed: "instagram_studio_changed",
  instagram_studio_text_overflow: "instagram_studio_text_overflow",
  instagram_studio_media_required: "instagram_studio_media_required",
  instagram_studio_export_failed: "instagram_studio_export_failed",
  instagram_studio_export_busy: "instagram_studio_export_busy",
  content_image_crop_invalid: "content_image_crop_invalid",
  content_images_need_review: "content_images_need_review",
  content_media_pinned: "content_media_pinned",
  content_media_too_large_for_bluesky: "content_media_too_large_for_bluesky",
  content_media_caption_too_long: "content_media_caption_too_long",
  media_invalid: "media_invalid",
  media_not_found: "media_not_found",
  media_unavailable: "media_unavailable",
  media_in_use: "media_in_use",
  media_cover_pinned: "media_cover_pinned",
  media_cover_changed: "media_cover_changed",
  media_cover_video_selected: "media_cover_video_selected",
  media_video_pinned: "media_video_pinned",
  media_generation_limit: "media_generation_limit",
  media_generation_busy: "media_generation_busy",
  media_generation_failed: "media_generation_failed",
  cover_requires_google_key: "cover_requires_google_key",
  inline_images_require_google_key: "inline_images_require_google_key",
  feed_not_found: "feed_not_found",
  feed_item_not_ready: "feed_item_not_ready",
  feed_adaptation_not_ready: "feed_adaptation_not_ready",
  feed_item_exists: "feed_item_exists",
  adaptation_not_found: "adaptation_not_found",
  version_not_found: "version_not_found",
  version_changed: "version_changed",
  content_pinned_approved: "content_pinned_approved",
  content_pinned_published: "content_pinned_published",
  content_archived: "content_archived",
  content_archive_delivery_active: "content_archive_delivery_active",
  content_topic_unlinked: "content_topic_unlinked",
  content_topic_veto_not_draft: "content_topic_veto_not_draft",
  content_topic_veto_has_delivery_history: "content_topic_veto_has_delivery_history",
  content_delete_requires_archive: "content_delete_requires_archive",
  content_delete_has_delivery_history: "content_delete_has_delivery_history",
  content_delete_run_tenant_mismatch: "content_delete_run_tenant_mismatch",
  content_delete_run_active: "content_delete_run_active",
  content_delete_reuse_active: "content_delete_reuse_active",
  reuse_source_changed: "reuse_source_changed",
  reuse_source_ineligible: "reuse_source_ineligible",
  reuse_source_too_long: "reuse_source_too_long",
  reuse_source_redacted: "reuse_source_redacted",
  reuse_operation_limit: "reuse_operation_limit",
  content_delete_run_links_changed: "content_delete_run_links_changed",
  content_delete_not_draft: "content_delete_not_draft",
  adaptation_pinned_scheduled: "adaptation_pinned_scheduled",
  adaptation_pinned_manual_ready: "adaptation_pinned_manual_ready",
  adaptation_pinned_queued: "adaptation_pinned_queued",
  adaptation_pinned_publishing: "adaptation_pinned_publishing",
  adaptation_pinned_published: "adaptation_pinned_published",
  content_already_published: "content_already_published",
  approval_retraction_not_approved: "approval_retraction_not_approved",
  approval_retraction_delivery_started: "approval_retraction_delivery_started",
  content_partially_published: "content_partially_published",
  content_no_channels_left: "content_no_channels_left",
  unread_imported_draft: "unread_imported_draft",
  unread_ai_draft: "unread_ai_draft",
  unread_ai_draft_open_only: "unread_ai_draft_open_only",
  delivery_outcome_unknown: "delivery_outcome_unknown",
  partial_telegram_unresolved: "partial_telegram_unresolved",
  delivery_in_flight: "delivery_in_flight",
  delivery_outcome_already_known: "delivery_outcome_already_known",
  delivery_receipt_changed: "delivery_receipt_changed",
  accepted_record_removal_required: "accepted_record_removal_required",
  manual_schedule_unsupported: "manual_schedule_unsupported",
  manual_publication_pending: "manual_publication_pending",
  manual_publication_not_ready: "manual_publication_not_ready",
  schedule_in_past: "schedule_in_past",
  schedule_too_close: "schedule_too_close",
  schedule_changed: "schedule_changed",
  posting_preview_changed: "posting_preview_changed",
  posting_slot_occupied: "posting_slot_occupied",
  posting_schedule_missing: "posting_schedule_missing",
  posting_queue_full: "posting_queue_full",
  posting_queue_not_ready: "posting_queue_not_ready",
  schedule_not_scheduled: "schedule_not_scheduled",
  schedule_parent_not_ready: "schedule_parent_not_ready",
  schedule_has_history: "schedule_has_history",
  schedule_already_queued: "schedule_already_queued",
  schedule_already_publishing: "schedule_already_publishing",
  refine_limit_reached: "refine_limit_reached",
  draft_revision_stale: "draft_revision_stale",
  draft_revision_incomplete: "draft_revision_incomplete",
  draft_revision_note_not_found: "draft_revision_note_not_found",
  draft_revision_needs_ai_draft: "draft_revision_needs_ai_draft",
  draft_revision_limit_reached: "draft_revision_limit_reached",
  draft_revision_no_credential: "draft_revision_no_credential",
  draft_revision_timed_out: "draft_revision_timed_out",
  draft_revision_failed: "draft_revision_failed",
  draft_revision_proposal_not_found: "draft_revision_proposal_not_found",
  readapt_limit_reached: "readapt_limit_reached",
  readapt_no_credential: "readapt_no_credential",
  readapt_timed_out: "readapt_timed_out",
  readapt_failed: "readapt_failed",
  readapt_proposal_not_found: "readapt_proposal_not_found",
  readapt_source_changed: "readapt_source_changed",
  refine_needs_ai_draft: "refine_needs_ai_draft",
  refine_no_credential: "refine_no_credential",
  refine_timed_out: "refine_timed_out",
  refine_failed: "refine_failed",
  refine_too_long: "refine_too_long",
  refine_proposal_not_found: "refine_proposal_not_found",
  refine_would_launder: "refine_would_launder",
  refine_anchor_lost: "refine_anchor_lost",
  channels_not_in_brand: "channels_not_in_brand",
  channel_not_found: "channel_not_found",
  channel_target_changed: "channel_target_changed",
  linkedin_unavailable: "linkedin_unavailable",
  linkedin_authorization_invalid: "linkedin_authorization_invalid",
  linkedin_authorization_failed: "linkedin_authorization_failed",
  linkedin_authorization_unavailable: "linkedin_authorization_unavailable",
  linkedin_authority_changed: "linkedin_authority_changed",
  linkedin_connection_changed: "linkedin_connection_changed",
  linkedin_reconnect_required: "linkedin_reconnect_required",
  linkedin_oauth_required: "linkedin_oauth_required",
  linkedin_authorization_capacity: "linkedin_authorization_capacity",
  meta_unavailable: "meta_unavailable",
  meta_authorization_invalid: "meta_authorization_invalid",
  meta_authorization_failed: "meta_authorization_failed",
  meta_authorization_unavailable: "meta_authorization_unavailable",
  meta_authorization_capacity: "meta_authorization_capacity",
  meta_authority_changed: "meta_authority_changed",
  meta_connection_changed: "meta_connection_changed",
  meta_reconnect_required: "meta_reconnect_required",
  meta_oauth_required: "meta_oauth_required",

  unreadable_credentials: "unreadable_credentials",
  run_not_found: "run_not_found",
  run_redacted: "run_redacted",
  source_fetch_failed: "source_fetch_failed",
  source_transcript_unavailable: "source_transcript_unavailable",
  source_response_too_large: "source_response_too_large",
  source_unreadable: "source_unreadable",
  topic_not_found: "topic_not_found",
  news_item_not_found: "news_item_not_found",
  news_item_dismissed: "news_item_dismissed",
  topic_not_approved: "topic_not_approved",
  topic_blocked: "topic_blocked",
  topic_changed: "topic_changed",
  topic_suggestions_cooldown: "topic_suggestions_cooldown",
  topic_planning_disabled: "topic_planning_disabled",
  topic_planning_cooldown: "topic_planning_cooldown",
  autopilot_trigger_cooldown: "autopilot_trigger_cooldown",
  brand_not_found: "brand_not_found",
  brand_import_no_google_key: "brand_import_no_google_key",
  brand_import_limit_reached: "brand_import_limit_reached",
  brand_import_stale: "brand_import_stale",
  brand_import_failed: "brand_import_failed",
  brand_import_unreadable: "brand_import_unreadable",
  knowledge_not_found: "knowledge_not_found",
  knowledge_batch_owner_required: "knowledge_batch_owner_required",
  brand_has_no_channels: "brand_has_no_channels",
  run_limit_reached: "run_limit_reached",
  run_not_cancellable_succeeded: "run_not_cancellable_succeeded",
  run_not_cancellable_failed: "run_not_cancellable_failed",
  run_not_cancellable_cancelled: "run_not_cancellable_cancelled",
  run_not_dismissable_queued: "run_not_dismissable_queued",
  run_not_dismissable_running: "run_not_dismissable_running",
  ai_settings_changed: "ai_settings_changed",
  ai_default_key_missing: "ai_default_key_missing",
  ai_credential_not_found: "ai_credential_not_found",
  calendar_slot_not_found: "calendar_slot_not_found",
  editorial_placeholder_not_found: "editorial_placeholder_not_found",
  memorable_date_not_found: "memorable_date_not_found",
  editorial_plan_session_required: "editorial_plan_session_required",
  editorial_plan_authority_revoked: "editorial_plan_authority_revoked",
  editorial_plan_not_found: "editorial_plan_not_found",
  editorial_plan_revision_conflict: "editorial_plan_revision_conflict",
  editorial_plan_removed: "editorial_plan_removed",
  editorial_plan_already_enabled: "editorial_plan_already_enabled",
  editorial_plan_limit: "editorial_plan_limit",
  editorial_plan_retention_capacity: "editorial_plan_retention_capacity",
  editorial_plan_channels_missing: "editorial_plan_channels_missing",
  calendar_recurring_slot: "calendar_recurring_slot",
  calendar_slot_started: "calendar_slot_started",
  calendar_topic_already_planned: "calendar_topic_already_planned",
  calendar_topic_changed: "calendar_topic_changed",
  calendar_time_in_past: "calendar_time_in_past",
  calendar_topic_linked: "calendar_topic_linked",
  topic_has_calendar_slots: "topic_has_calendar_slots",
  invalid_request: "invalid_request",
  signed_out: "signed_out",
  no_active_organization: "no_active_organization",
  forbidden: "forbidden",
};

/**
 * The one argument any refusal needs, and it does not travel on the wire.
 *
 * `MAX_CONCURRENT_RUNS` is exported from `@pubrick/shared` precisely so the UI
 * and the api cannot promise different rules — the compose screen already names
 * the same number. Reading it here rather than parsing it out of the api's
 * English sentence is what keeps that true in Russian.
 */
const ERROR_MESSAGE_VALUES: Partial<Record<ErrorCode, Record<string, string | number>>> = {
  run_limit_reached: { limit: MAX_CONCURRENT_RUNS },
  refine_limit_reached: { limit: MAX_REFINE_CALLS_PER_HOUR },
  draft_revision_limit_reached: { limit: MAX_REFINE_CALLS_PER_HOUR },
  readapt_limit_reached: { limit: MAX_REFINE_CALLS_PER_HOUR },
};

/**
 * What `errorMessage` needs of a translator: a key, and optionally the values to
 * interpolate. Structurally satisfied by `useTranslations("Errors")`.
 */
export type ErrorTranslator = (key: string, values?: Record<string, string | number>) => string;

/**
 * What to actually show the user for a failed request.
 *
 * THREE answers, in falling order of how much each one knows.
 *
 * 1. THE CODE. A refusal that named itself (`ApiErrorBody.code`, or one of the
 *    web's own `TRANSPORT_ERROR_CODES`) is turned into a sentence in the
 *    reader's language. This is the whole point: the api's prose is English,
 *    this product ships in four languages, and it also speaks a different
 *    vocabulary than the screens do — the server says "content item" where
 *    every screen says "post".
 * 2. THE SERVER'S SENTENCE, for a 4xx with no code this build knows. That is a
 *    refusal not yet converted, and a code from an api NEWER than this build —
 *    a released server against a cached client, which is ordinary. The sentence
 *    is specific, actionable, and (unlike a provider's error text, which is why
 *    `runFailureMessage` must NOT do this) cannot contain a secret: it is
 *    written in this repository. Untranslated and true beats translated and
 *    vague, and beats a rendered key path or a blank line outright.
 * 3. THE CALLER'S FALLBACK, for a 5xx, a failure with no HTTP status at all
 *    (network down, DNS, a proxy's own error page), or an unknown code that
 *    brought no sentence either. None of those says anything the user can act
 *    on, which is the point of the per-screen `genericError` keys. A network
 *    failure that never reached the server is wrapped as `ApiError(0, ...)`
 *    (see `api()` below) and must land here too — hence the lower bound on the
 *    status test, not just `< 500`.
 *
 * `t` IS REQUIRED. It was optional for exactly as long as the conversion took:
 * an omitted translator does not fail, it silently drops the reader to step 2
 * and puts the api's English on a Spanish screen, which is the defect this
 * whole path exists to remove — and no test of a screen that never provokes a
 * refusal can see it. Making it required moves that from something each new
 * screen has to remember to something the compiler will not let it forget;
 * `error-message-arity.test.ts` asks the compiler whether it still would.
 */
export function errorMessage(err: unknown, fallback: string, t: ErrorTranslator): string {
  if (!(err instanceof ApiError)) return fallback;
  if (isErrorCode(err.code)) {
    return t(ERROR_MESSAGE_KEYS[err.code], ERROR_MESSAGE_VALUES[err.code]);
  }
  return err.status >= 400 && err.status < 500 && err.message.length > 0 ? err.message : fallback;
}

/**
 * Nest error bodies are `{ statusCode, message, error }`; message may be a
 * string[]. A coded refusal adds `code` (see `refusalBody` in `@pubrick/shared`)
 * and changes nothing else, so this reads both shapes.
 */
function serverFailure(raw: string): {
  message?: string;
  code?: string;
  runIds?: unknown;
  shotNumber?: unknown;
} {
  try {
    const body = JSON.parse(raw) as {
      message?: unknown;
      code?: unknown;
      runIds?: unknown;
      shotNumber?: unknown;
    };
    const code = typeof body.code === "string" && body.code.length > 0 ? body.code : undefined;
    const details = { code, runIds: body.runIds, shotNumber: body.shotNumber };
    if (typeof body.message === "string" && body.message.length > 0) {
      return { message: body.message, ...details };
    }
    if (Array.isArray(body.message) && body.message.length > 0) {
      return { message: body.message.join(", "), ...details };
    }
    return details;
  } catch {
    // Not JSON (proxy error page, gateway timeout) — never surface the raw body.
    return {};
  }
}

/**
 * One request, one error contract — everything except reading the body.
 *
 * Split out of `api()` so that a response with NO body (a 204) can be issued
 * through exactly the same failure handling instead of a bespoke `fetch` at the
 * call site. Both wrappers below therefore reject with an `ApiError` and
 * nothing else, which is what every screen's `handleError` assumes.
 */
async function request(path: string, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers:
        init?.body instanceof FormData
          ? init.headers
          : { "content-type": "application/json", ...init?.headers },
    });
  } catch (err) {
    // fetch() itself rejected: network down, DNS, CORS, an aborted request —
    // the request never got an HTTP status at all. Wrapping it keeps every
    // caller's failure handling to one shape (catch ApiError, call
    // errorMessage()) instead of every call site needing its own branch for
    // "the promise rejected with something that isn't an ApiError".
    throw new ApiError(0, err instanceof Error ? err.message : String(err));
  }
  if (!res.ok) {
    const raw = await res.text();
    const { message: detail, code, runIds, shotNumber } = serverFailure(raw);
    if (res.status === 401) {
      // Deliberately NOT "your session has expired". A 401 says only that the
      // request carried no valid session — which is equally true of a session
      // that timed out, one revoked elsewhere, and one the person ended by
      // pressing Sign out a second ago. better-auth gives the browser no way
      // to tell those apart (`useSession` reports every one of them as
      // `data: null`), and the old sentence told a user who had just signed
      // out that something had gone wrong. "Signed out" is the one claim true
      // in every case.
      //
      // The sentence is not the way back, and must never be left to be: the
      // session store has no idea this request was refused, so on a screen that
      // is polling — the one place a session dies with nobody navigating —
      // saying it and stopping would be the whole of what the reader got.
      // Reporting it is what turns the refusal into a trip to the login screen;
      // see `unauthorized.ts` and AppShell's guard.
      reportUnauthorized();
      throw new ApiError(401, "You're signed out. Log in again to continue.", false, "signed_out");
    }
    if (res.status === 403) {
      // Keep the closed admission codes that have a specific recovery action.
      if (
        code &&
        ((HOSTED_ERROR_CODES as readonly string[]).includes(code) ||
          code === "batch_review_authority_changed" ||
          code === "inbox_instagram_disabled" ||
          code === "inbox_instagram_access" ||
          code === "meta_authority_changed" ||
          code === "meta_preparation_authority_changed")
      ) {
        throw new ApiError(403, detail ?? "Workspace request refused", false, code);
      }
      // THE CODE, not the sentence. This branch decides whether the reader is
      // sent to onboarding, and it used to decide it by matching
      // /no active organization/i against prose written for a network tab —
      // so rewording that sentence server-side, or translating it, would have
      // silently stranded an account on a screen it can never load.
      //
      // Deliberately NOT a code-or-sniff disjunction. A fallback would keep
      // this working with the guard's code removed, which is exactly the
      // shape of test that reports a line as pinned while pinning nothing:
      // the api and the web ship together here, and the one thing worth
      // knowing is that the code arrives.
      const noActiveOrg = code === "no_active_organization";
      throw new ApiError(
        403,
        noActiveOrg
          ? "No active organization — create or select one first."
          : "You don't have access to this.",
        noActiveOrg,
        noActiveOrg ? "no_active_organization" : "forbidden",
      );
    }
    throw new ApiError(
      res.status,
      detail ?? res.statusText ?? `Request failed (${res.status})`,
      false,
      code ?? null,
      runIds,
      shotNumber,
    );
  }
  return res;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await request(path, init);
  return (await res.json()) as T;
}

/** Downloads retain the same authenticated, localized refusal contract as JSON calls. */
export async function apiBlob(path: string, init?: RequestInit): Promise<Blob> {
  return (await request(path, init)).blob();
}

/**
 * ONE PAGE OF A LIST, AND WHERE THE NEXT ONE STARTS.
 *
 * The rows come out of the body, which is a bare array exactly as it was before
 * paging existed; the cursor comes out of the `X-Next-Cursor` header. The
 * split is the api's decision (see `NEXT_CURSOR_HEADER` in `@pubrick/shared`)
 * and this is what the browser needs in order to honour it: `api()` reads the
 * body and throws the response away, so a caller that wanted the header had
 * nowhere to get it.
 *
 * Here rather than in the queue screen because the shape is the api's, not one
 * screen's — and because the failure contract has to stay the one every
 * `handleError` assumes: this goes through the same `request()` as `api()` and
 * `apiVoid()`, so it rejects with an `ApiError` and nothing else.
 *
 * `null` when the header is absent, which is what the api says when the page it
 * just answered is the last one. An empty header value is read as absent too:
 * a cursor of zero length is not a position, and treating it as one would be a
 * `Load more` that never disappears.
 */
export type Page<T> = { rows: T[]; nextCursor: string | null };

export async function apiPage<T>(path: string, init?: RequestInit): Promise<Page<T>> {
  const res = await request(path, init);
  const rows = (await res.json()) as T[];
  const cursor = res.headers.get(NEXT_CURSOR_HEADER);
  return { rows, nextCursor: cursor !== null && cursor.length > 0 ? cursor : null };
}

/**
 * A request whose response carries no body.
 *
 * `POST /api/content/:id/opened` answers 204 by design — there is nothing to
 * say back, and nothing for a client to have to parse — and `res.json()` on an
 * empty body throws a raw `SyntaxError`, which is neither an `ApiError` nor
 * anything `errorMessage` can translate. That is a property of the endpoint,
 * not of one call site, so it is handled here rather than by a `.catch(() => {})`
 * wrapped around one caller: the next 204 endpoint gets the same treatment for
 * free instead of rediscovering the same crash.
 */
export async function apiVoid(path: string, init?: RequestInit): Promise<void> {
  await request(path, init);
}
