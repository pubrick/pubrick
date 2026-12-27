import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, unlink } from "node:fs/promises";
import path from "node:path";
import { Logger } from "@nestjs/common";
import { type BillingTransaction, schema } from "@pubrick/db";
import type { StoryReview } from "@pubrick/shared";
import { and, eq } from "drizzle-orm";
import { conflict } from "../api-error";
import type { InstagramStudioExportService } from "../content/instagram-studio-export.service";
import { mediaPath } from "../media/media.repository";

export type PreparedStoryReview = {
  manifest: StoryReview;
  save(tx: BillingTransaction): Promise<void>;
  cleanup(): Promise<void>;
};

/**
 * Render before the collection transaction. Its caller admits the total
 * media bytes, locks each post, then saves the files' rows alongside the link.
 * On rollback it must clean up every prepared Story in the collection.
 */
export async function prepareStoryReview(
  orgId: string,
  itemId: string,
  revision: number,
  exporter: Pick<InstagramStudioExportService, "renderStories">,
  signal = new AbortController().signal,
): Promise<PreparedStoryReview> {
  const assets: StoryReview["assets"] = [];
  const created: string[] = [];
  async function cleanup() {
    await Promise.all(
      created.map(async (filename) => {
        try {
          await unlink(filename);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT")
            Logger.warn("Could not remove a staged Story frame", "StoryReview");
        }
      }),
    );
  }

  try {
    const { brandId, caption } = await exporter.renderStories(
      orgId,
      itemId,
      revision,
      signal,
      async (kind, bytes) => {
        const mediaId = randomUUID();
        const filename = mediaPath(mediaId, kind);
        await mkdir(path.dirname(filename), { recursive: true });
        const file = await open(filename, "wx", 0o600);
        created.push(filename);
        try {
          await file.writeFile(bytes);
        } finally {
          await file.close();
        }
        assets.push({
          mediaId,
          sha256: createHash("sha256").update(bytes).digest("hex"),
          mimeType: kind === "image" ? "image/jpeg" : "video/mp4",
          byteSize: bytes.length,
        });
      },
    );

    return {
      manifest: { revision, caption, assets },
      cleanup,
      async save(tx) {
        const project = schema.instagramStudios;
        const [current] = await tx
          .select({ revision: project.revision })
          .from(project)
          .where(
            and(
              eq(project.orgId, orgId),
              eq(project.brandId, brandId),
              eq(project.contentItemId, itemId),
              eq(project.format, "stories"),
            ),
          )
          .for("share");
        if (current?.revision !== revision)
          throw conflict(
            "instagram_studio_changed",
            "Reload the saved Stories before sharing them.",
          );
        await tx.insert(schema.mediaAssets).values(
          assets.map(({ mediaId, mimeType, byteSize }, index) => {
            const image = mimeType === "image/jpeg";
            return {
              id: mediaId,
              orgId,
              brandId,
              name: `Story ${revision} • ${index + 1}.${image ? "jpg" : "mp4"}`,
              kind: image ? ("image" as const) : ("video" as const),
              mimeType,
              byteSize,
              width: image ? 720 : null,
              height: image ? 1280 : null,
            };
          }),
        );
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
