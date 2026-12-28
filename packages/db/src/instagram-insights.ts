import { INSTAGRAM_INSIGHTS_SCOPE, type InstagramResultFormat } from "@pubrick/shared";
import { and, eq, type SQLWrapper, sql } from "drizzle-orm";
import type { createDb } from "./client.js";
import { publicationMetrics as metrics } from "./schema/publication-metrics.js";

const channel = sql.identifier("channels");
const publication = sql.identifier("publications");

/** A saved grant is necessary. A successful response is still required for every observation. */
export function instagramGrantSql(applicationId: string | undefined, c: SQLWrapper = channel) {
  return sql<boolean>`coalesce(${c}.platform='instagram_native'
    and ${c}.connection_application_id = ${applicationId ?? ""}
    and ${c}.connection_expires_at > clock_timestamp()
    and ${c}.credentials_encrypted is not null and ${c}.health_ok is not false
    and ${INSTAGRAM_INSIGHTS_SCOPE} = any(string_to_array(${c}.connection_scopes,' ')),false)`;
}

/** Keep archived format evidence. Live reads must match the channel, content and attempt. */
export function instagramReceiptSql(p: SQLWrapper = publication, c: SQLWrapper = channel) {
  return sql<InstagramResultFormat | null>`case when coalesce(${c}.platform,${p}.channel_platform)='instagram_native'
    and ${p}.status='published' and ${p}.asserted_at is null then (
    select case when count(*)=1 then min(coalesce(s.frozen_input->'instagramPublication'->>'format','photo')) end
    from meta_publication_stages s
    where s.org_id=${p}.org_id and s.brand_id=coalesce(${c}.brand_id,${p}.brand_id)
      and s.platform='instagram_native' and s.phase='published'
      and s.final_publication_id=${p}.id and s.external_id=${p}.external_id and s.attempt=${p}.attempt
      and (${p}.channel_id is null or (
        s.channel_id=${p}.channel_id and s.target=${c}.connection_target and s.adaptation_id=${p}.adaptation_id
        and exists(select 1 from adaptations a join content_items i on i.org_id=a.org_id and i.id=a.content_item_id
          where a.id=s.adaptation_id and a.org_id=s.org_id and a.channel_id=s.channel_id
            and i.id=s.content_item_id and i.brand_id=s.brand_id)
      ))
  ) end`;
}

type Db = ReturnType<typeof createDb>["db"];
type Counters = Pick<typeof metrics.$inferSelect, "views" | "likes" | "comments" | "shares">;
type Destination = { target: string; mediaId: string; generation: number; encrypted: string };
type Input = {
  orgId: string;
  brandId: string;
  channelId: string;
  publicationId: string;
  automatic: boolean;
  applicationId: string | undefined;
};
function destination(input: Input) {
  return sql`select c.connection_generation as generation,c.connection_target as target,
      c.credentials_encrypted as encrypted,p.external_id as "mediaId"
    from publications p join channels c on c.id=p.channel_id and c.org_id=p.org_id
    where p.org_id=${input.orgId} and p.id=${input.publicationId} and c.brand_id=${input.brandId}
      and c.id=${input.channelId} and (${!input.automatic} or (c.metrics_auto_refresh and p.created_at > now()-interval '90 days'))
      and ${instagramGrantSql(input.applicationId, sql.identifier("c"))}
      and ${instagramReceiptSql(sql.identifier("p"), sql.identifier("c"))} is not null`;
}

/** Recheck the scan window at claim time in case a queued job was delayed. Never hold a transaction across HTTP. */
export async function collectInstagramInsights(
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
    .set({ status: "unavailable", views: null, likes: null, comments: null, shares: null })
    .where(ownsClaim);
  return "unavailable";
}
