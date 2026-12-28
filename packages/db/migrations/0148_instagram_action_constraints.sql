-- Preserve both validated checks and their existing rows while aligning the enum names.
ALTER TABLE "inbox_instagram_actions" RENAME CONSTRAINT "inbox_instagram_action_status_check" TO "inbox_instagram_actions_status_check";--> statement-breakpoint
ALTER TABLE "inbox_instagram_actions" RENAME CONSTRAINT "inbox_instagram_action_kind_check" TO "inbox_instagram_actions_action_check";
