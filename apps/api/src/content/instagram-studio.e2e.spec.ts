import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { schema } from "@pubrick/db";
import { eq } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("Instagram Studio versioned storyboards", () => {
  let mediaDirectory: string;
  const previousMediaDirectory = process.env.MEDIA_STORAGE_DIR;
  let app: INestApplication;
  let db: typeof import("../db").db;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    mediaDirectory = await mkdtemp(path.join(tmpdir(), "pubrick-studio-test-assets-"));
    process.env.MEDIA_STORAGE_DIR = mediaDirectory;
    const [{ AppModule }, database] = await Promise.all([import("../app.module"), import("../db")]);
    db = database.db;
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    app.setGlobalPrefix("api");
    await app.init();
    await app.listen(0);
  });
  afterAll(async () => {
    await app?.close();
    if (mediaDirectory) await rm(mediaDirectory, { recursive: true, force: true });
    if (previousMediaDirectory === undefined) delete process.env.MEDIA_STORAGE_DIR;
    else process.env.MEDIA_STORAGE_DIR = previousMediaDirectory;
  });

  async function studio() {
    const id = randomUUID();
    const client = request.agent(app.getHttpServer());
    const user = await client
      .post("/api/auth/sign-up/email")
      .send({
        email: `carousel-${id}@example.com`,
        password: "password1234",
        name: "Ceramics studio",
      })
      .expect(200);
    const org = await client
      .post("/api/auth/organization/create")
      .send({ name: "Studio", slug: `studio-${id}` })
      .expect(200);
    const orgId: string = org.body.id;
    await client
      .post("/api/auth/organization/set-active")
      .send({ organizationId: orgId })
      .expect(200);
    const brand = await client.post("/api/brands").send({ name: "Stoneware" }).expect(201);
    const brandId: string = brand.body.id;
    const [post] = await db
      .insert(schema.contentItems)
      .values({ orgId, brandId, body: "Thrown by hand." })
      .returning({ id: schema.contentItems.id });
    if (!post) throw new Error("Missing fixture post");
    return {
      client,
      orgId,
      brandId,
      itemId: post.id,
      userId: user.body.user.id as string,
      uri: `/api/content/${post.id}/instagram-studio`,
    };
  }

  const shot = (mediaId: string | null = null) => ({
    id: randomUUID(),
    text: "Clay starts here",
    mediaId,
    direction: "Pan across the wheel",
    durationSeconds: 2,
  });
  async function photo(orgId: string, brandId: string) {
    const bytes = await sharp({
      create: { width: 64, height: 64, channels: 3, background: "#bf9543" },
    })
      .jpeg()
      .toBuffer();
    const [image] = await db
      .insert(schema.mediaAssets)
      .values({ orgId, brandId, name: "Clay", width: 64, height: 64, byteSize: bytes.length })
      .returning({ id: schema.mediaAssets.id });
    if (!image) throw new Error("Missing fixture image");
    await writeFile(path.join(mediaDirectory, `${image.id}.jpg`), bytes);
    return image.id;
  }
  it("prepares the saved carousel and then a rendered Reel on the chosen adaptation without publishing either", async () => {
    const { client, orgId, brandId, itemId, uri } = await studio();
    const [channel] = await db
      .insert(schema.channels)
      .values({
        orgId,
        brandId,
        name: "Clay studio",
        platform: "instagram_native",
        connectionTarget: "instagram:100001",
        connectionApplicationId: "12345",
      })
      .returning();
    if (!channel) throw new Error("Missing channel");
    const [target] = await db
      .insert(schema.adaptations)
      .values({ orgId, contentItemId: itemId, channelId: channel.id })
      .returning();
    if (!target) throw new Error("Missing adaptation");
    const route = `/api/content/${itemId}/adaptations/${target.id}/instagram`;
    const before = {
      expectedAssetId: null,
      expectedBody: null,
      expectedHashtags: [],
      expectedCta: null,
    };
    const slides = [
      { id: randomUUID(), text: "First", mediaId: null },
      { id: randomUUID(), text: "Second", mediaId: null },
    ];
    await client
      .put(`/api/content/${itemId}/instagram-carousel`)
      .send({ expectedRevision: 0, caption: "Two slides", slides })
      .expect(200);
    const images = await Promise.all(
      ["red", "blue"].map((background) =>
        sharp({ create: { width: 1080, height: 1350, channels: 3, background } })
          .jpeg()
          .toBuffer(),
      ),
    );
    function submitCarousel() {
      const req = client
        .post(`${route}/carousel`)
        .set("x-pubrick-studio", "prepare")
        .field("selection", JSON.stringify({ ...before, expectedRevision: 1 }));
      for (const [index, slide] of slides.entries()) {
        const image = images[index];
        if (!image) throw new Error("Missing JPEG");
        req.attach("slides", image, `${slide.id}.jpg`);
      }
      return req;
    }
    const prepared = (await submitCarousel().expect(200)).body;
    const manifest = prepared.instagramPublication;
    expect(manifest).toMatchObject({
      revision: 1,
      format: "carousel",
      assets: [{ width: 1080 }, { width: 1080 }],
    });
    expect(await readFile(path.join(mediaDirectory, `${manifest.assets[0].mediaId}.jpg`))).toEqual(
      images[0],
    );
    expect(await readFile(path.join(mediaDirectory, `${manifest.assets[1].mediaId}.jpg`))).toEqual(
      images[1],
    );
    const reviewPath = `/api/content/${itemId}/client-review-link`;
    const guest = request(app.getHttpServer());
    const invite = await client.post(reviewPath).send({}).expect(201);
    const review = `/api/client-review/${invite.body.token}`;
    const preview = (await guest.get(review).expect(200)).body.preview;
    const sharedChannel = preview.channels.find(
      (c: { platform: string }) => c.platform === "instagram_native",
    );
    expect(sharedChannel.instagram.format).toBe("carousel");
    expect(JSON.stringify(preview)).not.toContain(manifest.assets[0].mediaId);
    for (const [index, asset] of sharedChannel.instagram.assets.entries()) {
      const response = await guest.get(asset.url).expect(200);
      expect(response.headers["cache-control"]).toContain("no-store");
      expect(response.body).toEqual(images[index]);
    }
    await guest.get(sharedChannel.instagram.assets[0].url.replace(/0$/, "9")).expect(404);
    await submitCarousel().expect(409);
    const image = await photo(orgId, brandId);
    const expected = {
      ...before,
      expectedBody: "Two slides",
      expectedAssetId: manifest.assets[0].mediaId,
    };
    const reel = { caption: "At the wheel", shots: [shot(image)] };
    await client
      .put(`${uri}/reel`)
      .send({ ...reel, expectedRevision: 0 })
      .expect(200);
    await client
      .post(`${route}/reel`)
      .send({ ...expected, expectedRevision: 1 })
      .expect(400);
    await client
      .put(`${uri}/reel`)
      .send({ ...reel, shots: [{ ...shot(image), durationSeconds: 3 }], expectedRevision: 1 })
      .expect(200);
    await client
      .post(`${route}/reel`)
      .send({ ...expected, expectedRevision: 1 })
      .expect(409);
    const r = (
      await client
        .post(`${route}/reel`)
        .send({ ...expected, expectedRevision: 2 })
        .expect(200)
    ).body;
    expect(r.instagramPublication).toMatchObject({
      revision: 2,
      format: "reel",
      assets: [{ mimeType: "video/mp4", width: 720, height: 1280 }],
    });
    const bytes = await readFile(
      path.join(mediaDirectory, `${r.instagramPublication.assets[0].mediaId}.mp4`),
    );
    expect(bytes.toString("ascii", 4, 8)).toBe("ftyp");
    await guest.get(sharedChannel.instagram.assets[0].url).expect(410);
    const replacement = await client.post(reviewPath).send({}).expect(201);
    const newReview = `/api/client-review/${replacement.body.token}`;
    const updated = (await guest.get(newReview).expect(200)).body.preview;
    const video = updated.channels.find(
      (c: { platform: string }) => c.platform === "instagram_native",
    ).instagram;
    expect(video.format).toBe("reel");
    const clip = await guest.get(video.assets[0].url).set("Range", "bytes=4-7").expect(206);
    expect(clip.headers["content-range"]).toBe(`bytes 4-7/${bytes.length}`);
    await guest.get(video.assets[0].url).set("Range", "bytes=999999999-").expect(416);
    await client
      .put(`${uri}/reel`)
      .send({ ...reel, caption: "Edited", expectedRevision: 2 })
      .expect(200);
    await guest.get(video.assets[0].url).expect(410);
    await guest.post(`${newReview}/verdict`).send({ verdict: "approved" }).expect(410);
    await client.post(reviewPath).send({}).expect(409);
    const [saved] = await db
      .select()
      .from(schema.adaptations)
      .where(eq(schema.adaptations.id, target.id));
    expect(saved).toMatchObject({
      body: reel.caption,
      status: "pending",
      instagramPublication: r.instagramPublication,
    });
    await client.delete(route).send(expected).expect(409);
    await client
      .delete(route)
      .send({
        ...before,
        expectedBody: reel.caption,
        expectedAssetId: r.instagramPublication.assets[0].mediaId,
      })
      .expect(200);
    expect(
      (await db.select().from(schema.adaptations).where(eq(schema.adaptations.id, target.id)))[0]
        ?.instagramPublication,
    ).toBeNull();
  });
  it("creates independent versions, preserves reordered shots and refuses stale saves and exports", async () => {
    const { client, uri, orgId, brandId, itemId } = await studio();
    const reel = `${uri}/reel`,
      story = `${uri}/stories`;
    const image = await photo(orgId, brandId);
    const initial = { caption: "Edition one", shots: [shot(image), shot()] };
    expect((await client.get(reel).expect(200).expect("Content-Type", /json/)).text).toBe("null");
    const results = await Promise.all(
      [1, 2].map(() => client.put(reel).send({ expectedRevision: 0, ...initial })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body.code).toBe("instagram_studio_changed");
    expect((await client.get(reel).expect(200)).body).toEqual({ revision: 1, ...initial });
    expect((await client.get(story).expect(200)).text).toBe("null");
    const noMedia = await client.post(`${reel}/export`).send({ expectedRevision: 1 }).expect(400);
    expect(noMedia.body.code).toBe("instagram_studio_media_required");
    await client
      .put(story)
      .send({ expectedRevision: 0, ...initial })
      .expect(200);
    const revised = { ...initial, shots: initial.shots.toReversed() };
    await client
      .put(reel)
      .send({ expectedRevision: 1, ...revised })
      .expect(200);
    expect((await client.get(reel).expect(200)).body).toEqual({ revision: 2, ...revised });
    expect((await client.get(story).expect(200)).body).toEqual({ revision: 1, ...initial });
    expect(
      (await client.post(`${reel}/export`).send({ expectedRevision: 1 }).expect(409)).body.code,
    ).toBe("instagram_studio_changed");
    await client.delete(`/api/media/${image}`).expect(409);
    await db
      .update(schema.contentItems)
      .set({ status: "archived", archivedFromStatus: "draft" })
      .where(eq(schema.contentItems.id, itemId));
    expect(
      (await client.post(`${reel}/export`).send({ expectedRevision: 2 }).expect(409)).body.code,
    ).toBe("content_archived");
    await client
      .put(reel)
      .send({ expectedRevision: 2, ...initial })
      .expect(409);
    await client.delete(`/api/brands/${brandId}`).expect(200);
  });
  it("isolates workspaces, brand media and editor permissions", async () => {
    const own = await studio(),
      stranger = await studio();
    const reel = `${own.uri}/reel`;
    const payload = { expectedRevision: 0, caption: "", shots: [shot()] };
    await stranger.client.get(reel).expect(404);
    await stranger.client.put(reel).send(payload).expect(404);
    await stranger.client.post(`${reel}/export`).send({ expectedRevision: 1 }).expect(404);
    await own.client.get(`${own.uri}/feed`).expect(400);
    await own.client
      .put(reel)
      .send({ ...payload, shots: [{ ...shot(), durationSeconds: 16 }] })
      .expect(400);
    const brand = await own.client.post("/api/brands").send({ name: "Other studio" }).expect(201);
    for (const id of [
      await photo(stranger.orgId, stranger.brandId),
      await photo(own.orgId, brand.body.id),
    ]) {
      expect(
        (
          await own.client
            .put(reel)
            .send({ ...payload, shots: [shot(id)] })
            .expect(404)
        ).body.code,
      ).toBe("media_not_found");
    }
    await db
      .update(schema.member)
      .set({ role: "author" })
      .where(eq(schema.member.userId, own.userId));
    await own.client.put(reel).send(payload).expect(404);
    const [member] = await db
      .select({ id: schema.member.id })
      .from(schema.member)
      .where(eq(schema.member.userId, own.userId));
    if (!member) throw new Error("Missing membership");
    await db
      .insert(schema.brandAccess)
      .values({ orgId: own.orgId, brandId: own.brandId, memberId: member.id });
    await own.client.put(reel).send(payload).expect(200);
    await db
      .update(schema.member)
      .set({ role: "unrecognized" })
      .where(eq(schema.member.id, member.id));
    await own.client.post(`${reel}/export`).send({ expectedRevision: 1 }).expect(403);
  });
  it("downloads the saved still Story with its shot list, verifies file bytes and leaves publication unchanged", async () => {
    const { client, uri, orgId, brandId, itemId } = await studio();
    const image = await photo(orgId, brandId);
    const data = { expectedRevision: 0, caption: "Ceramics from our kiln", shots: [shot(image)] };
    await client.put(`${uri}/stories`).send(data).expect(200);
    const bytes = await client
      .post(`${uri}/stories/export`)
      .send({ expectedRevision: 1 })
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res
          .on("data", (part) => chunks.push(Buffer.from(part)))
          .on("end", () => callback(null, Buffer.concat(chunks)));
      })
      .expect(200)
      .expect("Content-Type", /application\/zip/)
      .expect("Cache-Control", /no-store/);
    const files = unzipSync(bytes.body as Buffer);
    expect(Object.keys(files).sort()).toEqual(["01.jpg", "caption.txt", "shot-list.json"]);
    const caption = files["caption.txt"];
    const shotList = files["shot-list.json"];
    if (!caption || !shotList) throw new Error("Missing caption or shot list");
    expect(strFromU8(caption)).toContain(data.caption);
    expect(JSON.parse(strFromU8(shotList))).toEqual([
      { shot: 1, direction: "Pan across the wheel", text: "Clay starts here", durationSeconds: 2 },
    ]);
    expect((await sharp(files["01.jpg"]).metadata()).height).toBe(1280);
    expect((await client.get(`/api/content/${itemId}`).expect(200)).body.status).toBe("draft");
    const mediaFile = path.join(mediaDirectory, `${image}.jpg`);
    const actual = await readFile(mediaFile);
    await writeFile(mediaFile, Buffer.alloc(actual.length));
    const bad = await client
      .post(`${uri}/stories/export`)
      .send({ expectedRevision: 1 })
      .expect(422);
    expect(bad.body.code).toBe("instagram_studio_export_failed");
    expect(JSON.stringify(bad.body)).not.toContain(mediaDirectory);
    await rm(mediaFile);
    expect(
      (await client.post(`${uri}/stories/export`).send({ expectedRevision: 1 }).expect(404)).body
        .code,
    ).toBe("media_not_found");
  });
});
