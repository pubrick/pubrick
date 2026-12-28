CREATE TABLE "inbox_instagram_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"actor_id" text NOT NULL,
	"operation_key" uuid NOT NULL,
	"generation" integer NOT NULL,
	"sender_label" text NOT NULL,
	"comment_id" text NOT NULL,
	"message_revision" integer NOT NULL,
	"message_fingerprint" text NOT NULL,
	"target_body" text NOT NULL,
	"action" text NOT NULL,
	"body" text,
	"status" text DEFAULT 'sending' NOT NULL,
	"external_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"resolved_at" timestamp with time zone,
	"resolved_by" text,
	CONSTRAINT "inbox_instagram_action_status_check" CHECK ("inbox_instagram_actions"."status" in ('sending', 'sent', 'failed', 'unknown', 'confirmed_sent', 'confirmed_not_sent')),
	CONSTRAINT "inbox_instagram_action_kind_check" CHECK ("inbox_instagram_actions"."action" in ('reply', 'hide', 'show')),
	CONSTRAINT "inbox_instagram_action_input_check" CHECK ("inbox_instagram_actions"."generation">0 and "inbox_instagram_actions"."message_revision">=0 and "inbox_instagram_actions"."message_fingerprint" ~ '^[0-9a-f]{64}$' and length("inbox_instagram_actions"."sender_label") between 1 and 300 and length("inbox_instagram_actions"."target_body") between 1 and 4000 and
 (("inbox_instagram_actions"."action"='reply' and "inbox_instagram_actions"."body" is not null and length(trim("inbox_instagram_actions"."body")) between 1 and 1000) or ("inbox_instagram_actions"."action"<>'reply' and "inbox_instagram_actions"."body" is null))),
	CONSTRAINT "inbox_instagram_action_outcome_check" CHECK (("inbox_instagram_actions"."status"='sending')=("inbox_instagram_actions"."finished_at" is null) and ("inbox_instagram_actions"."resolved_at" is null)=("inbox_instagram_actions"."resolved_by" is null) and ("inbox_instagram_actions"."status" in ('confirmed_sent','confirmed_not_sent'))=("inbox_instagram_actions"."resolved_at" is not null)
 and ("inbox_instagram_actions"."external_id" is null or ("inbox_instagram_actions"."action"='reply' and "inbox_instagram_actions"."external_id" ~ '^[1-9][0-9]{0,30}$')) and ("inbox_instagram_actions"."status"<>'sent' or "inbox_instagram_actions"."action"<>'reply' or "inbox_instagram_actions"."external_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "instagram_actions_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD COLUMN "instagram_hidden" boolean;--> statement-breakpoint
-- Install the referenced key before its dependent foreign key.
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_instagram_action_target" UNIQUE("id","instagram_comment_id");--> statement-breakpoint
ALTER TABLE "inbox_instagram_actions" ADD CONSTRAINT "inbox_instagram_actions_org_id_organization_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_instagram_actions" ADD CONSTRAINT "inbox_instagram_action_message_fk" FOREIGN KEY ("org_id","brand_id","conversation_id","message_id") REFERENCES "public"."inbox_messages"("org_id","brand_id","conversation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_instagram_actions" ADD CONSTRAINT "inbox_instagram_action_target_fk" FOREIGN KEY ("message_id","comment_id") REFERENCES "public"."inbox_messages"("id","instagram_comment_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_instagram_action_operation_idx" ON "inbox_instagram_actions" USING btree ("org_id","actor_id","operation_key");--> statement-breakpoint
CREATE UNIQUE INDEX "inbox_instagram_action_pending_idx" ON "inbox_instagram_actions" USING btree ("message_id") WHERE "inbox_instagram_actions"."status" in ('sending','unknown');--> statement-breakpoint
CREATE INDEX "inbox_instagram_action_history_idx" ON "inbox_instagram_actions" USING btree ("conversation_id","message_id","message_revision");--> statement-breakpoint
ALTER TABLE "channels" ADD CONSTRAINT "channels_instagram_actions_check" CHECK (not "channels"."instagram_actions_enabled" or ("channels"."platform"='instagram_native' and "channels"."connection_generation">0 and "channels"."credentials_encrypted" is not null));--> statement-breakpoint
ALTER TABLE "inbox_messages" ADD CONSTRAINT "inbox_instagram_visibility_check" CHECK ("inbox_messages"."instagram_hidden" is null or "inbox_messages"."instagram_comment_id" is not null);