import { linkedinDocumentSchema } from "@pubrick/shared";
import { z } from "zod";
import { PermanentPublishError, type PublisherOptions } from "./types.js";

export type LinkedInPdf = NonNullable<PublisherOptions["linkedinDocument"]>;

// Only generated PDFs can enter this transport. Copy the reviewed payload
// before the first await so an in-flight change cannot replace the attachment.
export function reviewedPdf(document: LinkedInPdf, owner: string) {
  const title = linkedinDocumentSchema.shape.documentTitle.safeParse(document?.title);
  const bytes = document?.bytes;
  if (
    !linkedinDocumentSchema.shape.pageUrn.safeParse(owner).success ||
    !title.success ||
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength > 100_000_000 ||
    new TextDecoder().decode(bytes.subarray(0, 5)) !== "%PDF-"
  )
    throw new PermanentPublishError("LinkedIn needs a reviewed Page PDF and its document title");
  return { title: title.data, bytes: new Uint8Array(bytes) };
}

// The Documents API uses a signed URL but also requires a bearer token. Only
// send it to the documented HTTPS upload origin and canonical upload path.
function officialUploadUrl(raw: string) {
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  return (
    url.origin === "https://www.linkedin.com" &&
    url.href === raw &&
    !url.username &&
    !url.password &&
    !raw.includes("#") &&
    /^\/dms-uploads\/[A-Za-z0-9_-]+\/ads-uploadedDocument\/0$/.test(url.pathname) &&
    url.search.length > 1
  );
}

const documentUrn = z.string().regex(/^urn:li:document:[A-Za-z0-9_-]{1,200}$/);
export const uploadSchema = z.object({
  value: z.object({
    document: documentUrn,
    uploadUrl: z.string().max(8192).refine(officialUploadUrl),
    uploadUrlExpiresAt: z.int().positive(),
  }),
});
export const documentStatusSchema = z.object({
  id: documentUrn,
  owner: z.string(),
  status: z.enum(["WAITING_UPLOAD", "PROCESSING", "PROCESSING_FAILED", "AVAILABLE"]),
});
