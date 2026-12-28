import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import {
  instagramGrantSql,
  linkedinGrantSql,
  linkedinPageSql,
  schema,
  withTenantResourceAdmission,
} from "@pubrick/db";
import { getPublisher, getStagedPublisher, type VerifyResult } from "@pubrick/integrations";
import {
  type ChannelCreate,
  type ChannelUpdate,
  channelHealthState,
  decryptJson,
  encryptJson,
  isManagedOAuthPlatform,
  isManualPlatform,
  isOutstandingAdaptation,
  isUnreadableCiphertext,
  type LinkedInConnection,
  META_CONNECTION_PROVIDERS,
  RUN_ADMISSION_LOCK_NAMESPACE,
  rewrapJson,
  UNREADABLE_CREDENTIALS_MESSAGE,
} from "@pubrick/shared";
import { and, eq, inArray, sql } from "drizzle-orm";
import { badRequest, conflict, notFound } from "../api-error";
import { db } from "../db";
import { env, linkedinApplication, metaApplications } from "../env";
import { assertSessionCurrent } from "../inbox/inbox-authority";
import { commentsGrant } from "../inbox/instagram-inbox.repository";
import { holdOrganization } from "../organization-lock";
import { QueueService } from "../queue/queue.service";
import { tenantQuotaMode, withQuotaErrors } from "../tenant-quota";
import { authorizeLinkedinManager } from "./linkedin-connections.repository";
import { authorizeMetaManager } from "./meta-connections.repository";

// Explicit allowlist: `credentialsEncrypted` is a column on this table, and a
// bare `select()` anywhere below would ship it. Nothing here is a secret, and
// nothing added here may be.
const PUBLIC_COLUMNS = {
  id: schema.channels.id,
  brandId: schema.channels.brandId,
  platform: schema.channels.platform,
  name: schema.channels.name,
  connectionTarget: schema.channels.connectionTarget,
  connection: sql<LinkedInConnection | null>`case when ${schema.channels.platform} in ('linkedin','threads','instagram_native','facebook_page') then json_build_object(
    'state', case when ${schema.channels.credentialsEncrypted} is null then 'disconnected'
      when ${schema.channels.platform} <> 'linkedin' and ${schema.channels.connectionApplicationId} is distinct from
        case ${schema.channels.platform} when 'threads' then ${metaApplications.threads?.clientId ?? ""}
          when 'instagram_native' then ${metaApplications.instagram_native?.clientId ?? ""}
          when 'facebook_page' then ${metaApplications.facebook_page?.clientId ?? ""} else '' end then 'reconnect'
      when ${schema.channels.connectionExpiresAt} is null then 'reconnect'
      when ${schema.channels.connectionExpiresAt} <= clock_timestamp() then 'expired'
      when ${schema.channels.healthOk} = false then 'reconnect' else 'connected' end,
    'generation', ${schema.channels.connectionGeneration}, 'account', ${schema.channels.connectionAccount},
    'scopes', ${schema.channels.connectionScopes}, 'expiresAt', ${schema.channels.connectionExpiresAt},
    'connectedAt', ${schema.channels.connectionConnectedAt}, 'disconnectedAt', ${schema.channels.connectionDisconnectedAt}
  ) else null end`,
  metricsAutoRefresh: schema.channels.metricsAutoRefresh,
  instagramActionsEnabled: schema.channels.instagramActionsEnabled,
  linkedinInsightsEnabled: schema.channels.linkedinInsightsEnabled,
  createdAt: schema.channels.createdAt,
  /**
   * Returned because it is the only thing that answers "when was this
   * channel's token last rotated?" — `update` below is the only writer that
   * moves it after creation.
   */
  updatedAt: schema.channels.updatedAt,
};

