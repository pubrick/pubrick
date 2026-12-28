import { z } from "zod";
import { hasNulByte, NO_NUL_BYTE_MESSAGE } from "./dto/text.js";
import { instagramCarouselSaveSchema, instagramCarouselSchema } from "./instagram-carousel.js";

// Keep the same slide geometry and limits when adapting a carousel.
const documentFields = {
  documentTitle: z
    .string()
    .trim()
    .min(1)
    .max(58)
    .refine((value) => !hasNulByte(value), NO_NUL_BYTE_MESSAGE),
  pageUrn: z
    .string()
    .regex(/^urn:li:organization:[1-9][0-9]{0,30}$/)
    .nullable(),
};
export const linkedinDocumentSaveSchema = instagramCarouselSaveSchema.extend(documentFields);
export const linkedinDocumentSchema = instagramCarouselSchema.extend({
  ...documentFields,
  pageName: z.string().nullable(),
  reviewed: z.boolean(),
  deliveryItemId: z.uuid().optional(),
});
export const linkedinDocumentReviewSchema = z.strictObject({
  expectedRevision: z.int().positive(),
});
export type LinkedinDocument = z.infer<typeof linkedinDocumentSchema>;
export type LinkedinDocumentSave = z.infer<typeof linkedinDocumentSaveSchema>;
