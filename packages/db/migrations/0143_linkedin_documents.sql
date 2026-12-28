CREATE TABLE "linkedin_document_slides" (
	"org_id" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"content_item_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"position" integer NOT NULL,
	"text" text NOT NULL,
	"media_id" uuid,
	CONSTRAINT "linkedin_document_slides_content_item_id_id_pk" PRIMARY KEY("content_item_id","id"),
	CONSTRAINT "linkedin_document_slides_position_key" UNIQUE("content_item_id","position"),
	CONSTRAINT "linkedin_document_slides_position_check" CHECK ("linkedin_document_slides"."position" between 0 and 9),
	CONSTRAINT "linkedin_document_slides_text_check" CHECK (length("linkedin_document_slides"."text") <= 140)
);
--> statement-breakpoint
CREATE TABLE "linkedin_documents" (
	"org_id" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"content_item_id" uuid PRIMARY KEY NOT NULL,
	"revision" integer NOT NULL,
	"document_title" text NOT NULL,
	"page_urn" text,
	"page_name" text,
	"reviewed" boolean DEFAULT false NOT NULL,
	"caption" text NOT NULL,
	CONSTRAINT "linkedin_documents_item_brand_key" UNIQUE("org_id","brand_id","content_item_id"),
	CONSTRAINT "linkedin_documents_revision_check" CHECK ("linkedin_documents"."revision" > 0),
	CONSTRAINT "linkedin_documents_title_check" CHECK (length(trim("linkedin_documents"."document_title")) between 1 and 58),
	CONSTRAINT "linkedin_documents_page_check" CHECK (("linkedin_documents"."page_urn" is null and "linkedin_documents"."page_name" is null) or
      ("linkedin_documents"."page_urn" is not null and "linkedin_documents"."page_urn" ~ '^urn:li:organization:[1-9][0-9]{0,30}$' and "linkedin_documents"."page_name" is not null and length(trim("linkedin_documents"."page_name")) between 1 and 300)),
	CONSTRAINT "linkedin_documents_caption_check" CHECK (length("linkedin_documents"."caption") <= 2200)
);
--> statement-breakpoint
ALTER TABLE "linkedin_document_slides" ADD CONSTRAINT "linkedin_document_slides_document_fk" FOREIGN KEY ("org_id","brand_id","content_item_id") REFERENCES "public"."linkedin_documents"("org_id","brand_id","content_item_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "linkedin_document_slides" ADD CONSTRAINT "linkedin_document_slides_media_fk" FOREIGN KEY ("org_id","brand_id","media_id") REFERENCES "public"."media_assets"("org_id","brand_id","id") ON DELETE no action ON UPDATE no action DEFERRABLE INITIALLY DEFERRED;--> statement-breakpoint
ALTER TABLE "linkedin_documents" ADD CONSTRAINT "linkedin_documents_item_fk" FOREIGN KEY ("org_id","brand_id","content_item_id") REFERENCES "public"."content_items"("org_id","brand_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "linkedin_document_slides_media_idx" ON "linkedin_document_slides" USING btree ("media_id");