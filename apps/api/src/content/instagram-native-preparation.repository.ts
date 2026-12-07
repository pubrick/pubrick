import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, unlink } from "node:fs/promises";
import path from "node:path";
import { Injectable } from "@nestjs/common";
import { schema, withTenantResourceAdmission } from "@pubrick/db";
import { instagramPublicationSchema, RUN_ADMISSION_LOCK_NAMESPACE } from "@pubrick/shared";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { badRequest, conflict, notFound } from "../api-error";
import { db } from "../db";
import { mediaPath } from "../media/media.repository";
import { holdOrganization } from "../organization-lock";
import { authorizeRequestActor } from "../request-authority-admission";
import { tenantQuotaMode, withQuotaErrors } from "../tenant-quota";
import { deliveryOutcomeSql } from "./delivery-outcome.sql";
import type { OutputFile } from "./instagram-native-files";
import { lockInstagramProjectItem } from "./instagram-project-lock";

export const selectedDestination = z.strictObject({
  expectedAssetId: z.uuid().nullable(),
  expectedBody: z.string().max(4096).nullable(),
  expectedHashtags: z.array(z.string().max(80)).max(10),
  expectedCta: z.string().max(500).nullable(),
});
export const prepareInput = selectedDestination.extend({ expectedRevision: z.int().positive() });
type Expected = z.infer<typeof selectedDestination>;
type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Format = "carousel" | "reel";
type Selection = {
  orgId: string;
  itemId: string;
  adaptationId: string;
  userId: string;
  expected: Expected;
};

async function lockDestination(tx: Tx, s: Selection) {
  const { adaptations: a, channels: c } = schema;
  const [aRow] = await tx
    .select({
      id: a.id,
      outcome: deliveryOutcomeSql,
      unresolved: sql<boolean>`exists(select 1 from meta_publication_stages s where s.org_id=adaptations.org_id and s.adaptation_id=adaptations.id and s.phase in ('preparation_intent','waiting','final_intent','preparation_unknown','final_unknown','published_without_receipt'))`,
      body: a.body,
      hashtags: a.hashtags,
      cta: a.cta,
      manifest: a.instagramPublication,
      brandId: c.brandId,
    })
    .from(a)
    .innerJoin(
      c,
      and(eq(c.orgId, s.orgId), eq(c.id, a.channelId), eq(c.platform, "instagram_native")),
    )
    .where(and(eq(a.orgId, s.orgId), eq(a.contentItemId, s.itemId), eq(a.id, s.adaptationId)))
    .for("update", { of: a });
  if (!aRow) throw notFound("adaptation_not_found", "Instagram destination not found");
  const item = await lockInstagramProjectItem(tx, s.orgId, s.itemId);
  if (item.brandId !== aRow.brandId)
    throw notFound("adaptation_not_found", "Instagram destination not found");
  if (
    !["draft", "rejected", "failed", "partially_published"].includes(item.status) ||
    !["pending", "failed"].includes(aRow.outcome) ||
    aRow.unresolved
  )
    throw conflict(
      "version_changed",
      "This destination must be editable before preparing a new version.",
    );
  if (
    (aRow.manifest?.assets[0]?.mediaId ?? null) !== s.expected.expectedAssetId ||
    aRow.body !== s.expected.expectedBody ||
    JSON.stringify(aRow.hashtags) !== JSON.stringify(s.expected.expectedHashtags) ||
    aRow.cta !== s.expected.expectedCta
  )
    throw conflict("version_changed", "This destination changed. Reload before preparing it.");
  return aRow;
}

