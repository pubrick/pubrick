ALTER TABLE "channels" DROP CONSTRAINT "channels_metrics_auto_refresh_vk_check";--> statement-breakpoint
CREATE INDEX "pipeline_runs_content_idx" ON "pipeline_runs" USING btree ("org_id","brand_id","content_item_id") WHERE "pipeline_runs"."content_item_id" is not null;--> statement-breakpoint
CREATE INDEX "meta_publication_stages_receipt_idx" ON "meta_publication_stages" USING btree ("org_id","final_publication_id") WHERE "meta_publication_stages"."final_publication_id" is not null;--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_metrics_auto_refresh_platform_check" CHECK (not "channels"."metrics_auto_refresh" or "channels"."platform" in ('vk', 'instagram_native'));--> statement-breakpoint
-- Older publishing-only logins may have returned unsolicited permissions.
-- Only a new, explicit Insights request may activate post metrics.
UPDATE channels
SET connection_scopes = array_to_string(array_remove(regexp_split_to_array(connection_scopes, '[[:space:]]+'),
  'instagram_business_manage_insights'), ' ')
WHERE platform = 'instagram_native'
  AND 'instagram_business_manage_insights' = ANY(regexp_split_to_array(connection_scopes, '[[:space:]]+'));
