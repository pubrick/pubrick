import {
  type EditorialSnapshot,
  type EditorialSnapshotReader,
  instagramPublicationRevisionMatches,
  schema,
} from "@pubrick/db";
import type { ClientReviewGuest, StoryReview } from "@pubrick/shared";
import { and, eq, inArray } from "drizzle-orm";
import { conflict } from "../api-error";

export async function isReviewableInstagram(
  reader: EditorialSnapshotReader,
  snapshot: EditorialSnapshot,
  story?: StoryReview | null,
) {
  const prepared = snapshot.channels.filter((channel) => channel.instagramPublication);
  if (prepared.length) {
    const { adaptations, contentItems } = schema;
    const rows = await reader
      .select({ id: adaptations.id })
      .from(adaptations)
      .innerJoin(
        contentItems,
        and(eq(contentItems.orgId, snapshot.orgId), eq(contentItems.id, adaptations.contentItemId)),
      )
      .where(
        and(
          eq(adaptations.orgId, snapshot.orgId),
          eq(adaptations.contentItemId, snapshot.itemId),
          inArray(
            adaptations.id,
            prepared.map((channel) => channel.adaptationId),
          ),
          instagramPublicationRevisionMatches(),
        ),
      );
    if (rows.length !== prepared.length) return false;
  }
  if (!story) return true;
  if (!snapshot.channels.some((channel) => channel.platform === "instagram")) return false;
  const studio = schema.instagramStudios;
  const [current] = await reader
    .select({ revision: studio.revision })
    .from(studio)
    .where(
      and(
        eq(studio.orgId, snapshot.orgId),
        eq(studio.brandId, snapshot.brandId),
        eq(studio.contentItemId, snapshot.itemId),
        eq(studio.format, "stories"),
        eq(studio.revision, story.revision),
        eq(studio.caption, story.caption),
      ),
    );
  return !!current;
}

export async function requireReviewableInstagram(
  reader: EditorialSnapshotReader,
  snapshot: EditorialSnapshot,
  story?: StoryReview | null,
) {
  if (!(await isReviewableInstagram(reader, snapshot, story))) {
    throw conflict(
      "content_meta_invalid",
      "Prepare the latest saved Instagram media before sharing.",
    );
  }
}

export function reviewSelection(
  channel: EditorialSnapshot["channels"][number],
  story?: StoryReview | null,
) {
  if (channel.platform === "instagram" && story)
    return { format: "stories" as const, assets: story.assets };
  return channel.instagramPublication;
}

export function instagramGuestChannels(
  token: string,
  snapshot: EditorialSnapshot,
  story?: StoryReview | null,
): ClientReviewGuest["preview"]["channels"] {
  return snapshot.channels.map((channel, index) => {
    const { name, platform, body } = channel;
    const publication = reviewSelection(channel, story);
    if (!publication) return { name, platform, body };
    return {
      name,
      platform,
      body,
      instagram: {
        format: publication.format,
        ...(publication.format === "stories" && story ? { caption: story.caption } : {}),
        assets: publication.assets.map(({ mimeType }, position) => ({
          mimeType,
          url: `/api/client-review/${token}/instagram/${index}/${position}`,
        })),
      },
    };
  });
}

export async function hasReviewAsset(
  reader: EditorialSnapshotReader,
  snapshot: EditorialSnapshot,
  asset: StoryReview["assets"][number],
) {
  const media = schema.mediaAssets;
  const [row] = await reader
    .select({ id: media.id })
    .from(media)
    .where(
      and(
        eq(media.orgId, snapshot.orgId),
        eq(media.brandId, snapshot.brandId),
        eq(media.id, asset.mediaId),
        eq(media.kind, asset.mimeType === "video/mp4" ? "video" : "image"),
        eq(media.mimeType, asset.mimeType),
        eq(media.byteSize, asset.byteSize),
      ),
    );
  return !!row;
}