/**
 * `isOutstandingAdaptation` (`@pubrick/shared`) is applied in memory rather than
 * as a `WHERE` clause, because the lock set and the cancel set are no longer the
 * same set: the delete locks EVERY adaptation its cascade will destroy
 * (`docs/lock-order.md`), and only the outstanding ones have a job to cancel.
 *
 * The set is the same one `ContentRepository.reject` cancels and the worker
 * claims from, which is why it is imported rather than restated: `scheduled` is
 * a job waiting on `startAfter`, `queued` is one waiting for a worker, and
 * `publishing` is one mid-attempt whose transient-retry chain is still live.
 * `pending` and `failed` have no job; `published` is history.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function credentialTarget(platform: string, credentials: Record<string, string>): string | null {
  const publisher = getPublisher(platform);
  if (!publisher?.credentialTarget) return null;
  const parsed = publisher.credentialsSchema.safeParse(credentials);
  if (!parsed.success)
    throw badRequest("invalid_request", "Required connection fields are invalid");
  try {
    return publisher.credentialTarget(parsed.data);
  } catch {
    throw badRequest("invalid_request", "The connection destination is invalid");
  }
}

function openCredentialSnapshot(stored: string | null): Record<string, string> {
  if (stored === null)
    throw conflict(
      "unreadable_credentials",
      "This channel has no automatic publishing credentials",
    );
  try {
    return decryptJson(stored, env.APP_ENCRYPTION_KEY);
  } catch (error) {
    if (!isUnreadableCiphertext(error)) throw error;
    throw conflict("unreadable_credentials", UNREADABLE_CREDENTIALS_MESSAGE);
  }
}

@Injectable()
export class ChannelsRepository {
  private readonly logger = new Logger(ChannelsRepository.name);

  constructor(private readonly queue: QueueService) {}

  list(orgId: string, brandId?: string, visibleBrandIds: string[] | null = null) {
    const where = and(
      eq(schema.channels.orgId, orgId),
      brandId ? eq(schema.channels.brandId, brandId) : undefined,
      visibleBrandIds === null ? undefined : inArray(schema.channels.brandId, visibleBrandIds),
    );
    return db
      .select({
        ...PUBLIC_COLUMNS,
        healthOk: schema.channels.healthOk,
        healthCheckedAt: schema.channels.healthCheckedAt,
        scheduledCount: sql<number>`(
          select count(*)::integer from adaptations a
          where a.org_id = channels.org_id and a.channel_id = channels.id
            and a.status = 'scheduled'
        )`.mapWith(Number),
      })
      .from(schema.channels)
      .where(where)
      .then((rows) => {
        const now = Date.now();
        return rows.map(({ healthOk, healthCheckedAt, ...row }) => ({
          ...row,
          health: {
            state: channelHealthState(healthOk, healthCheckedAt, now),
            checkedAt: healthCheckedAt,
          },
        }));
      });
  }

  /**
   * Creates a channel — and refuses one for a platform Pubrick cannot deliver to.
   *
   * The refusal is the point of this method, not a validation nicety. Without
   * it a channel could be created for any of the eight names in `PLATFORM_IDS`,
   * its credentials would be encrypted and stored, the generation pipeline
   * would then spend the org's own API budget adapting every post for it, and
   * approval would fail permanently with "no adapter for platform X". The money
   * is spent before anything can notice; the connection test says so only if
   * somebody presses it.
   *
   * `getPublisher` — the registry itself — is what decides, rather than a list
   * of supported platforms maintained beside it. A self-hoster who adds an
   * adapter gets the endpoint that accepts it in the same commit, and this
   * cannot go stale against the publisher a post is eventually handed to,
   * because it is the same lookup `PublishService` makes.
   *
   * 400, not 404: the platform is a real name this product knows and intends to
   * support, and the caller's request is well-formed. What it is not is
   * something that can be published to yet, which is what the message says.
   *
   * Checked BEFORE the brand lookup would matter and before anything is
   * written, so a refused create leaves no row and no ciphertext behind.
   */
  async create(orgId: string, data: ChannelCreate) {
    if (
      META_CONNECTION_PROVIDERS.includes(
        data.platform as (typeof META_CONNECTION_PROVIDERS)[number],
      )
    )
      throw badRequest(
        "meta_oauth_required",
        "Native Meta channels must be connected through OAuth",
      );
    if (data.platform === "linkedin")
      throw badRequest(
        "linkedin_oauth_required",
        "LinkedIn channels must be connected through OAuth",
      );
    if (!getPublisher(data.platform) && !isManualPlatform(data.platform)) {
      throw new BadRequestException(
        `Pubrick cannot publish to ${data.platform} yet, so a channel for it would never deliver a post`,
      );
    }
    let credentialsEncrypted: string | null = null;
    let connectionTarget: string | null = null;
    if (!isManualPlatform(data.platform)) {
      if (!data.credentials) {
        throw new BadRequestException("Automatic channels require credentials");
      }
      credentialsEncrypted = encryptJson(data.credentials, env.APP_ENCRYPTION_KEY);
      connectionTarget = credentialTarget(data.platform, data.credentials);
    }
    return withQuotaErrors(() =>
      withTenantResourceAdmission(
        orgId,
        db,
        tenantQuotaMode(),
        { resource: "channels", additional: 1 },
        async (tx) => {
          const brand = await tx
            .select({ id: schema.brands.id })
            .from(schema.brands)
            .where(and(eq(schema.brands.orgId, orgId), eq(schema.brands.id, data.brandId)))
            .limit(1);
          if (brand.length === 0) throw notFound("brand_not_found", "Brand not found");
          const rows = await tx
            .insert(schema.channels)
            .values({
              orgId,
              brandId: data.brandId,
              platform: data.platform,
              name: data.name,
              credentialsEncrypted,
              connectionTarget,
            })
            .returning(PUBLIC_COLUMNS);
          return rows[0];
        },
      ),
    );
  }

  /**
   * Renames a channel and/or REPLACES its credentials — the endpoint that makes
   * rotating a revoked token something other than a delete.
   *
   * Until this existed, a Telegram bot token that had been revoked could only be
   * replaced by deleting the channel and creating it again, and that delete
   * cascaded every adaptation (scheduled posts included) and, before migration
   * 0011, every `publications` row with them. Rotation destroyed the history of
   * everything published with the old token. Now it is an UPDATE of one column.
   *
   * The new bag goes through `encryptJson` with the same key and the same
   * validated shape the create path uses — `channelUpdateSchema` shares
   * `credentialsBag` with `channelCreateSchema`, so the two cannot drift into
   * accepting different things to encrypt. The ciphertext is written and never
   * read back: the returned row is `PUBLIC_COLUMNS`, which does not contain
   * `credentialsEncrypted`, and no endpoint on this controller does.
   *
   * NO JOB IS CANCELLED HERE, deliberately — this is the one mutation of a
   * channel that outstanding work should survive. The publish worker loads
   * credentials at SEND time (`PublishRepository.credentials`, called inside the
   * handler after it claims the send) and the job payload is `{ adaptationId,
   * orgId }` with no credential material in it, so a post scheduled for next
   * week goes out with whatever token this endpoint last wrote. That is the
   * behaviour a rotation wants: the queued work is not stale, the token it was
   * enqueued with was.
   *
   * A no-op PATCH is impossible by construction: `channelUpdateSchema` refuses
   * a body with neither field, so `set()` below always has something to write
   * and `updated_at` always moves.
   */
  async update(orgId: string, id: string, data: ChannelUpdate) {
    return db.transaction(async (tx) => {
      if (
        data.instagramActionsEnabled !== undefined ||
        data.metricsAutoRefresh !== undefined ||
        data.linkedinInsightsEnabled !== undefined
      ) {
        const [account] = await tx
          .select({ brandId: schema.channels.brandId, platform: schema.channels.platform })
          .from(schema.channels)
          .where(
            and(
              eq(schema.channels.id, id),
              eq(schema.channels.orgId, orgId),
              inArray(schema.channels.platform, ["instagram_native", "linkedin"]),
            ),
          );
        if (account) {
          await tx.execute(
            sql`select pg_advisory_xact_lock(${RUN_ADMISSION_LOCK_NAMESPACE}, hashtext(${orgId}))`,
          );
          await holdOrganization(tx, orgId);
          if (account.platform === "linkedin")
            await authorizeLinkedinManager(tx, orgId, account.brandId);
          else await authorizeMetaManager(tx, orgId, account.brandId);
        }
      }
      // No adaptation write follows: NO KEY UPDATE stays compatible with
      // publication FK checks while serializing credential rotations.
      const [channel] = await tx
        .select({
          platform: schema.channels.platform,
          connectionTarget: schema.channels.connectionTarget,
          linkedinPage: linkedinPageSql(),
          linkedinGrant: linkedinGrantSql(Boolean(linkedinApplication), undefined, false),
          enabled: schema.channels.linkedinInsightsEnabled,
          instagramComments: commentsGrant(),
          account: schema.channels.connectionAccount,
          generation: schema.channels.connectionGeneration,
          insights: instagramGrantSql(metaApplications.instagram_native?.clientId),
        })
        .from(schema.channels)
        .where(and(eq(schema.channels.orgId, orgId), eq(schema.channels.id, id)))
        .for("no key update");
      if (!channel) throw notFound("channel_not_found", "Channel not found");
      if (data.credentials !== undefined && isManualPlatform(channel.platform))
        throw new BadRequestException("Manual channels do not use credentials");
      if (data.credentials !== undefined && isManagedOAuthPlatform(channel.platform))
        throw conflict(
          channel.platform === "linkedin" ? "linkedin_oauth_required" : "meta_oauth_required",
          "Reconnect this account through authorization; tokens cannot be pasted",
        );
      if (data.instagramActionsEnabled !== undefined) {
        if (channel.platform !== "instagram_native")
          throw badRequest("invalid_request", "Instagram account required");
        if (channel.generation !== data.expectedGeneration)
          throw conflict("inbox_snapshot_changed", "Reload the reconnected channel");
        if (data.instagramActionsEnabled && (!channel.instagramComments || !channel.account))
          throw conflict("inbox_instagram_access", "Reconnect with comment access first");
      }
      if (data.linkedinInsightsEnabled !== undefined && !channel.linkedinPage)
        throw badRequest("invalid_request", "LinkedIn analytics require a company Page");
      if (data.linkedinInsightsEnabled && !channel.linkedinGrant)
        throw conflict("linkedin_reconnect_required", "Reconnect this LinkedIn Page first");
      const linkedinAccess =
        channel.linkedinGrant && (data.linkedinInsightsEnabled ?? channel.enabled);
      if (
        data.metricsAutoRefresh === true &&
        channel.platform !== "vk" &&
        !channel.insights &&
        !linkedinAccess
      )
        throw new BadRequestException(
          "Automatic metrics require a supported channel and permission",
        );
      if (data.credentials !== undefined) {
        const nextTarget = credentialTarget(channel.platform, data.credentials);
        if (nextTarget !== null && nextTarget !== channel.connectionTarget)
          throw conflict(
            "channel_target_changed",
            "A different destination needs a new channel; credential rotation preserves this target",
          );
      }
      const [updated] = await tx
        .update(schema.channels)
        .set({
          ...(data.name === undefined ? {} : { name: data.name }),
          instagramActionsEnabled: data.instagramActionsEnabled,
          ...(data.linkedinInsightsEnabled === undefined
            ? {}
            : {
                linkedinInsightsEnabled: data.linkedinInsightsEnabled,
                ...(!data.linkedinInsightsEnabled && { metricsAutoRefresh: false }),
              }),
          ...(data.metricsAutoRefresh === undefined
            ? {}
            : { metricsAutoRefresh: data.metricsAutoRefresh }),
          ...(data.credentials === undefined
            ? {}
            : {
                credentialsEncrypted: encryptJson(data.credentials, env.APP_ENCRYPTION_KEY),
                healthOk: null,
                healthCheckedAt: null,
              }),
        })
        .where(and(eq(schema.channels.orgId, orgId), eq(schema.channels.id, id)))
        .returning(PUBLIC_COLUMNS);
      if (!updated) throw notFound("channel_not_found", "Channel not found");
      if (data.instagramActionsEnabled !== undefined) await assertSessionCurrent(tx);
      return updated;
    });
  }

  /**
   * Deletes a channel AND cancels the publish jobs of everything it still had
   * outstanding, in one transaction.
   *
   * The delete on its own was never the whole act. `adaptations.channel_id`
   * cascades, so the rows vanished while their pg-boss jobs stayed alive: a post
   * scheduled for next Tuesday sat in the queue as a live job until it fired,
   * loaded nothing and returned. Harmless in outcome and dishonest as a record —
   * the queue said work was pending for a channel that had not existed for days,
   * and any operator reading it was reading a lie.
   *
   * `attempt_count` is advanced for each cancelled job even though the row is
   * about to be deleted by the cascade a statement later. A cancelled pg-boss
   * job keeps its id, and `publishJobId` derives that id from `(adaptationId,
   * attemptCount)` — so "cancel and bump" is the contract every canceller in
   * this codebase keeps, and this one keeps it unconditionally rather than
   * reasoning that its own rows happen not to need it. The whole direction of
   * this change is that a delete destroys less than it used to; a caller that
   * cancels without bumping is one schema change away from a silent
   * "already queued" stall that nothing would explain.
   *
   * LOCK ORDER: **`adaptations` (ascending id) BEFORE `channels`** — the
   * product's one order, written down in `docs/lock-order.md`.
   *
   * It used to be the other way round, justified against `ContentRepository.create`
   * alone, and that inverted it against the publish worker: the worker's terminal
   * write takes the adaptation with an `UPDATE` and then takes `FOR KEY SHARE` on
   * THIS channel, for the foreign key of the `publications` row it inserts for the
   * attempt's outcome. Channel-then-adaptations against adaptations-then-channel,
   * with `FOR UPDATE` conflicting with `FOR KEY SHARE`, is a cycle — measured, not
   * reasoned about: this endpoint returned `40P01` while a worker was ending a
   * retry chain on one of the adaptations about to be cascaded away. The insert
   * branch it needs is the ORDINARY end of such a chain, because every transient
   * failure releases the claim, so the terminal write finds nothing to update.
   *
   * EVERY adaptation of the channel is locked, not just the outstanding ones. The
   * cascade destroys all of them, and `docs/lock-order.md` states the rule as
   * "lock everything the cascade will reach, in the canonical order, before you
   * issue the delete": the brand delete's identical bug was reproduced through
   * exactly the rows its outstanding-only filter left out. The cancel loop below
   * still only acts on the outstanding ones.
   *
   * The channel's own lock is taken by the DELETE itself, last, and the 404 is
   * read off its `RETURNING` rather than from a `SELECT ... FOR UPDATE` — one
   * statement that both locks and reports, so a channel another request deleted
   * in the meantime is a 404 here rather than a `{deleted: true}` about nothing.
   *
   * What this costs is in `docs/lock-order.md` under "the price of the order":
   * the channel lock is no longer held while the adaptations are read, so a
   * content item created AND approved inside the tail of this transaction can
   * leave a job behind. Unavoidable — the only lock mode that blocks that create
   * is the one the worker needs — and it costs a job that wakes, finds no row and
   * returns, never a lost or duplicated post.
   *
   * What survives: the `publications` rows. Migration 0011 relaxed both of their
   * foreign keys to `SET NULL` and stamps the channel's name and platform onto
   * them as the row goes, so the receipt for every post that ever went out here
   * — external id, link, time — outlives the channel it went to.
   */
  async delete(orgId: string, id: string) {
    const mode = tenantQuotaMode();
    await db.transaction(async (tx) => {
      if (mode.mode === "hosted")
        await tx.execute(
          sql`select pg_advisory_xact_lock(${RUN_ADMISSION_LOCK_NAMESPACE}, hashtext(${orgId}))`,
        );
      await this.requireChannel(tx, orgId, id);
      const doomed = await tx
        .select({
          id: schema.adaptations.id,
          status: schema.adaptations.status,
          attemptCount: schema.adaptations.attemptCount,
        })
        .from(schema.adaptations)
        .where(and(eq(schema.adaptations.orgId, orgId), eq(schema.adaptations.channelId, id)))
        .orderBy(schema.adaptations.id)
        .for("update");

      for (const adaptation of doomed) {
        if (!isOutstandingAdaptation(adaptation.status)) continue;
        await this.queue.cancelPublish(tx, adaptation.id, orgId);
        await tx
          .update(schema.adaptations)
          .set({ attemptCount: adaptation.attemptCount + 1 })
          .where(
            and(eq(schema.adaptations.orgId, orgId), eq(schema.adaptations.id, adaptation.id)),
          );
      }

      const deleted = await tx
        .delete(schema.channels)
        .where(and(eq(schema.channels.orgId, orgId), eq(schema.channels.id, id)))
        .returning({ id: schema.channels.id });
      if (deleted.length === 0) throw notFound("channel_not_found", "Channel not found");
    });
    return { deleted: true };
  }

  /**
   * 404s a channel that is not this org's, WITHOUT locking it.
   *
   * Unlocked deliberately: the channel's row lock belongs after the adaptations
   * (`docs/lock-order.md`), and taking it here to answer a 404 is precisely the
   * inversion that deadlocked against the worker. This read is the cheap 404 for
   * the ordinary case; the authoritative one is the DELETE's `RETURNING`.
   */
  private async requireChannel(tx: Tx, orgId: string, id: string): Promise<void> {
    const rows = await tx
      .select({ id: schema.channels.id })
      .from(schema.channels)
      .where(and(eq(schema.channels.orgId, orgId), eq(schema.channels.id, id)))
      .limit(1);
    if (rows.length === 0) throw notFound("channel_not_found", "Channel not found");
  }

  /**
   * Internal use only (publishers). Never expose through a controller.
   *
   * The decrypt is the api's one reader of this column, so it is also where the
   * one event — a blob no configured key can open — becomes an answer. It used
   * to become nothing at all: `decryptJson` threw out of here, `verify` called
   * it OUTSIDE its own try, and Nest turned node's
   * "Unsupported state or unable to authenticate data" into a 500 with a crypto
   * stack trace in the server log, on a screen that went on listing the channel
   * as if it were fine.
   *
   * `isUnreadableCiphertext`, not a bare `catch`: a catch-all here would report
   * a genuine bug in this method as a verdict about the user's credentials,
   * which is the mirror image of the defect it replaces. Anything that is not
   * the one event is rethrown untouched and is still a 500, because it still is
   * one.
   */
  async getDecryptedCredentials(orgId: string, id: string): Promise<Record<string, string>> {
    const rows = await db
      .select({ credentialsEncrypted: schema.channels.credentialsEncrypted })
      .from(schema.channels)
      .where(and(eq(schema.channels.orgId, orgId), eq(schema.channels.id, id)))
      .limit(1);
    const row = rows[0];
    if (!row) throw notFound("channel_not_found", "Channel not found");
    const credentials = openCredentialSnapshot(row.credentialsEncrypted);

    // openCredentialSnapshot throws for a missing ciphertext.
    await this.rewrapIfStale(orgId, id, row.credentialsEncrypted as string);
    return credentials;
  }

  /**
   * Move one channel's credentials onto the ring's ACTIVE key, if they are not
   * already on it.
   *
   * This is the rotation story's second half, and it is deliberately here — on
   * the read a person triggers when they are already asking about this
   * channel's credentials — rather than in a migration that must run before the
   * new key works. Nothing has to be rewritten for a rotation to be safe: the
   * old key stays in the ring and every row is readable throughout. This just
   * empties the old key out over time, so "can I drop the previous key yet?"
   * eventually becomes yes.
   *
   * `rewrapJson` answers `null` — no write at all — by comparing the envelope's
   * key id to the active key's, without decrypting. So the ordinary case, every
   * row already on the active key, costs one string comparison. A stale row
   * costs a second decrypt, once, ever.
   *
   * TWO THINGS THIS GUARDS.
   *
   * The `credentials_encrypted = <the blob we read>` predicate is not
   * decoration: `update()` can install a NEW token between the SELECT above and
   * this statement, and a rewrap of the OLD blob written over it would silently
   * restore a revoked token — losing a rotation the user performed, in the name
   * of a rotation they did not. Matching on the value we actually decrypted
   * makes that write a no-op instead.
   *
   * `updated_at` is pinned to its own value rather than left to drizzle's
   * `$onUpdate`. The column is documented on `PUBLIC_COLUMNS` as the answer to
   * "when was this channel's token last rotated?", and re-encrypting the SAME
   * token under a new key is not that. An explicit value in `set()` wins over
   * `$onUpdateFn` in drizzle's `buildUpdateSet` (pg-core/dialect.js:100-109),
   * which is what makes this possible at all.
   *
   * Best effort by construction. A failed rewrap leaves a readable row on an
   * older key — exactly the state it was already in — so it must never turn a
   * successful connection test into an error.
   *
   * UNDER A SINGLE KEY THIS WRITES NOTHING. `rewrapJson` answers `null` for a
   * legacy blob when the ring has one member: there is no key to move it off,
   * and re-sealing it would only change its format — into one a worker still on
   * the previous build cannot read, which turned a routine Test press during a
   * rolling deploy into a channel whose posts failed permanently until the
   * worker caught up. Rows change shape only once a rotation has begun.
   */
  private async rewrapIfStale(orgId: string, id: string, stored: string): Promise<string> {
    try {
      const rewrapped = rewrapJson(stored, env.APP_ENCRYPTION_KEY);
      if (rewrapped === null) return stored;
      const rows = await db
        .update(schema.channels)
        .set({ credentialsEncrypted: rewrapped, updatedAt: sql`updated_at` })
        .where(
          and(
            eq(schema.channels.orgId, orgId),
            eq(schema.channels.id, id),
            eq(schema.channels.credentialsEncrypted, stored),
          ),
        )
        .returning({ ciphertext: schema.channels.credentialsEncrypted });
      return rows[0]?.ciphertext ?? stored;
    } catch {
      this.logger.warn(
        `Could not move channel ${id} onto the active encryption key; it stays readable on an ` +
          `older one. orgId=${orgId}`,
      );
      return stored;
    }
  }

  /** Advisory cache: a slow answer cannot overwrite rotated credentials, and a
   * cache write failure cannot turn a valid manual Test response into a 500. */
  private async saveHealth(
    orgId: string,
    id: string,
    credentialsEncrypted: string | null,
    ok: boolean | null,
  ): Promise<void> {
    if (credentialsEncrypted === null) return;
    try {
      await db
        .update(schema.channels)
        .set({ healthOk: ok, healthCheckedAt: new Date(), updatedAt: sql`updated_at` })
        .where(
          and(
            eq(schema.channels.orgId, orgId),
            eq(schema.channels.id, id),
            eq(schema.channels.credentialsEncrypted, credentialsEncrypted),
          ),
        );
    } catch {
      // Database driver errors may contain SQL parameters, including ciphertext.
      this.logger.warn(`Could not cache connection check for channel ${id}; orgId=${orgId}`);
    }
  }

  /**
   * Verifies stored credentials against the platform. Never returns them.
   *
   * Two kinds of "no" leave this method, and they are different kinds on
   * purpose. A `VerifyResult` with `ok: false` is a verdict ABOUT THE PLATFORM
   * — the token is wrong, the bot is not an admin, the adapter misbehaved —
   * and its `reason` is free English prose, which is all a platform's answer
   * can ever be. A blob that will not decrypt is not that: no publisher is
   * consulted, nothing is asked of Telegram, and the answer is the same
   * whatever the platform would have said. It leaves as a coded 409 through
   * `openCredentialSnapshot`, which is the shape the web can render in four
   * languages.
   */
  async verify(orgId: string, id: string): Promise<VerifyResult> {
    const rows = await db
      .select({
        platform: schema.channels.platform,
        credentialsEncrypted: schema.channels.credentialsEncrypted,
        connectionTarget: schema.channels.connectionTarget,
        connectionExpiresAt: schema.channels.connectionExpiresAt,
        connectionApplicationId: schema.channels.connectionApplicationId,
        connectionLive: sql<boolean>`coalesce(${schema.channels.connectionExpiresAt} > clock_timestamp(), false)`,
      })
      .from(schema.channels)
      .where(and(eq(schema.channels.orgId, orgId), eq(schema.channels.id, id)))
      .limit(1);
    const channel = rows[0];
    if (!channel) throw notFound("channel_not_found", "Channel not found");

    if (isManualPlatform(channel.platform)) {
      return {
        ok: false,
        reason: "Manual channels are prepared in Pubrick and published by a person",
      };
    }
    if (
      isManagedOAuthPlatform(channel.platform) &&
      (!channel.credentialsEncrypted || !channel.connectionLive)
    )
      throw conflict(
        channel.platform === "linkedin" ? "linkedin_reconnect_required" : "meta_reconnect_required",
        "Reconnect this account before checking or publishing",
      );

    const metaProvider = META_CONNECTION_PROVIDERS.find(
      (provider) => provider === channel.platform,
    );
    if (
      metaProvider &&
      (!metaApplications[metaProvider] ||
        channel.connectionApplicationId !== metaApplications[metaProvider]?.clientId)
    )
      throw conflict("meta_reconnect_required", "Reconnect using the current server application");

    const publisher = getPublisher(channel.platform) ?? getStagedPublisher(channel.platform);
    if (!publisher) {
      await this.saveHealth(orgId, id, channel.credentialsEncrypted, false);
      return { ok: false, reason: `No adapter for platform ${channel.platform} yet` };
    }

    // Verify one captured credential generation, not a second unrelated read.
    const credentials = openCredentialSnapshot(channel.credentialsEncrypted);
    const checkedCiphertext = await this.rewrapIfStale(
      orgId,
      id,
      channel.credentialsEncrypted as string,
    );
    const nativeCurrent = async () => {
      if (!metaProvider) return true;
      const [current] = await db
        .select({ id: schema.channels.id })
        .from(schema.channels)
        .where(
          and(
            eq(schema.channels.orgId, orgId),
            eq(schema.channels.id, id),
            eq(schema.channels.credentialsEncrypted, checkedCiphertext),
            eq(schema.channels.connectionTarget, channel.connectionTarget ?? ""),
            eq(
              schema.channels.connectionApplicationId,
              metaApplications[metaProvider]?.clientId ?? "",
            ),
            sql`${schema.channels.connectionExpiresAt} > clock_timestamp()`,
          ),
        )
        .limit(1);
      return !!current;
    };
    if (!(await nativeCurrent()))
      throw conflict("meta_connection_changed", "This connection changed; reload before checking");
    const parsed = publisher.credentialsSchema.safeParse(credentials);
    if (!parsed.success) {
      await this.saveHealth(orgId, id, checkedCiphertext, false);
      return { ok: false, reason: "Stored credentials are missing required fields" };
    }
    if (publisher.credentialTarget) {
      let target: string | null = null;
      try {
        target = publisher.credentialTarget(parsed.data);
      } catch {
        // A malformed destination must not reach the provider.
      }
      if (!target || target !== channel.connectionTarget) {
        await this.saveHealth(orgId, id, checkedCiphertext, false);
        return { ok: false, reason: "Stored credentials do not match this channel's destination" };
      }
    }

    // Defense in depth: a failed connection test is a result, never a 5xx.
    // The adapter (e.g. `telegramPublisher.verify`) is expected to classify
    // every failure itself and never throw, but this endpoint is the first
    // live caller of `publisher.verify()` for any given platform, so an
    // adapter bug or an unanticipated response shape must not escape as a
    // raw exception and become an HTTP 500 here.
    let result: VerifyResult;
    try {
      const baseUrl =
        channel.platform === "vk"
          ? env.VK_API_BASE_URL
          : channel.platform === "max"
            ? env.MAX_API_BASE_URL
            : channel.platform === "telegram"
              ? env.TELEGRAM_API_BASE_URL
              : undefined;
      result = await publisher.verify(parsed.data, {
        baseUrl,
        ...(channel.platform === "linkedin" ? { linkedin: linkedinApplication } : {}),
        ...(channel.platform === "facebook_page"
          ? { facebookPage: metaApplications.facebook_page }
          : {}),
        ...(channel.platform === "threads" ? { threads: metaApplications.threads } : {}),
      });
    } catch {
      result = { ok: false, reason: "Connection test failed unexpectedly", indeterminate: true };
    }
    if (!(await nativeCurrent()))
      throw conflict(
        "meta_connection_changed",
        "This connection changed during verification; reload",
      );
    await this.saveHealth(
      orgId,
      id,
      checkedCiphertext,
      result.ok ? true : result.indeterminate ? null : false,
    );
    // The endpoint's existing contract remains {ok, reason}; the extra bit is
    // only for cache semantics, never a claim a browser has to interpret.
    return result.ok ? result : { ok: false, reason: result.reason };
  }
}
