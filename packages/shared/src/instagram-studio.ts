import { z } from "zod";
import { PLATFORM_MAX_TEXT_LENGTH } from "./platform-limits.js";

export const INSTAGRAM_STUDIO_FORMATS = ["reel", "stories"] as const;
export const instagramStudioFormatSchema = z.enum(INSTAGRAM_STUDIO_FORMATS);
export type InstagramStudioFormat = z.infer<typeof instagramStudioFormatSchema>;
export const INSTAGRAM_STUDIO_LIMITS = {
  minShots: 1,
  maxShots: 10,
  shotText: 120,
  direction: 500,
  caption: PLATFORM_MAX_TEXT_LENGTH.instagram,
  minSeconds: 1,
  maxSeconds: 15,
} as const;
const limits = INSTAGRAM_STUDIO_LIMITS;
const uuid = z.uuid().toLowerCase();
const shot = z.strictObject({
  id: uuid,
  mediaId: uuid.nullable(),
  text: z.string().max(limits.shotText),
  direction: z.string().max(limits.direction),
  durationSeconds: z.int().min(limits.minSeconds).max(limits.maxSeconds),
});
const fields = {
  caption: z.string().max(limits.caption),
  shots: z
    .array(shot)
    .min(limits.minShots)
    .max(limits.maxShots)
    .refine(
      (shots) => new Set(shots.map((entry) => entry.id)).size === shots.length,
      "Shot IDs must be unique",
    ),
};
export const instagramStudioSchema = z.strictObject({ ...fields, revision: z.int().positive() });
export const instagramStudioSaveSchema = z.strictObject({
  ...fields,
  expectedRevision: z.int().nonnegative(),
});
export const instagramStudioExportSchema = z.strictObject({ expectedRevision: z.int().positive() });
export type InstagramStudio = z.infer<typeof instagramStudioSchema>;
export type InstagramStudioSave = z.infer<typeof instagramStudioSaveSchema>;
export type InstagramStudioShot = z.infer<typeof shot>;
