import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { schema } from "@pubrick/db";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runWithRequestAuthority } from "../request-authority";

const url = process.env.TEST_DATABASE_URL;
let directory: string;
beforeEach(async () => {
  if (url) vi.stubEnv("DATABASE_URL", url);
  directory = await mkdtemp(join(tmpdir(), "pubrick-story-review-"));
  vi.stubEnv("MEDIA_STORAGE_DIR", directory);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});

it("removes staged frames when the renderer fails partway through a sequence", async () => {
  const { prepareStoryReview } = await import("./story-review");
  await expect(
    prepareStoryReview("org", "post", 1, {
      async renderStories(_org, _id, _revision, _signal, consume) {
        await consume("video", Buffer.alloc(2048));
        expect(await readdir(directory)).toHaveLength(1);
        throw new Error("Export interrupted");
      },
    }),
  ).rejects.toThrow("Export interrupted");
  expect(await readdir(directory)).toEqual([]);
});

describe.skipIf(!url)("Story review preparation", () => {
  async function fixture() {
    const { db } = await import("../db");
    const { InstagramStudioRepository } = await import("../content/instagram-studio.repository");
    const { InstagramStudioExportService } = await import(
      "../content/instagram-studio-export.service"
    );
    const { prepareStoryReview } = await import("./story-review");
    const orgId = randomUUID();
    const brandId = randomUUID();
    const itemId = randomUUID();
    const userId = randomUUID();
    const sessionId = randomUUID();
    await db.insert(schema.organization).values({ id: orgId, name: "Studio", slug: orgId });
    await db
      .insert(schema.user)
      .values({ id: userId, name: "Maker", email: `${userId}@example.com` });
    await db
      .insert(schema.member)
      .values({ id: randomUUID(), organizationId: orgId, userId, role: "owner" });
    await db.insert(schema.session).values({
      id: sessionId,
      userId,
      activeOrganizationId: orgId,
      token: randomUUID(),
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.insert(schema.brands).values({ id: brandId, orgId, name: "Stoneware" });
    await db
      .insert(schema.contentItems)
      .values({ id: itemId, orgId, brandId, body: "Private post body" });
    const photo = randomUUID();
    const clip = randomUUID();
    const jpeg = join(directory, `${photo}.jpg`);
    const mp4 = join(directory, `${clip}.mp4`);
    await sharp({ create: { width: 64, height: 64, channels: 3, background: "red" } })
      .jpeg()
      .toFile(jpeg);
    await promisify(execFile)("ffmpeg", [
      "-v",
      "error",
      "-f",
      "lavfi",
      "-i",
      "color=c=blue:s=64x64:r=24",
      "-t",
      "1",
      "-c:v",
      "libx264",
      mp4,
    ]);
    await db.insert(schema.mediaAssets).values([
      {
        id: photo,
        orgId,
        brandId,
        name: "Clay",
        width: 64,
        height: 64,
        byteSize: (await stat(jpeg)).size,
      },
      {
        id: clip,
        orgId,
        brandId,
        name: "Glaze",
        kind: "video",
        mimeType: "video/mp4",
        byteSize: (await stat(mp4)).size,
      },
    ]);
    const studios = new InstagramStudioRepository();
    const input = {
      expectedRevision: 0,
      caption: "New collection",
      shots: [clip, photo].map((mediaId) => ({
        id: randomUUID(),
        mediaId,
        text: "By hand",
        direction: "Private notes",
        durationSeconds: 1,
      })),
    };
    await studios.save(orgId, itemId, "stories", input);
    const prepared = await runWithRequestAuthority(
      {
        kind: "session",
        orgId,
        sessionId,
        userId,
        scope: { kind: "org", roles: "manager" },
        capability: undefined,
        mutation: true,
        brandId: undefined,
        resourceId: undefined,
      },
      () => prepareStoryReview(orgId, itemId, 1, new InstagramStudioExportService(studios)),
    );
    const rows = () =>
      db
        .select({
          id: schema.mediaAssets.id,
          brand: schema.mediaAssets.brandId,
          kind: schema.mediaAssets.kind,
          width: schema.mediaAssets.width,
          height: schema.mediaAssets.height,
          bytes: schema.mediaAssets.byteSize,
        })
        .from(schema.mediaAssets)
        .where(eq(schema.mediaAssets.orgId, orgId));
    return { prepared, rows, db, orgId, itemId, brandId, studios, input, photo, clip };
  }

  it("binds the ordered, finished MP4 and JPEG to the saved caption and registers their exact sizes only in the link transaction", async () => {
    const { prepared, rows, db, brandId, photo, clip } = await fixture();
    expect(await rows()).toHaveLength(2);
    const [video, still] = prepared.manifest.assets;
    if (!video || !still) throw new Error("Missing frame");
    expect(video.mediaId).not.toBe(clip);
    expect(still.mediaId).not.toBe(photo);
    const mp4 = await readFile(join(directory, `${video.mediaId}.mp4`));
    const jpeg = await readFile(join(directory, `${still.mediaId}.jpg`));
    expect(mp4.toString("ascii", 4, 8)).toBe("ftyp");
    expect(await sharp(jpeg).metadata()).toMatchObject({ width: 720, height: 1280 });
    expect(prepared.manifest).toEqual({
      revision: 1,
      caption: "New collection",
      assets: [
        {
          mediaId: video.mediaId,
          mimeType: "video/mp4",
          byteSize: mp4.length,
          sha256: createHash("sha256").update(mp4).digest("hex"),
        },
        {
          mediaId: still.mediaId,
          mimeType: "image/jpeg",
          byteSize: jpeg.length,
          sha256: createHash("sha256").update(jpeg).digest("hex"),
        },
      ],
    });
    await db.transaction((tx) => prepared.save(tx));
    expect(await rows()).toEqual(
      expect.arrayContaining([
        {
          id: video.mediaId,
          brand: brandId,
          kind: "video",
          width: null,
          height: null,
          bytes: mp4.length,
        },
        {
          id: still.mediaId,
          brand: brandId,
          kind: "image",
          width: 720,
          height: 1280,
          bytes: jpeg.length,
        },
      ]),
    );
  });

  it("refuses to save a superseded Story even if the Reel still matches, and cleans only newly rendered files on rollback", async () => {
    const { prepared, rows, db, orgId, itemId, studios, input, photo, clip } = await fixture();
    await studios.save(orgId, itemId, "reel", input);
    await studios.save(orgId, itemId, "stories", { ...input, expectedRevision: 1 });
    await expect(db.transaction((tx) => prepared.save(tx))).rejects.toMatchObject({
      response: { code: "instagram_studio_changed" },
    });
    await prepared.cleanup();
    expect(await rows()).toHaveLength(2);
    expect((await readdir(directory)).sort()).toEqual([`${photo}.jpg`, `${clip}.mp4`].sort());
  });
});
