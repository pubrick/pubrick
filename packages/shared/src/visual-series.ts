import { z } from "zod";
import { hasNulByte, NO_NUL_BYTE_MESSAGE } from "./dto/text.js";
import { INSTAGRAM_CAROUSEL_LIMITS as carousel } from "./instagram-carousel.js";
import { INSTAGRAM_STUDIO_LIMITS as studio } from "./instagram-studio.js";
import { linkedinDocumentSaveSchema } from "./linkedin-document.js";

export const VISUAL_FORMATS = ["carousel", "reel", "stories", "linkedin"] as const;
export type VisualFormat = (typeof VISUAL_FORMATS)[number];
export type VisualSeriesSource = {
  title: string | null;
  body: string;
  bodyRevision: number;
  coverMediaId: string | null;
  saved: VisualFormat[];
};

// All outputs start from the same outline. Never truncate a fact to fit a shorter format.
export const SERIES_LIMITS = {
  min: carousel.minSlides,
  max: Math.min(carousel.maxSlides, studio.maxShots),
  text: Math.min(carousel.slideText, studio.shotText),
  caption: Math.min(carousel.caption, studio.caption),
} as const;
const slide = z
  .strictObject({
    text: z
      .string()
      .max(SERIES_LIMITS.text)
      .refine((v) => !hasNulByte(v), NO_NUL_BYTE_MESSAGE),
    mediaId: z.uuid().toLowerCase().nullable(),
  })
  .refine((row) => !!row.mediaId || !!row.text.trim(), "Add a photo or text to every slide");
export const visualSeriesCreateSchema = z
  .strictObject({
    formats: z
      .array(z.enum(VISUAL_FORMATS))
      .min(1)
      .max(VISUAL_FORMATS.length)
      .refine((values) => new Set(values).size === values.length),
    expectedBodyRevision: z.int().nonnegative(),
    caption: linkedinDocumentSaveSchema.shape.caption,
    documentTitle: linkedinDocumentSaveSchema.shape.documentTitle.optional(),
    slides: z.array(slide).min(SERIES_LIMITS.min).max(SERIES_LIMITS.max),
  })
  .refine(
    (input) => input.formats.includes("linkedin") === !!input.documentTitle,
    "Only a LinkedIn PDF requires a document title",
  );
export type VisualSeriesCreate = z.infer<typeof visualSeriesCreateSchema>;
