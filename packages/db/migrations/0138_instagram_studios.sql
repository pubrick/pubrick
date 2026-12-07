CREATE TABLE "instagram_studio_shots" (
	"org_id" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"format" text NOT NULL,
	"content_item_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"direction" text NOT NULL,
	"duration_seconds" integer NOT NULL,
	"media_id" uuid,
	CONSTRAINT "instagram_studio_shots_content_item_id_format_id_pk" PRIMARY KEY("content_item_id","format","id"),
	CONSTRAINT "instagram_studio_shots_position_key" UNIQUE("content_item_id","format","position"),
	CONSTRAINT "instagram_studio_shots_position_check" CHECK ("instagram_studio_shots"."position" between 0 and 9),
	CONSTRAINT "instagram_studio_shots_text_check" CHECK (length("instagram_studio_shots"."text") <= 120),
	CONSTRAINT "instagram_studio_shots_direction_check" CHECK (length("instagram_studio_shots"."direction") <= 500),
	CONSTRAINT "instagram_studio_shots_duration_check" CHECK ("instagram_studio_shots"."duration_seconds" between 1 and 15),
	CONSTRAINT "instagram_studio_shots_format_check" CHECK ("instagram_studio_shots"."format" in ('reel', 'stories'))
);
--> statement-breakpoint
CREATE TABLE "instagram_studios" (
	"org_id" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"format" text NOT NULL,
	"content_item_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"caption" text NOT NULL,
	CONSTRAINT "instagram_studios_content_item_id_format_pk" PRIMARY KEY("content_item_id","format"),
	CONSTRAINT "instagram_studios_item_brand_key" UNIQUE("org_id","brand_id","content_item_id","format"),
	CONSTRAINT "instagram_studios_format_check" CHECK ("instagram_studios"."format" in ('reel', 'stories')),
	CONSTRAINT "instagram_studios_revision_check" CHECK ("instagram_studios"."revision" > 0),
	CONSTRAINT "instagram_studios_caption_check" CHECK (length("instagram_studios"."caption") <= 2200)
);
--> statement-breakpoint
ALTER TABLE "instagram_studio_shots" ADD CONSTRAINT "instagram_studio_shots_studio_fk" FOREIGN KEY ("org_id","brand_id","content_item_id","format") REFERENCES "public"."instagram_studios"("org_id","brand_id","content_item_id","format") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instagram_studio_shots" ADD CONSTRAINT "instagram_studio_shots_media_fk" FOREIGN KEY ("org_id","brand_id","media_id") REFERENCES "public"."media_assets"("org_id","brand_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "instagram_studios" ADD CONSTRAINT "instagram_studios_item_fk" FOREIGN KEY ("org_id","brand_id","content_item_id") REFERENCES "public"."content_items"("org_id","brand_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "instagram_studio_shots_media_idx" ON "instagram_studio_shots" USING btree ("media_id");