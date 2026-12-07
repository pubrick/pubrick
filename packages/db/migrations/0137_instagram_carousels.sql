CREATE TABLE "instagram_carousel_slides" (
	"org_id" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"content_item_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"media_id" uuid,
	CONSTRAINT "instagram_carousel_slides_content_item_id_id_pk" PRIMARY KEY("content_item_id","id"),
	CONSTRAINT "instagram_carousel_slides_position_key" UNIQUE("content_item_id","position"),
	CONSTRAINT "instagram_carousel_slides_position_check" CHECK ("instagram_carousel_slides"."position" between 0 and 9),
	CONSTRAINT "instagram_carousel_slides_text_check" CHECK (length("instagram_carousel_slides"."text") <= 140)
);
--> statement-breakpoint
CREATE TABLE "instagram_carousels" (
	"org_id" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"content_item_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"caption" text NOT NULL,
	CONSTRAINT "instagram_carousels_item_brand_key" UNIQUE("org_id","brand_id","content_item_id"),
	CONSTRAINT "instagram_carousels_revision_check" CHECK ("instagram_carousels"."revision" > 0),
	CONSTRAINT "instagram_carousels_caption_check" CHECK (length("instagram_carousels"."caption") <= 2200)
);
--> statement-breakpoint
ALTER TABLE "instagram_carousel_slides" ADD CONSTRAINT "instagram_carousel_slides_carousel_fk" FOREIGN KEY ("org_id","brand_id","content_item_id") REFERENCES "public"."instagram_carousels"("org_id","brand_id","content_item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "instagram_carousel_slides" ADD CONSTRAINT "instagram_carousel_slides_media_fk" FOREIGN KEY ("org_id","brand_id","media_id") REFERENCES "public"."media_assets"("org_id","brand_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "instagram_carousels" ADD CONSTRAINT "instagram_carousels_item_fk" FOREIGN KEY ("org_id","brand_id","content_item_id") REFERENCES "public"."content_items"("org_id","brand_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "instagram_carousel_slides_media_idx" ON "instagram_carousel_slides" USING btree ("media_id");