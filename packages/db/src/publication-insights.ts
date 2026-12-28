import { and, eq, type SQLWrapper, sql } from "drizzle-orm";
import type { createDb } from "./client.js";
import { instagramGrantSql, instagramReceiptSql } from "./instagram-insights.js";
import { publicationMetrics as metrics } from "./schema/publication-metrics.js";

const channel = sql.identifier("channels");
const publication = sql.identifier("publications");

export function linkedinPageSql(c: SQLWrapper = channel) {
  return sql<boolean>`coalesce(${c}.platform='linkedin' and ${c}.connection_target ~ '^urn:li:organization:[1-9][0-9]{0,30}$', false)`;
}

/** LinkedIn requires the existing Page admin grant plus a successful live role check. */
export function linkedinGrantSql(
  configured: boolean,
  c: SQLWrapper = channel,
  requireOptIn = true,
) {
  return sql<boolean>`coalesce(${configured} and ${linkedinPageSql(c)}
    and (${!requireOptIn} or ${c}.linkedin_insights_enabled)
    and ${c}.connection_expires_at > clock_timestamp()
    and ${c}.credentials_encrypted is not null and ${c}.health_ok is not false
    and 'rw_organization_admin' = any(regexp_split_to_array(${c}.connection_scopes, '[,[:space:]]+')),false)`;
}

/** A delivery recorded by the publisher, never a manually asserted URL or aggregate. */
export function linkedinReceiptSql(p: SQLWrapper = publication, c: SQLWrapper = channel) {
  return sql<boolean>`coalesce(${linkedinPageSql(c)} and ${p}.status='published' and ${p}.asserted_at is null
    and ${p}.created_at > now() - interval '12 months'
    and ${p}.external_id ~ '^urn:li:(share|ugcPost):[1-9][0-9]{0,30}$'
    and exists(select 1 from adaptations a join content_items i on i.org_id=a.org_id and i.id=a.content_item_id
      where a.org_id=${p}.org_id and a.id=${p}.adaptation_id and a.channel_id=${c}.id and i.brand_id=${c}.brand_id), false)`;
}

type Db = ReturnType<typeof createDb>["db"];
type Counters = { impressions?: number | null } & Pick<
  typeof metrics.$inferSelect,
  "views" | "likes" | "comments" | "shares"
>;
type Destination = { target: string; mediaId: string; generation: number; encrypted: string };
type Input = {
  orgId: string;
  brandId: string;
  channelId: string;
  publicationId: string;
  automatic: boolean;
  applicationId: string | undefined;
  platform: "linkedin" | "instagram_native";
};
function destination(input: Input) {
  const c = sql.identifier("c");
  const p = sql.identifier("p");
  const permission =
    input.platform === "linkedin"
      ? sql`${linkedinGrantSql(Boolean(input.applicationId), c)} and ${linkedinReceiptSql(p, c)}`
      : sql`${instagramGrantSql(input.applicationId, c)} and ${instagramReceiptSql(p, c)} is not null`;
  return sql`select c.connection_generation as generation,c.connection_target as target,
      c.credentials_encrypted as encrypted,p.external_id as "mediaId"
    from publications p join channels c on c.id=p.channel_id and c.org_id=p.org_id
    where p.org_id=${input.orgId} and p.id=${input.publicationId} and c.brand_id=${input.brandId}
      and c.id=${input.channelId} and (${!input.automatic} or (c.metrics_auto_refresh and p.created_at > now()-interval '90 days'))
      and ${permission}`;
}

/** Recheck the scan window at claim time in case a queued job was delayed. Never hold a transaction across HTTP. */
export async function collectPublicationInsights(
  db: Db,
  input: Input,
  read: (destination: Destination) => Promise<Counters | null>,
) {
  const { orgId, publicationId } = input;
  const [claim] = (
    await db.execute<{ stamp: string }>(sql`
    insert into publication_metrics (org_id,publication_id,status)
    select ${orgId},${publicationId},'refreshing' where exists(${destination(input)})
    on conflict (publication_id) do update set status='refreshing',checked_at=clock_timestamp()
      where publication_metrics.org_id=${orgId} and publication_metrics.checked_at < now() -
        case when not ${input.automatic} then interval '15 minutes'
          when publication_metrics.status='available' then interval '24 hours'
          else interval '1 hour' end
    returning checked_at::text as stamp`)
  ).rows;
  if (!claim)
    return (await db.execute(destination(input))).rows.length ? "cooldown" : "unavailable";
  const [saved] = (await db.execute<Destination>(destination(input))).rows;
  let counters: Counters | null = null;
  let status: "available" | "unavailable" | "error" = "unavailable";
  if (saved) {
    try {
      counters = await read(saved);
      if (counters && Object.values(counters).some((value) => value !== null)) status = "available";
    } catch {
      status = "error";
    }
  }
  const ownsClaim = and(
    eq(metrics.orgId, orgId),
    eq(metrics.publicationId, publicationId),
    eq(metrics.status, "refreshing"),
    sql`${metrics.checkedAt}=${claim.stamp}::timestamptz`,
  );
  if (saved) {
    const [result] = await db
      .update(metrics)
      .set({
        status,
        impressions: counters?.impressions ?? null,
        views: counters?.views ?? null,
        likes: counters?.likes ?? null,
        comments: counters?.comments ?? null,
        shares: counters?.shares ?? null,
      })
      .where(
        and(
          ownsClaim,
          sql`exists(select 1 from (${destination(input)}) current_destination
        where generation=${saved.generation} and target=${saved.target} and "mediaId"=${saved.mediaId})`,
        ),
      )
      .returning({
        status: metrics.status,
        checkedAt: metrics.checkedAt,
        impressions: metrics.impressions,
        views: metrics.views,
        likes: metrics.likes,
        comments: metrics.comments,
        shares: metrics.shares,
      });
    if (result) return result;
  }
  // An opt-out, disconnect or changed receipt during collection invalidates this response.
  await db
    .update(metrics)
    .set({
      status: "unavailable",
      impressions: null,
      views: null,
      likes: null,
      comments: null,
      shares: null,
    })
    .where(ownsClaim);
  return "unavailable";
}
