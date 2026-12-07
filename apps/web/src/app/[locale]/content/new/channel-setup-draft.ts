import {
  type ContentType,
  runCreateSchema,
  type SourceExtractionResponse,
  sourceExtractionResponseSchema,
} from "@pubrick/shared";

export type SourcePreview = SourceExtractionResponse & {
  origin: "article" | "video" | "transcript";
};
const textFields = [
  "brandId",
  "title",
  "body",
  "brief",
  "seoKeywordsText",
  "material",
  "sourceUrl",
] as const;
const flags = [
  "generateCover",
  "generateInlineImages",
  "useEditorialFeedback",
  "seoOptionsOpen",
  "sourceOpen",
] as const;
export type ChannelSetupDraft = Record<(typeof textFields)[number], string> &
  Record<(typeof flags)[number], boolean> & {
    contentType: ContentType;
    sourcePreview: SourcePreview | null;
  };

const STORAGE_KEY = "pubrick.channel-setup-draft.v1";
const RETENTION_MS = 60 * 60 * 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDraft(value: unknown): value is ChannelSetupDraft {
  if (!isRecord(value)) return false;
  const preview = value.sourcePreview;
  return (
    textFields.every((field) => typeof value[field] === "string") &&
    flags.every((field) => typeof value[field] === "boolean") &&
    runCreateSchema.shape.brandId.safeParse(value.brandId).success &&
    runCreateSchema.shape.contentType.unwrap().safeParse(value.contentType).success &&
    (preview === null ||
      (isRecord(preview) &&
        ["article", "video", "transcript"].includes(String(preview.origin)) &&
        sourceExtractionResponseSchema.safeParse(preview).success))
  );
}

/** The OAuth round trip replaces the document. Transfer only the explicitly
 * entered compose fields, in this tab, for one return to the same identity. */
export function saveChannelSetupDraft(owner: string, draft: ChannelSetupDraft) {
  try {
    window.sessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        owner,
        draft,
        expiresAt: Date.now() + RETENTION_MS,
      }),
    );
    return true;
  } catch {
    return false;
  }
}

export function readChannelSetupDraft(owner: string | null): ChannelSetupDraft | null {
  if (!owner || typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    const now = Date.now();
    if (
      isRecord(value) &&
      typeof value.owner === "string" &&
      typeof value.expiresAt === "number" &&
      value.expiresAt > now &&
      value.expiresAt <= now + RETENTION_MS &&
      isDraft(value.draft)
    ) {
      return value.owner === owner ? value.draft : null;
    }
  } catch {
    // Invalid JSON or unavailable storage.
  }
  removeChannelSetupDraft();
  return null;
}

function removeChannelSetupDraft() {
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage can become unavailable between reading and removing.
  }
}

export function clearChannelSetupDraft(owner: string | null) {
  if (readChannelSetupDraft(owner)) removeChannelSetupDraft();
}
