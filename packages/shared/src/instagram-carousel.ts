import { z } from "zod";
import { hasNulByte, NO_NUL_BYTE_MESSAGE } from "./dto/text.js";
import { PLATFORM_MAX_TEXT_LENGTH } from "./platform-limits.js";

export const INSTAGRAM_CAROUSEL_LIMITS = {
  minSlides: 2,
  maxSlides: 10,
  slideText: 140,
  caption: PLATFORM_MAX_TEXT_LENGTH.instagram,
} as const;

const uuid = z.uuid().toLowerCase();
const slide = z.strictObject({
  id: uuid,
  text: z
    .string()
    .max(INSTAGRAM_CAROUSEL_LIMITS.slideText)
    .refine((value) => !hasNulByte(value), NO_NUL_BYTE_MESSAGE),
  mediaId: uuid.nullable(),
});
const project = {
  slides: z
    .array(slide)
    .min(INSTAGRAM_CAROUSEL_LIMITS.minSlides)
    .max(INSTAGRAM_CAROUSEL_LIMITS.maxSlides)
    .refine(
      (slides) => new Set(slides.map((entry) => entry.id)).size === slides.length,
      "Slide IDs must be unique",
    ),
  caption: z
    .string()
    .max(INSTAGRAM_CAROUSEL_LIMITS.caption)
    .refine((value) => !hasNulByte(value), NO_NUL_BYTE_MESSAGE),
};
export const instagramCarouselSaveSchema = z.strictObject({
  ...project,
  expectedRevision: z.int().nonnegative(),
});
export const instagramCarouselSchema = z.strictObject({ ...project, revision: z.int().positive() });
export type InstagramCarouselSlide = z.infer<typeof slide>;
export type InstagramCarousel = z.infer<typeof instagramCarouselSchema>;
export type InstagramCarouselSave = z.infer<typeof instagramCarouselSaveSchema>;
