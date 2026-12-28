ALTER TABLE "inbox_conversations" DROP CONSTRAINT "inbox_conversations_target_check";--> statement-breakpoint
ALTER TABLE "inbox_conversations" DROP CONSTRAINT "inbox_conversations_window_check";--> statement-breakpoint
ALTER TABLE "inbox_messages" DROP CONSTRAINT "inbox_messages_text_check";--> statement-breakpoint
ALTER TABLE "inbox_conversations" ALTER COLUMN "post_url" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ALTER COLUMN "peer_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ALTER COLUMN "root_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_messages" ALTER COLUMN "provider_message_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD COLUMN "instagram_media_id" text;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD COLUMN "instagram_target" text;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD COLUMN "instagram_cursor_encrypted" text;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD COLUMN "instagram_generation" integer;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD COLUMN "instagram_comment_id" text;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD COLUMN "instagram_username" text;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD COLUMN "first_collection_revision" integer;--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_instagram_receipt_idx" ON "inbox_conversations" USING btree ("org_id","brand_id","publication_id") WHERE "inbox_conversations"."instagram_media_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_instagram_comment_idx" ON "inbox_messages" USING btree ("conversation_id","instagram_comment_id");--> statement-breakpoint
CREATE INDEX "inbox_instagram_page_idx" ON "inbox_messages" USING btree ("conversation_id","published_at","id") WHERE "inbox_messages"."instagram_comment_id" is not null;--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD CONSTRAINT "inbox_conversations_target_check" CHECK (length("inbox_conversations"."title") <= 512 and (
        ("inbox_conversations"."instagram_media_id" is null and "inbox_conversations"."instagram_target" is null and "inbox_conversations"."instagram_generation" is null and "inbox_conversations"."instagram_cursor_encrypted" is null and "inbox_conversations"."post_url" is not null and "inbox_conversations"."root_id" is not null and "inbox_conversations"."peer_id" is not null and "inbox_conversations"."root_id" > 0 and abs("inbox_conversations"."peer_id") <= 9007199254740991 and "inbox_conversations"."peer_id" <> 0 and length("inbox_conversations"."post_url") between 1 and 2048)
        or ("inbox_conversations"."instagram_media_id" is not null and "inbox_conversations"."instagram_media_id" ~ '^[1-9][0-9]{0,30}$' and "inbox_conversations"."instagram_target" is not null and "inbox_conversations"."instagram_target" ~ '^instagram:[1-9][0-9]{0,30}$' and "inbox_conversations"."instagram_generation" is not null and "inbox_conversations"."instagram_generation" > 0 and "inbox_conversations"."peer_id" is null and "inbox_conversations"."root_id" is null and "inbox_conversations"."post_url" is null and "inbox_conversations"."window_max_id" is null and "inbox_conversations"."older_offset_id" is null and "inbox_conversations"."has_older"=("inbox_conversations"."instagram_cursor_encrypted" is not null))));--> statement-breakpoint
ALTER TABLE "inbox_conversations" ADD CONSTRAINT "inbox_conversations_window_check" CHECK (("inbox_conversations"."older_offset_id" is null or "inbox_conversations"."older_offset_id" > 0) and ("inbox_conversations"."window_max_id" is null or "inbox_conversations"."window_max_id" > 0) and (not "inbox_conversations"."has_older" or "inbox_conversations"."older_offset_id" is not null or "inbox_conversations"."instagram_cursor_encrypted" is not null));--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_messages_text_check" CHECK (length(trim("inbox_messages"."body")) between 1 and 4000 and "inbox_messages"."revision" >= 0 and (
      ("inbox_messages"."provider_message_id" is not null and "inbox_messages"."provider_message_id" > 0 and "inbox_messages"."instagram_comment_id" is null and "inbox_messages"."instagram_username" is null and "inbox_messages"."first_collection_revision" is null)
      or ("inbox_messages"."provider_message_id" is null and "inbox_messages"."instagram_comment_id" is not null and "inbox_messages"."instagram_comment_id" ~ '^[1-9][0-9]{0,30}$' and "inbox_messages"."first_collection_revision" is not null and "inbox_messages"."first_collection_revision">0 and ("inbox_messages"."instagram_username" is null or length("inbox_messages"."instagram_username") between 1 and 128))));--> statement-breakpoint
-- Older publishing logins could store an unsolicited grant from Instagram.
-- Require explicit opt-in on a new login before admitting any comment read.
UPDATE channels
SET connection_scopes = array_to_string(array_remove(regexp_split_to_array(connection_scopes, '[[:space:]]+'),
  'instagram_business_manage_comments'), ' ')
WHERE platform = 'instagram_native'
  AND 'instagram_business_manage_comments' = ANY(regexp_split_to_array(connection_scopes, '[[:space:]]+'));
