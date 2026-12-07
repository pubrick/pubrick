import { sql } from "drizzle-orm";
import { adaptations, contentItems } from "./schema/content-items.js";

/** Projects are scoped by the live adaptation and its post. The caller joins both tables. */
export function instagramPublicationRevisionMatches() {
  const selection = adaptations.instagramPublication;
  return sql<boolean>`case ${selection}->>'format'
    when 'carousel' then exists (
      select 1 from instagram_carousels p
      where p.org_id = ${adaptations.orgId} and p.brand_id = ${contentItems.brandId}
      and p.content_item_id = ${adaptations.contentItemId}
      and p.revision::text = ${selection}->>'revision' and p.caption = ${adaptations.body})
    when 'reel' then exists (
      select 1 from instagram_studios p
      where p.org_id = ${adaptations.orgId} and p.brand_id = ${contentItems.brandId}
      and p.content_item_id = ${adaptations.contentItemId} and p.format = 'reel'
      and p.revision::text = ${selection}->>'revision' and p.caption = ${adaptations.body})
    else false end`;
}
