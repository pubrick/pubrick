import { z } from "zod";
import { normalizeNewlines } from "../provenance.js";
import { CONTENT_IMAGE_ALIGNMENTS } from "./content-images.js";
import { hasNulByte } from "./text.js";

export const CLIENT_REVIEW_VERDICTS = ["approved", "changes_requested"] as const;
export type ClientReviewVerdict = (typeof CLIENT_REVIEW_VERDICTS)[number];

export const clientReviewCreateSchema = z.object({
  expiresInHours: z.number().int().min(1).max(168).default(72),
});
export type ClientReviewCreate = z.infer<typeof clientReviewCreateSchema>;

export const clientReviewVerdictSchema = z
  .object({
    verdict: z.enum(CLIENT_REVIEW_VERDICTS),
    comment: z
      .string()
      .refine((value) => !hasNulByte(value), { message: "comment contains a NUL byte" })
      .transform(normalizeNewlines)
      .pipe(z.string().max(2000))
      .optional(),
  })
  .refine((value) => value.verdict !== "changes_requested" || !!value.comment?.trim(), {
    path: ["comment"],
    message: "requesting changes requires a comment",
  });
export type ClientReviewVerdictInput = z.infer<typeof clientReviewVerdictSchema>;

export const clientReviewStatusSchema = z.object({
  reviewDay: z.iso.date().optional(),
  status: z.enum([
    "none",
    "pending",
    "approved",
    "changes_requested",
    "expired",
    "revoked",
    "stale",
  ]),
  expiresAt: z.iso.datetime().nullable(),
  reviewedAt: z.iso.datetime().nullable(),
  comment: z.string().nullable(),
});
export type ClientReviewStatus = z.infer<typeof clientReviewStatusSchema>;

export const clientReviewCreatedSchema = z.object({
  token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  expiresAt: z.iso.datetime(),
  status: z.literal("pending"),
});
export type ClientReviewCreated = z.infer<typeof clientReviewCreatedSchema>;

export const clientReviewGuestSchema = z.object({
  status: z.enum(CLIENT_REVIEW_VERDICTS).or(z.literal("pending")),
  expiresAt: z.iso.datetime(),
  preview: z.object({
    title: z.string(),
    body: z.string(),
    linkedinDocument: z
      .object({
        revision: z.number().int().positive(),
        pageName: z.string().nullable(),
        pageId: z
          .string()
          .regex(/^[1-9][0-9]{0,30}$/)
          .nullable(),
        slides: z
          .array(z.object({ text: z.string(), hasImage: z.boolean() }))
          .min(2)
          .max(10),
      })
      .optional(),
    channels: z.array(
      z.object({
        name: z.string(),
        platform: z.string(),
        body: z.string(),
        instagram: z
          .object({
            format: z.enum(["carousel", "reel", "stories"]),
            caption: z.string().optional(),
            assets: z
              .array(
                z.object({
                  url: z
                    .string()
                    .regex(/^\/api\/client-review\/[A-Za-z0-9_-]{43}\/instagram\/\d+\/\d+$/),
                  mimeType: z.enum(["image/jpeg", "video/mp4"]),
                }),
              )
              .min(1)
              .max(10),
          })
          .optional(),
      }),
    ),
    coverUrl: z.string().nullable(),
    videoUrl: z.string().nullable(),
    images: z
      .array(
        z.object({
          id: z.uuid(),
          afterParagraph: z.number().int().min(0),
          alt: z.string(),
          caption: z.string().nullable(),
          alignment: z.enum(CONTENT_IMAGE_ALIGNMENTS),
        }),
      )
      .default([]),
  }),
  comment: z.string().nullable(),
  reviewedAt: z.iso.datetime().nullable(),
});
export type ClientReviewGuest = z.infer<typeof clientReviewGuestSchema>;

export const clientReviewVerdictResultSchema = z.object({
  status: z.enum(CLIENT_REVIEW_VERDICTS),
  comment: z.string().nullable(),
  reviewedAt: z.iso.datetime(),
});
export type ClientReviewVerdictResult = z.infer<typeof clientReviewVerdictResultSchema>;

export type StoryReview = {
  revision: number;
  caption: string;
  assets: Array<{
    mediaId: string;
    sha256: string;
    mimeType: "image/jpeg" | "video/mp4";
    byteSize: number;
  }>;
};

// Calendar days are local editorial labels. UTC arithmetic avoids daylight-saving shifts.
function weekStart(day: string) {
  const date = new Date(day);
  return date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
}

export const clientReviewWeekCreateSchema = clientReviewCreateSchema
  .extend({
    items: z
      .array(
        z
          .strictObject({
            itemId: z.uuid(),
            day: z.iso.date(),
            stories: z.boolean().optional(),
            linkedinDocument: z.literal(true).optional(),
            linkedinRevision: z.number().int().positive().optional(),
          })
          .refine((item) =>
            item.linkedinDocument
              ? !!item.linkedinRevision && !item.stories
              : !item.linkedinRevision,
          ),
      )
      .min(1)
      .max(10),
  })
  .strict()
  .refine(
    ({ items }) =>
      new Set(items.map((item) => `${item.itemId.toLowerCase()}:${!!item.linkedinDocument}`))
        .size === items.length && new Set(items.map((item) => weekStart(item.day))).size === 1,
    { path: ["items"], message: "Choose distinct posts within one Monday–Sunday week." },
  );
export type ClientReviewWeekCreate = z.infer<typeof clientReviewWeekCreateSchema>;

export const clientReviewWeekRefreshSchema = z.strictObject({
  expectedRevision: z.number().int().positive().optional(),
});

export const clientReviewWeekGuestSchema = z.object({
  expiresAt: z.iso.datetime(),
  items: z
    .array(
      z.object({
        day: z.iso.date(),
        token: clientReviewCreatedSchema.shape.token.nullable(),
        linkedinDocument: z.literal(true).optional(),
        closed: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(10),
});
export type ClientReviewWeekGuest = z.infer<typeof clientReviewWeekGuestSchema>;
