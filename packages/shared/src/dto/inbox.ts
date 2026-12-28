import { z } from "zod";
import { normalizeNewlines } from "../provenance.js";
import { topicCreateSchema } from "./topics.js";

export const INBOX_FILTERS = ["open", "resolved", "all", "unread", "pending"] as const;
export const INBOX_PLATFORMS = ["instagram_native", "telegram"] as const;
export const INBOX_REPLY_STATUSES = [
  "sending",
  "sent",
  "failed",
  "unknown",
  "confirmed_sent",
  "confirmed_not_sent",
] as const;
export const INBOX_PAGE_SIZE = 20;
export const INBOX_MAX_REPLY_LENGTH = 4000;
const revision = z.number().int().nonnegative().max(2_147_483_647);
const cursor = z.string().max(1024).optional();
export const INSTAGRAM_MAX_REPLY_LENGTH = 1000;
export const INSTAGRAM_ACTIONS = ["reply", "hide", "show"] as const;
const actionTarget = {
  operationKey: z.uuid(),
  messageId: z.uuid(),
  expectedGeneration: revision.min(1),
  expectedMessageRevision: revision,
  expectedMessageFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
};
export const inboxTopicSchema = z.strictObject({
  messageId: actionTarget.messageId,
  expectedMessageRevision: actionTarget.expectedMessageRevision,
  expectedMessageFingerprint: actionTarget.expectedMessageFingerprint,
  title: topicCreateSchema.shape.title,
});
export type InboxTopicInput = z.infer<typeof inboxTopicSchema>;
export type InboxTopicResult = { topicId: string; created: boolean };
export const instagramActionSchema = z.discriminatedUnion("action", [
  z.strictObject({
    ...actionTarget,
    action: z.literal("reply"),
    body: z
      .string()
      .transform(normalizeNewlines)
      .pipe(
        z
          .string()
          .trim()
          .min(1)
          .max(INSTAGRAM_MAX_REPLY_LENGTH)
          .refine((v) => !v.includes("\0") && !/[\uD800-\uDFFF]/u.test(v)),
      ),
  }),
  z.strictObject({ ...actionTarget, action: z.enum(["hide", "show"]) }),
]);
export type InstagramActionInput = z.infer<typeof instagramActionSchema>;
export const instagramActionResolutionSchema = z.strictObject({
  inspectedProvider: z.literal(true),
  outcome: z.enum(["sent", "not_sent"]),
});
export type InstagramActionResolution = z.infer<typeof instagramActionResolutionSchema>;
export const instagramActionDtoSchema = z.strictObject({
  id: z.uuid(),
  messageId: z.uuid(),
  action: z.enum(INSTAGRAM_ACTIONS),
  body: z.string().max(INSTAGRAM_MAX_REPLY_LENGTH).nullable(),
  status: z.enum(INBOX_REPLY_STATUSES),
  senderLabel: z.string().min(1).max(300),
  createdAt: z.iso.datetime(),
  canResolve: z.boolean(),
  externalId: z
    .string()
    .regex(/^[1-9]\d{0,30}$/)
    .nullable(),
});
export type InstagramActionDto = z.infer<typeof instagramActionDtoSchema>;
const instagramControlsSchema = z.strictObject({
  senderLabel: z.string().min(1).max(300).nullable(),
  generation: revision,
  enabled: z.boolean(),
  canAct: z.boolean(),
  editor: z.boolean(),
});
export const inboxQuerySchema = z
  .object({
    filter: z.enum(INBOX_FILTERS).default("open"),
    platform: z.enum(INBOX_PLATFORMS).optional(),
    cursor,
  })
  .strict();
export const inboxDetailQuerySchema = z.strictObject({ view: z.literal("pending").optional() });
export const inboxMessageQuerySchema = inboxDetailQuerySchema.extend({ cursor });
export const inboxPageQuerySchema = z.object({ cursor }).strict();
export const inboxCollectSchema = z.object({ publicationId: z.uuid() }).strict();
export const inboxOlderSchema = z.object({ expectedCollectionRevision: revision }).strict();
export const inboxStateSchema = z
  .object({ action: z.enum(["read", "resolve", "reopen"]), expectedActivityRevision: revision })
  .strict();
export const inboxReplySchema = z
  .object({
    operationKey: z.uuid(),
    senderPreviewId: z.uuid(),
    messageId: z.uuid(),
    expectedMessageRevision: revision,
    expectedMessageFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    body: z
      .string()
      .transform(normalizeNewlines)
      .pipe(
        z
          .string()
          .min(1)
          .max(INBOX_MAX_REPLY_LENGTH)
          .refine((v) => Boolean(v.trim()) && !v.includes("\u0000")),
      ),
  })
  .strict();
export const inboxReplyResolutionSchema = z
  .object({
    senderPreviewId: z.uuid(),
    expectedStatus: z.enum(["sending", "unknown"]),
    outcome: z.enum(["sent", "not_sent"]),
    inspectedProvider: z.literal(true),
  })
  .strict();
