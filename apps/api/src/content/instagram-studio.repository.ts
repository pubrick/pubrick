import { Injectable } from "@nestjs/common";
import { schema } from "@pubrick/db";
import type { InstagramStudio, InstagramStudioFormat, InstagramStudioSave } from "@pubrick/shared";
import { RUN_ADMISSION_LOCK_NAMESPACE } from "@pubrick/shared";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { badRequest, conflict, notFound } from "../api-error";
import { db } from "../db";
import { holdOrganization } from "../organization-lock";
import { authorizeRequestActor } from "../request-authority-admission";
import { lockProjectItem, type ProjectTransaction } from "./project-lock";

const {
  contentItems,
  instagramStudios: projects,
  instagramStudioShots: shots,
  mediaAssets,
} = schema;

@Injectable()
export class InstagramStudioRepository {
  async requireCurrentActor(orgId: string) {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(${RUN_ADMISSION_LOCK_NAMESPACE}, hashtext(${orgId}))`,
      );
      await holdOrganization(tx, orgId);
      if (!(await authorizeRequestActor(tx, orgId)))
        throw notFound("content_not_found", "Content item not found");
    });
  }
  async exportSnapshot(
    orgId: string,
    contentItemId: string,
    format: InstagramStudioFormat,
    expectedRevision: number,
  ) {
    // One statement reads the ordered shots and the exact tenant-owned media attributes from the same commit.
    const rows = await db
      .select({
        revision: projects.revision,
        brandId: projects.brandId,
        status: contentItems.status,
        caption: projects.caption,
        kind: mediaAssets.kind,
        bytes: mediaAssets.byteSize,
        mediaId: mediaAssets.id,
        text: shots.text,
        direction: shots.direction,
        durationSeconds: shots.durationSeconds,
      })
      .from(projects)
      .innerJoin(
        contentItems,
        and(
          eq(contentItems.orgId, orgId),
          eq(contentItems.brandId, projects.brandId),
          eq(contentItems.id, projects.contentItemId),
        ),
      )
      .innerJoin(
        shots,
        and(
          eq(shots.orgId, orgId),
          eq(shots.brandId, projects.brandId),
          eq(shots.format, projects.format),
          eq(shots.contentItemId, projects.contentItemId),
        ),
      )
      .leftJoin(
        mediaAssets,
        and(
          eq(mediaAssets.orgId, orgId),
          eq(mediaAssets.brandId, shots.brandId),
          eq(mediaAssets.id, shots.mediaId),
        ),
      )
      .where(
        and(
          eq(projects.orgId, orgId),
          eq(projects.contentItemId, contentItemId),
          eq(projects.format, format),
        ),
      )
      .orderBy(asc(shots.position));
    const first = rows[0];
    if (!first || first.revision !== expectedRevision)
      throw conflict(
        "instagram_studio_changed",
        "Reload the current saved storyboard before exporting.",
      );
    if (first.status === "archived")
      throw conflict("content_archived", "Restore this archived content before exporting.");
    return {
      brandId: first.brandId,
      caption: first.caption,
      shots: rows.map(({ kind, bytes, mediaId, text, direction, durationSeconds }) => {
        if (!kind || !bytes || !mediaId)
          throw badRequest(
            "instagram_studio_media_required",
            "Choose an image or video for every shot before exporting.",
          );
        return { kind, bytes, mediaId, text, direction, durationSeconds };
      }),
    };
  }
  async get(
    orgId: string,
    contentItemId: string,
    format: InstagramStudioFormat,
  ): Promise<InstagramStudio | null> {
    return db.transaction(
      async (tx) => {
        const [row] = await tx
          .select({ id: contentItems.id, revision: projects.revision, caption: projects.caption })
          .from(contentItems)
          .leftJoin(
            projects,
            and(
              eq(projects.orgId, orgId),
              eq(projects.format, format),
              eq(projects.contentItemId, contentItems.id),
            ),
          )
          .where(and(eq(contentItems.orgId, orgId), eq(contentItems.id, contentItemId)));
        if (!row) throw notFound("content_not_found", "Content item not found");
        if (row.revision === null || row.caption === null) return null;
        const ordered = await tx
          .select({
            id: shots.id,
            text: shots.text,
            direction: shots.direction,
            durationSeconds: shots.durationSeconds,
            mediaId: shots.mediaId,
          })
          .from(shots)
          .where(
            and(
              eq(shots.orgId, orgId),
              eq(shots.format, format),
              eq(shots.contentItemId, contentItemId),
            ),
          )
          .orderBy(asc(shots.position));
        return { revision: row.revision, caption: row.caption, shots: ordered };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  }

  async save(
    orgId: string,
    contentItemId: string,
    format: InstagramStudioFormat,
    data: InstagramStudioSave,
  ): Promise<InstagramStudio> {
    return db.transaction((tx) => this.saveInTransaction(orgId, tx, contentItemId, format, data));
  }

  async saveInTransaction(
    orgId: string,
    tx: ProjectTransaction,
    contentItemId: string,
    format: InstagramStudioFormat,
    data: InstagramStudioSave,
  ): Promise<InstagramStudio> {
    const item = await lockProjectItem(tx, orgId, contentItemId);
    const projectScope = and(
      eq(projects.orgId, orgId),
      eq(projects.format, format),
      eq(projects.contentItemId, contentItemId),
    );
    const [current] = await tx
      .select({ revision: projects.revision })
      .from(projects)
      .where(projectScope);
    if ((current?.revision ?? 0) !== data.expectedRevision) {
      throw conflict(
        "instagram_studio_changed",
        "The storyboard was changed in another session. Reload its saved version.",
      );
    }
    const mediaIds = [
      ...new Set(data.shots.flatMap((shot) => (shot.mediaId ? [shot.mediaId] : []))),
    ];
    if (mediaIds.length) {
      const assets = await tx
        .select({ id: mediaAssets.id })
        .from(mediaAssets)
        .where(
          and(
            eq(mediaAssets.orgId, orgId),
            eq(mediaAssets.brandId, item.brandId),

            inArray(mediaAssets.id, mediaIds),
          ),
        )
        .orderBy(asc(mediaAssets.id))
        .for("key share");
      if (assets.length !== mediaIds.length)
        throw notFound("media_not_found", "Media not found in this brand");
    }
    const revision = data.expectedRevision + 1;
    const header = { revision, caption: data.caption };
    if (current) {
      await tx.update(projects).set(header).where(projectScope);
      await tx
        .delete(shots)
        .where(
          and(
            eq(shots.orgId, orgId),
            eq(shots.format, format),
            eq(shots.contentItemId, contentItemId),
          ),
        );
    } else {
      await tx
        .insert(projects)
        .values({ orgId, brandId: item.brandId, contentItemId, format, ...header });
    }
    await tx.insert(shots).values(
      data.shots.map((shot, position) => ({
        ...shot,
        orgId,
        brandId: item.brandId,
        contentItemId,
        position,
        format,
      })),
    );
    return { ...header, shots: data.shots };
  }
}