@Injectable()
export class InstagramNativePreparationRepository {
  async checkDestination(s: Selection) {
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(${RUN_ADMISSION_LOCK_NAMESPACE},hashtext(${s.orgId}))`,
      );
      await holdOrganization(tx, s.orgId);
      if (!(await authorizeRequestActor(tx, s.orgId)))
        throw notFound("content_not_found", "Content item not found");
      await lockDestination(tx, s);
    });
  }
  async prepare(s: Selection, format: Format, revision: number, outputs: OutputFile[]) {
    const files = outputs.map((o) => {
      const mediaId = randomUUID();
      const kind = o.mimeType === "image/jpeg" ? ("image" as const) : ("video" as const);
      return {
        id: mediaId,
        kind,
        filename: mediaPath(mediaId, kind),
        output: o,
        asset: {
          mediaId,
          sha256: createHash("sha256").update(o.bytes).digest("hex"),
          mimeType: o.mimeType,
          width: o.width,
          height: o.height,
          byteSize: o.bytes.length,
        },
      };
    });
    const parsed = instagramPublicationSchema.safeParse({
      format,
      revision,
      assets: files.map((f) => f.asset),
    });
    if (!parsed.success)
      throw badRequest(
        "media_invalid",
        "The rendered files do not meet Instagram publication requirements.",
      );
    const created: string[] = [];
    try {
      for (const f of files) {
        await mkdir(path.dirname(f.filename), { recursive: true });
        const file = await open(f.filename, "wx", 0o600);
        created.push(f.filename);
        try {
          await file.writeFile(f.output.bytes);
        } finally {
          await file.close();
        }
      }
      return await withQuotaErrors(() =>
        withTenantResourceAdmission(
          s.orgId,
          db,
          { ...tenantQuotaMode(), authorizeActor: authorizeRequestActor },
          {
            resource: "mediaBytes",
            additional: files.reduce((sum, f) => sum + f.asset.byteSize, 0),
          },
          async (tx) => {
            const dest = await lockDestination(tx, s);
            const project =
              format === "carousel" ? schema.instagramCarousels : schema.instagramStudios;
            const [current] = await tx
              .select({ revision: project.revision, caption: project.caption })
              .from(project)
              .where(
                and(
                  eq(project.orgId, s.orgId),
                  eq(project.contentItemId, s.itemId),
                  format === "reel" ? eq(schema.instagramStudios.format, "reel") : undefined,
                ),
              );
            if (!current || current.revision !== revision)
              throw conflict(
                format === "reel" ? "instagram_studio_changed" : "instagram_carousel_changed",
                "Reload the saved project before preparing it.",
              );
            await tx.insert(schema.mediaAssets).values(
              files.map((f, i) => ({
                id: f.id,
                orgId: s.orgId,
                brandId: dest.brandId,
                name:
                  format === "reel"
                    ? `Reel ${revision}.mp4`
                    : `Carousel ${revision} • ${i + 1}.jpg`,
                kind: f.kind,
                mimeType: f.asset.mimeType,
                width: f.kind === "image" ? f.asset.width : null,
                height: f.kind === "image" ? f.asset.height : null,
                byteSize: f.asset.byteSize,
              })),
            );
            await tx
              .update(schema.adaptations)
              .set({
                instagramPublication: parsed.data,
                body: current.caption,
                hashtags: [],
                cta: null,
              })
              .where(
                and(
                  eq(schema.adaptations.id, s.adaptationId),
                  eq(schema.adaptations.orgId, s.orgId),
                ),
              );
            if (current.caption !== dest.body || dest.cta || dest.hashtags.length)
              await tx.insert(schema.contentVersions).values({
                orgId: s.orgId,
                contentItemId: s.itemId,
                adaptationId: s.adaptationId,
                body: current.caption,
                hashtags: [],
                cta: null,
                createdBy: s.userId,
                origin: "human",
                scope: "full",
              });
            return { caption: current.caption, instagramPublication: parsed.data };
          },
        ),
      );
    } catch (error) {
      await Promise.all(created.map((p) => unlink(p).catch(() => undefined)));
      throw error;
    }
  }

  async remove(s: Selection) {
    return db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(${RUN_ADMISSION_LOCK_NAMESPACE},hashtext(${s.orgId}))`,
      );
      await holdOrganization(tx, s.orgId);
      if (!(await authorizeRequestActor(tx, s.orgId)))
        throw notFound("content_not_found", "Content item not found");
      const dest = await lockDestination(tx, s);
      if (dest.manifest)
        await tx
          .update(schema.adaptations)
          .set({ instagramPublication: null })
          .where(
            and(eq(schema.adaptations.id, s.adaptationId), eq(schema.adaptations.orgId, s.orgId)),
          );
      return { caption: dest.body, instagramPublication: null };
    });
  }
}