export type InboxQuery = z.infer<typeof inboxQuerySchema>;
export type InboxReplyInput = z.infer<typeof inboxReplySchema>;
export type InboxStateInput = z.infer<typeof inboxStateSchema>;
export type InboxReplyResolution = z.infer<typeof inboxReplyResolutionSchema>;
export type InboxReplyStatus = (typeof INBOX_REPLY_STATUSES)[number];
export type InboxConversationDto = {
  id: string;
  publicationId: string;
  platform?: "instagram_native" | "telegram";
  postUrl: string | null;
  title: string;
  activityRevision: number;
  unread: boolean;
  resolved: boolean;
  lastActivityAt: string;
  collectionRevision: number;
  collectedAt: string | null;
  hasOlder: boolean;
  latestWindowLimit: number;
  collectionError: string | null;
};
export type InboxConversationPageDto = {
  rows: (InboxConversationDto & { pending: boolean })[];
  nextCursor: string | null;
};
export type InboxMessageDto = {
  topicId?: string;
  id: string;
  providerMessageId: number | string;
  username?: string;
  hidden?: boolean | null;
  instagramAction?: InstagramActionDto | null;
  body: string;
  bodyTruncated: boolean;
  revision: number;
  reviewFingerprint: string;
  publishedAt: string;
  editedAt: string | null;
};
export type InboxMessagesPageDto = { rows: InboxMessageDto[]; nextCursor: string | null };
export type InboxReplyDto = {
  id: string;
  messageId: string;
  body: string;
  status: InboxReplyStatus;
  senderLabel: string;
  targetMessageBody: string;
  targetProviderMessageId: number;
  externalMessageId: number | null;
  externalUrl: string | null;
  createdAt: string;
  finishedAt: string | null;
  canResolve: boolean;
  providerReceipts: { messageId: number; url: string | null; receivedAt: string }[];
  receiptContradiction: boolean;
};
export type InboxDetailDto = {
  instagram?: z.infer<typeof instagramControlsSchema>;
  conversation: InboxConversationDto;
  messages: InboxMessagesPageDto;
  replies: InboxReplyDto[];
  accountConnected: boolean;
  applicationConfigured: boolean;
  publicationAvailable: boolean;
  canReply: boolean;
  canCollect: boolean;
  blockedReply: boolean;
};
export type InboxSenderPreviewDto = { id: string; accountLabel: string; expiresAt: string };
export type InboxPublicationDto = {
  id: string;
  title: string;
  channelName: string;
  platform?: "instagram_native" | "telegram";
  canCollect?: boolean;
  url: string | null;
  createdAt: string;
};
export type InboxPublicationsPageDto = { rows: InboxPublicationDto[]; nextCursor: string | null };

const instant = z.iso.datetime();
const conversationFields = z
  .object({
    id: z.uuid(),
    publicationId: z.uuid(),
    platform: z.enum(["instagram_native", "telegram"]).optional(),
    postUrl: z.url().nullable(),
    title: z.string(),
    activityRevision: revision,
    unread: z.boolean(),
    resolved: z.boolean(),
    lastActivityAt: instant,
    collectionRevision: revision,
    collectedAt: instant.nullable(),
    hasOlder: z.boolean(),
    latestWindowLimit: z.literal(50),
    collectionError: z.string().nullable(),
  })
  .strict();
const validPost = (row: z.infer<typeof conversationFields>) =>
  (row.platform === "instagram_native") === (row.postUrl === null);
export const inboxConversationDtoSchema = conversationFields.refine(validPost);
export const inboxConversationPageDtoSchema = z
  .object({
    rows: z
      .array(conversationFields.extend({ pending: z.boolean() }).refine(validPost))
      .max(INBOX_PAGE_SIZE),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const inboxMessageDtoSchema = z
  .object({
    topicId: z.uuid().optional(),
    id: z.uuid(),
    providerMessageId: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d{0,30}$/)]),
    username: z.string().min(1).max(128).optional(),
    hidden: z.boolean().nullable().optional(),
    instagramAction: instagramActionDtoSchema.nullable().optional(),
    body: z.string().max(4000),
    bodyTruncated: z.boolean(),
    revision,
    reviewFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
    publishedAt: instant,
    editedAt: instant.nullable(),
  })
  .strict();
export const inboxMessagesPageDtoSchema = z
  .object({
    rows: z.array(inboxMessageDtoSchema).max(INBOX_PAGE_SIZE),
    nextCursor: z.string().nullable(),
  })
  .strict();
export const inboxReplyDtoSchema = z
  .object({
    id: z.uuid(),
    messageId: z.uuid(),
    body: z.string().max(4000),
    status: z.enum(INBOX_REPLY_STATUSES),
    senderLabel: z.string(),
    targetMessageBody: z.string().max(4000),
    targetProviderMessageId: z.number().int().positive(),
    externalMessageId: z.number().int().positive().nullable(),
    externalUrl: z.url().nullable(),
    createdAt: instant,
    finishedAt: instant.nullable(),
    canResolve: z.boolean(),
    providerReceipts: z
      .array(
        z
          .object({
            messageId: z.number().int().positive(),
            url: z.url().nullable(),
            receivedAt: instant,
          })
          .strict(),
      )
      .max(10),
    receiptContradiction: z.boolean(),
  })
  .strict();
export const inboxDetailDtoSchema = z
  .object({
    instagram: instagramControlsSchema.optional(),
    conversation: inboxConversationDtoSchema,
    messages: inboxMessagesPageDtoSchema,
    replies: z.array(inboxReplyDtoSchema).max(50),
    accountConnected: z.boolean(),
    applicationConfigured: z.boolean(),
    publicationAvailable: z.boolean(),
    canReply: z.boolean(),
    canCollect: z.boolean(),
    blockedReply: z.boolean(),
  })
  .strict()
  .refine(
    (row) =>
      row.conversation.platform !== "instagram_native" ||
      (!row.canReply && !row.blockedReply && row.replies.length === 0),
  );
