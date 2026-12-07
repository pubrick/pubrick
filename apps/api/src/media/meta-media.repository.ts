import { Injectable, NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { instagramPublicationRevisionMatches, readVerifiedFileRange, schema } from "@pubrick/db";
import {
  INSTAGRAM_REEL_MAX_BYTES,
  type MetaMediaAccess,
  openMetaMediaAccess,
} from "@pubrick/shared";
import { and, eq, inArray, isNotNull, notInArray, or, sql } from "drizzle-orm";
import { db } from "../db";
import { env, metaApplications } from "../env";
import { mediaPath } from "./media.repository";

/** Public access is limited to the worker's exact reviewed, current preparation claim. */
@Injectable()
export class MetaMediaRepository {
  private async authorized(orgId: string, claim: MetaMediaAccess) {
    const stage = schema.metaPublicationStages;
    const [row] = await db
      .select({ image: stage.frozenInput, id: stage.id })
      .from(stage)
      .innerJoin(
        schema.adaptations,
        and(
          eq(schema.adaptations.orgId, orgId),
          eq(schema.adaptations.id, stage.adaptationId),
          eq(schema.adaptations.contentItemId, stage.contentItemId),
          eq(schema.adaptations.channelId, stage.channelId),
        ),
      )
      .innerJoin(
        schema.contentItems,
        and(eq(schema.contentItems.orgId, orgId), eq(schema.contentItems.id, stage.contentItemId)),
      )
      .innerJoin(
        schema.channels,
        and(eq(schema.channels.orgId, orgId), eq(schema.channels.id, stage.channelId)),
      )
      .innerJoin(
        schema.mediaAssets,
        and(
          eq(schema.mediaAssets.orgId, orgId),
          eq(schema.mediaAssets.brandId, stage.brandId),
          eq(schema.mediaAssets.id, claim.image.mediaId),
        ),
      )
      .where(
        and(
          eq(stage.orgId, orgId),
          eq(stage.id, claim.stageId),
          eq(stage.platform, "instagram_native"),
          eq(stage.brandId, claim.identity.brandId),
          eq(stage.adaptationId, claim.identity.adaptationId),
          eq(stage.channelId, claim.identity.channelId),
          eq(stage.attempt, claim.identity.attempt),
          eq(stage.inputHash, claim.identity.inputHash),
          eq(stage.target, claim.identity.target),
          eq(stage.credentialGeneration, claim.identity.credentialGeneration),
          inArray(stage.phase, ["preparation_intent", "waiting"]),
          sql`${stage.preparationDeadline} > clock_timestamp()`,
          sql`${new Date(claim.expiresAt)}::timestamptz > clock_timestamp()`,
          eq(schema.adaptations.status, "publishing"),
          eq(schema.adaptations.attemptCount, claim.identity.attempt),
          eq(schema.contentItems.brandId, claim.identity.brandId),
          notInArray(schema.contentItems.status, ["rejected", "archived"]),
          sql`coalesce(${schema.adaptations.body}, ${schema.contentItems.body}) = ${stage.frozenInput}->>'text'`,
          or(
            and(
              sql`${schema.adaptations.instagramPublication} is null`,
              sql`not (${stage.frozenInput} ? 'instagramPublication')`,
              eq(schema.contentItems.coverMediaId, claim.image.mediaId),
            ),
            and(
              sql`${schema.adaptations.instagramPublication} = ${stage.frozenInput}->'instagramPublication'`,
              instagramPublicationRevisionMatches(),
            ),
          ),
          eq(schema.channels.brandId, claim.identity.brandId),
          eq(schema.channels.platform, "instagram_native"),
          eq(schema.channels.connectionGeneration, claim.identity.credentialGeneration),
          eq(schema.channels.connectionTarget, claim.identity.target),
          eq(
            schema.channels.connectionApplicationId,
            metaApplications.instagram_native?.clientId ?? "",
          ),
          isNotNull(schema.channels.credentialsEncrypted),
          sql`${schema.channels.connectionExpiresAt} > clock_timestamp()`,
          eq(schema.mediaAssets.kind, claim.image.mimeType === "image/jpeg" ? "image" : "video"),
          eq(schema.mediaAssets.mimeType, claim.image.mimeType),
          claim.image.mimeType === "image/jpeg"
            ? eq(schema.mediaAssets.width, claim.image.width)
            : undefined,
          claim.image.mimeType === "image/jpeg"
            ? eq(schema.mediaAssets.height, claim.image.height)
            : undefined,
          eq(schema.mediaAssets.byteSize, claim.image.byteSize),
        ),
      );
    if (!row) return false;
    const assets =
      row.image.instagramPublication?.assets ?? (row.image.image ? [row.image.image] : []);
    return assets.some(
      (asset) =>
        asset.mediaId === claim.image.mediaId &&
        asset.mimeType === claim.image.mimeType &&
        asset.width === claim.image.width &&
        asset.height === claim.image.height &&
        asset.byteSize === claim.image.byteSize &&
        asset.sha256 === claim.image.sha256,
    );
  }

  // Keep the reservation until Express flushes (or the client closes), including slow downloads.
  private reservedBytes = 0;
  async file(
    orgId: string,
    token: string,
    requestedRange: (size: number) => { start: number; end: number } | false | undefined,
    headOnly: boolean,
  ) {
    let reserved = 0;
    const release = () => {
      this.reservedBytes -= reserved;
      reserved = 0;
    };
    try {
      const [clock] = await db
        .select({ now: sql<Date>`clock_timestamp()` })
        .from(schema.organization)
        .where(eq(schema.organization.id, orgId))
        .limit(1);
      if (!clock) throw new Error();
      const claim = openMetaMediaAccess(
        orgId,
        token,
        env.APP_ENCRYPTION_KEY,
        new Date(clock.now).getTime(),
      );
      const isVideo = claim.image.mimeType === "video/mp4";
      const limit = isVideo ? INSTAGRAM_REEL_MAX_BYTES : 8_000_000;
      if (claim.image.byteSize > limit || !(await this.authorized(orgId, claim))) throw new Error();
      const requested = isVideo ? requestedRange(claim.image.byteSize) : undefined;
      const range =
        requested === false || headOnly
          ? null
          : (requested ?? { start: 0, end: claim.image.byteSize - 1 });
      const memory = (range ? range.end - range.start + 1 : 0) + 64 * 1024;
      if (this.reservedBytes + memory > 2 * (INSTAGRAM_REEL_MAX_BYTES + 64 * 1024))
        throw new ServiceUnavailableException("Media service is busy");
      reserved = memory;
      this.reservedBytes += reserved;
      const bytes = await readVerifiedFileRange(
        mediaPath(claim.image.mediaId, isVideo ? "video" : "image"),
        claim.image.byteSize,
        limit,
        claim.image.sha256,
        range,
      );
      if (!(await this.authorized(orgId, claim))) throw new Error();
      return {
        bytes,
        requested,
        total: claim.image.byteSize,
        mimeType: claim.image.mimeType,
        release,
      };
    } catch (error) {
      release();
      if (error instanceof ServiceUnavailableException) throw error;
      // Every refusal is opaque; tokens, claims, SQL parameters and file paths never enter the HTTP error.
      throw new NotFoundException("Approved image is unavailable");
    }
  }
}
