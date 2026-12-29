CREATE UNIQUE INDEX "topics_scope_id_idx" ON "topics" USING btree ("org_id","brand_id","id");--> statement-breakpoint
CREATE TABLE "inbox_topic_links" (
	"org_id" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid PRIMARY KEY NOT NULL,
	"topic_id" uuid NOT NULL,
	CONSTRAINT "inbox_topic_links_topic_id_unique" UNIQUE("topic_id")
);
--> statement-breakpoint
ALTER TABLE "inbox_topic_links" ADD CONSTRAINT "inbox_topic_links_message_fk" FOREIGN KEY ("org_id","brand_id","conversation_id","message_id") REFERENCES "public"."inbox_messages"("org_id","brand_id","conversation_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inbox_topic_links" ADD CONSTRAINT "inbox_topic_links_topic_fk" FOREIGN KEY ("org_id","brand_id","topic_id") REFERENCES "public"."topics"("org_id","brand_id","id") ON DELETE cascade ON UPDATE no action;
