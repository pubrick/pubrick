import { INSTAGRAM_INSIGHTS_SCOPE, type InstagramResultFormat } from "@pubrick/shared";
import { type SQLWrapper, sql } from "drizzle-orm";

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
