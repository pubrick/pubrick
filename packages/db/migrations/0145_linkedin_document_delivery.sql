CREATE TABLE "linkedin_document_deliveries" (
	"org_id" text NOT NULL,
	"brand_id" uuid NOT NULL,
	"source_item_id" uuid NOT NULL,
	"revision" integer NOT NULL,
	"delivery_item_id" uuid NOT NULL,
	"adaptation_id" uuid PRIMARY KEY NOT NULL,
	"page_urn" text NOT NULL,
	"page_name" text NOT NULL,
	"title" text NOT NULL,
	"caption" text NOT NULL,
	"sha256" text NOT NULL,
	"pdf" "bytea" NOT NULL,
	CONSTRAINT "linkedin_document_deliveries_revision_key" UNIQUE("org_id","source_item_id","revision"),
	CONSTRAINT "linkedin_document_deliveries_item_key" UNIQUE("delivery_item_id"),
	CONSTRAINT "linkedin_document_deliveries_identity_check" CHECK ("linkedin_document_deliveries"."source_item_id"<>"linkedin_document_deliveries"."delivery_item_id" and "linkedin_document_deliveries"."revision">0 and "linkedin_document_deliveries"."page_urn" ~ '^urn:li:organization:[1-9][0-9]{0,30}$' and length(trim("linkedin_document_deliveries"."page_name")) between 1 and 300),
	CONSTRAINT "linkedin_document_deliveries_pdf_check" CHECK (length(trim("linkedin_document_deliveries"."title")) between 1 and 58 and length(trim("linkedin_document_deliveries"."caption")) between 1 and 2200 and "linkedin_document_deliveries"."sha256" ~ '^[0-9a-f]{64}$' and octet_length("linkedin_document_deliveries"."pdf") between 1 and 25000000)
);
--> statement-breakpoint
ALTER TABLE "linkedin_document_deliveries" ADD CONSTRAINT "linkedin_document_deliveries_item_fk" FOREIGN KEY ("org_id","brand_id","delivery_item_id") REFERENCES "public"."content_items"("org_id","brand_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "linkedin_document_deliveries" ADD CONSTRAINT "linkedin_document_deliveries_adaptation_fk" FOREIGN KEY ("adaptation_id","delivery_item_id") REFERENCES "public"."adaptations"("id","content_item_id") ON DELETE cascade ON UPDATE no action;