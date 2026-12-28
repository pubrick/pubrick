import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { schema } from "@pubrick/db";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("Instagram carousel manual working copy", () => {
  let app: INestApplication;
  let db: typeof import("../db").db;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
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
      uri: `/api/content/${post.id}/instagram-carousel`,
    };
  }
  const slides = () =>
    ["Thrown by hand.", "Glazed in the studio."].map((text) => ({
      id: randomUUID(),
      text,
      mediaId: null,
    }));
  async function photo(orgId: string, brandId: string) {
    const [asset] = await db
      .insert(schema.mediaAssets)
      .values({ orgId, brandId, name: "Cup", width: 10, height: 10, byteSize: 100 })
      .returning({ id: schema.mediaAssets.id });
    if (!asset) throw new Error("Missing fixture asset");
    return asset.id;
  }
  it("creates an editable series once and preserves the source and independent decisions", async () => {
    const { client, orgId, brandId, itemId } = await studio();
    const base = `/api/content/${itemId}`;
    const path = `${base}/visual-series`;
    const image = await photo(orgId, brandId);
    const input = {
      formats: ["carousel", "reel", "stories", "linkedin"],
      expectedBodyRevision: 0,
      documentTitle: "Inside the workshop",
      caption: "Glazed",
      slides: slides().map(({ text }, index) => ({ text, mediaId: index === 0 ? image : null })),
    };
    const before = (await client.get(base).expect(200)).body;
    expect((await client.get(path).expect(200)).body).toMatchObject({
      body: before.body,
      saved: [],
      bodyRevision: 0,
    });
    const results = await Promise.all([
      client.post(path).send(input),
      client.post(path).send(input),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect((await client.get(path).expect(200)).body.saved).toEqual(input.formats);
    expect((await client.get(base).expect(200)).body).toEqual(before);
    const carousel = (await client.get(`${base}/instagram-carousel`).expect(200)).body;
    const pdf = (await client.get(`${base}/linkedin-document`).expect(200)).body;
    expect(pdf).toMatchObject({
      reviewed: false,
      pageUrn: null,
      caption: "Glazed",
      slides: input.slides,
      documentTitle: input.documentTitle,
    });
    expect(carousel).toMatchObject({ revision: 1, slides: input.slides });
    expect(carousel.slides[0].id).not.toBe(pdf.slides[0].id);
    for (const format of ["reel", "stories"]) {
      const storyboard = (await client.get(`${base}/instagram-studio/${format}`).expect(200)).body;
      expect(storyboard).toMatchObject({
        revision: 1,
        shots: input.slides.map((s) => ({ ...s, durationSeconds: 3, direction: "" })),
      });
    }
    await client
      .put(`${base}/instagram-carousel`)
      .send({ expectedRevision: 1, caption: "My edits", slides: slides() })
      .expect(200);
    expect((await client.get(`${base}/linkedin-document`)).body).toEqual(pdf);
  });
  it("rolls back a Reel if the PDF cannot use its video", async () => {
    const { client, orgId, brandId, itemId } = await studio();
    const [video] = await db
      .insert(schema.mediaAssets)
      .values({
        orgId,
        brandId,
        kind: "video",
        mimeType: "video/mp4",
        name: "Kiln",
        byteSize: 100,
      })
      .returning({ id: schema.mediaAssets.id });
    if (!video) throw new Error("Missing video fixture");
    const path = `/api/content/${itemId}/visual-series`;
    await client
      .post(path)
      .send({
        formats: ["reel", "linkedin"],
        expectedBodyRevision: 0,
        documentTitle: "Kiln",
        caption: "",
        slides: [
          { text: "First firing", mediaId: video.id },
          { text: "Glaze", mediaId: null },
        ],
      })
      .expect(404);
    expect((await client.get(path).expect(200)).body.saved).toEqual([]);
  });
  it("rejects existing formats and stale or out-of-scope sources", async () => {
    const { client, itemId } = await studio();
    const foreign = await studio();
    const base = `/api/content/${itemId}`;
    const path = `${base}/visual-series`;
    const input = {
      formats: ["carousel", "reel"],
      expectedBodyRevision: 0,
      caption: "Glazed",
      slides: slides().map(({ text, mediaId }) => ({ text, mediaId })),
    };
    await foreign.client.get(path).expect(404);
    await foreign.client.post(path).send(input).expect(404);
    await client
      .post(path)
      .send({ ...input, formats: ["stories", "stories"] })
      .expect(400);
    await client
      .post(path)
      .send({ ...input, formats: ["linkedin"] })
      .expect(400);
    await client
      .post(path)
      .send({ ...input, slides: [input.slides[0], { text: "a".repeat(121), mediaId: null }] })
      .expect(400);
    await client
      .post(path)
      .send({ ...input, expectedBodyRevision: 1 })
      .expect(409);
    const otherPhoto = await photo(foreign.orgId, foreign.brandId);
    await client
      .post(path)
      .send({
        ...input,
        formats: ["stories"],
        slides: input.slides.map((s) => ({ ...s, mediaId: otherPhoto })),
      })
      .expect(404);
    await client
      .post(path)
      .send({ ...input, formats: ["reel"] })
      .expect(201);
    await client.post(path).send(input).expect(409);
    expect((await client.get(path)).body.saved).toEqual(["reel"]);
    expect((await client.get(`${base}/instagram-carousel`)).text).toBe("null");
    await client
      .post(path)
      .send({ ...input, formats: ["carousel"] })
      .expect(201);
    await db
      .update(schema.contentItems)
      .set({ status: "archived", archivedFromStatus: "draft" })
      .where(eq(schema.contentItems.id, itemId));
    await client
      .post(path)
      .send({ ...input, formats: ["stories"] })
      .expect(409);
  });
  it("queues one immutable PDF for an approved Page version without re-sending Instagram", async () => {
    const { client, orgId, brandId, itemId } = await studio();
    const path = `/api/content/${itemId}/linkedin-document`;
    const pageUrn = "urn:li:organization:4321";
    const pageId = randomUUID();
    const page = {
      orgId,
      brandId,
      platform: "linkedin" as const,
      name: "Studio",
      connectionTarget: pageUrn,
      connectionAccount: "Studio",
      connectionExpiresAt: new Date(Date.now() + 3600000),
      credentialsEncrypted: "fixture",
      healthOk: true,
      healthCheckedAt: new Date(),
    };
    const other = await studio();
    const otherPageId = randomUUID();
    await db.insert(schema.channels).values([
      { ...page, id: pageId },
      { ...page, id: otherPageId, orgId: other.orgId, brandId: other.brandId },
    ]);
    const version = {
      documentTitle: "A collection",
      pageUrn,
      slides: slides(),
      caption: "Craft",
      expectedRevision: 0,
    };
    await client.put(path).send(version).expect(200);
    await db
      .update(schema.contentItems)
      .set({ status: "approved" })
      .where(eq(schema.contentItems.id, itemId));
    const action = (name: string, revision = 1) =>
      client.post(`${path}/${name}`).send({ expectedRevision: revision });
    await action("publish").expect(409);
    await action("review").expect(200);
    await action("publish", 2).expect(409);
    const link = `/api/content/${itemId}/client-review-week`;
    const requestReview = () =>
      client.post(link).send({
        items: [{ itemId, day: "2027-01-08", linkedinDocument: true, linkedinRevision: 1 }],
      });
    await requestReview().expect(201);
    for (const actionName of ["pdf", "publish"]) {
      expect((await action(actionName).expect(409)).body.code).toBe("client_review_required");
    }
    await client.delete(`${link}?linkedinDocument=true`).expect(204);
    const preview = await action("pdf")
      .expect(200)
      .expect("Content-Type", /application\/pdf/);
    const jobs = await Promise.all([action("publish"), action("publish")]);
    expect(jobs.map((x) => x.status)).toEqual([200, 200]);
    const delivery = jobs[0]?.body.deliveryItemId;
    expect(delivery).toBeTruthy();
    expect(delivery).not.toBe(itemId);
    expect(jobs[1]?.body.deliveryItemId).toBe(delivery);
    expect((await requestReview().expect(409)).body.code).toBe("linkedin_delivery_locked");
    const rows = await db
      .select({
        id: schema.linkedinDocumentDeliveries.deliveryItemId,
        bytes: schema.linkedinDocumentDeliveries.pdf,
        revision: schema.linkedinDocumentDeliveries.revision,
      })
      .from(schema.linkedinDocumentDeliveries)
      .where(eq(schema.linkedinDocumentDeliveries.orgId, orgId));
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(delivery);
    expect(rows[0]?.bytes.slice(0, 5).toString()).toBe("%PDF-");
    expect(rows[0]?.bytes.equals(preview.body)).toBe(true);
    expect((await client.get(path).expect(200)).body.deliveryItemId).toBe(delivery);
    const delivered = (await client.get(`/api/content/${delivery}`).expect(200)).body;
    expect(delivered).toMatchObject({
      status: "approved",
      body: "Craft",
      adaptations: [{ status: "queued" }],
      linkedinDelivery: { sourceItemId: itemId, revision: 1 },
    });
    expect(delivered.adaptations).toHaveLength(1);
    expect((await client.get(`/api/content/${itemId}`)).body.status).toBe("approved");
    await client
      .put(path)
      .send({ ...version, caption: "Changed", expectedRevision: 1 })
      .expect(200);
    expect((await client.get(path)).body.deliveryItemId).toBeFalsy();
    await action("publish", 2).expect(409);
    await db
      .update(schema.contentItems)
      .set({ status: "failed" })
      .where(eq(schema.contentItems.id, delivery));
    const edit = await client
      .patch(`/api/content/${delivery}`)
      .send({ body: "Replace after failure" })
      .expect(409);
    expect(edit.body.code).toBe("linkedin_delivery_locked");
    // Deleting a Page cascades its adaptations but preserves the immutable receipt.
    const removed = await db
      .delete(schema.channels)
      .where(eq(schema.channels.id, pageId))
      .returning({ id: schema.channels.id });
    expect(removed).toEqual([{ id: pageId }]);
    expect(
      await db
        .select({ id: schema.channels.id })
        .from(schema.channels)
        .where(eq(schema.channels.id, otherPageId)),
    ).toEqual([{ id: otherPageId }]);
    const receipt = await client
      .get(`/api/content/${delivery}/linkedin-document/receipt`)
      .expect(200);
    expect(receipt.body.equals(preview.body)).toBe(true);
    await client.get(`${path}/receipt`).expect(404);
    await action("publish").expect(409);
  });
  it("reviews a separate PDF revision, checks the company and leaves Instagram approved", async () => {
    const { client, uri, orgId, brandId, itemId, userId } = await studio();
    const pdf = `/api/content/${itemId}/linkedin-document`;
    const original = { caption: "Glazed", slides: slides() };
    await client
      .put(uri)
      .send({ ...original, expectedRevision: 0 })
      .expect(200);
    await db
      .update(schema.contentItems)
      .set({ status: "approved" })
      .where(eq(schema.contentItems.id, itemId));
    expect((await client.get(pdf).expect(200)).text).toBe("null");
    const pageUrn = "urn:li:organization:42";
    const copy = {
      ...original,
      caption: "A workshop tour",
      documentTitle: "Making cups",
      pageUrn,
      expectedRevision: 0,
    };
    await client
      .put(pdf)
      .send({ ...copy, pageUrn: "urn:li:person:42" })
      .expect(400);
    await client
      .put(pdf)
      .send({ ...copy, reviewed: true })
      .expect(400);
    for (const invalid of [
      { documentTitle: "a\0b" },
      { caption: "a\0b" },
      { slides: copy.slides.map((s) => ({ ...s, text: "a\0b" })) },
    ]) {
      await client
        .put(pdf)
        .send({ ...copy, ...invalid })
        .expect(400);
    }
    const foreign = await studio();
    const page = {
      orgId,
      brandId,
      platform: "linkedin" as const,
      name: "My channel",
      connectionTarget: pageUrn,
      connectionAccount: "Studio",
      connectionExpiresAt: new Date(Date.now() + 3600000),
      credentialsEncrypted: "private",
      healthOk: true,
      healthCheckedAt: new Date(),
    };
    await db
      .insert(schema.channels)
      .values({ ...page, orgId: foreign.orgId, brandId: foreign.brandId });
    await client.put(pdf).send(copy).expect(404);
    await db.insert(schema.channels).values(page);
    const jpg = await sharp({ create: { width: 64, height: 64, channels: 3, background: "blue" } })
      .jpeg()
      .toBuffer();
    const image = (
      await client.post(`/api/media?brandId=${brandId}`).attach("file", jpg, "bowl.jpg").expect(201)
    ).body.id;
    const edited = { ...copy, slides: copy.slides.map((s) => ({ ...s, mediaId: image })) };
    const saved = await client.put(pdf).send(edited).expect(200);
    expect(saved.body).toMatchObject({ revision: 1, reviewed: false, pageUrn, pageName: "Studio" });
    expect(saved.text).not.toContain("private");
    await foreign.client.get(pdf).expect(404);
    await foreign.client
      .put(pdf)
      .send({ ...copy, pageUrn: null, expectedRevision: 1 })
      .expect(404);
    await foreign.client.post(`${pdf}/review`).send({ expectedRevision: 1 }).expect(404);
    await foreign.client.post(`${pdf}/export`).send({ expectedRevision: 1 }).expect(404);
    await client.delete(`/api/media/${image}`).expect(409);
    const check = (action: string, expectedRevision = 1) =>
      client.post(`${pdf}/${action}`).send({ expectedRevision });
    await check("export").expect(409);
    await check("review", 2).expect(409);
    await check("review").expect(200);
    await check("export").expect(200);
    expect((await client.get(pdf)).body.reviewed).toBe(true);
    await db
      .update(schema.channels)
      .set({ credentialsEncrypted: null })
      .where(eq(schema.channels.brandId, brandId));
    await check("export").expect(404);
    await client
      .put(pdf)
      .send({ ...copy, pageUrn: null, expectedRevision: 1 })
      .expect(200);
    await check("export", 2).expect(409);
    await check("review").expect(409);
    await client.delete(`/api/media/${image}`).expect(204);
    expect((await client.get(uri)).body).toEqual({ revision: 1, ...original });
    expect((await client.get(`/api/content/${itemId}`)).body.status).toBe("approved");
    const [member] = await db
      .update(schema.member)
      .set({ role: "author" })
      .where(eq(schema.member.userId, userId))
      .returning({ id: schema.member.id });
    if (!member) throw new Error("Missing member");
    await db.insert(schema.brandAccess).values({ orgId, brandId, memberId: member.id });
    await check("review", 2).expect(403);
  });
  it("creates exactly once, replaces in order and leaves approved post data independent", async () => {
    const { client, uri, orgId, brandId, itemId } = await studio();
    const absent = await client.get(uri).expect(200).expect("Content-Type", /json/);
    expect(absent.text).toBe("null");
    const image = await photo(orgId, brandId);
    const [cover, detail] = slides();
    if (!cover || !detail) throw new Error("Missing fixture slide");
    const first = { caption: "Handmade stoneware", slides: [{ ...cover, mediaId: image }, detail] };
    const results = await Promise.all(
      [1, 2].map(() => client.put(uri).send({ expectedRevision: 0, ...first })),
    );
    expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
    expect(results.find((result) => result.status === 409)?.body.code).toBe(
      "instagram_carousel_changed",
    );
    expect((await client.get(uri).expect(200)).body).toEqual({ revision: 1, ...first });
    expect((await client.delete(`/api/media/${image}`).expect(409)).body.code).toBe("media_in_use");
    const revised = {
      caption: "Handmade stoneware",
      slides: [{ ...detail, text: "Glazed by hand." }, cover],
    };
    await client
      .put(uri)
      .send({ expectedRevision: 1, ...revised })
      .expect(200);
    await client
      .put(uri)
      .send({ expectedRevision: 1, ...first })
      .expect(409);
    expect((await client.get(uri).expect(200)).body).toEqual({ revision: 2, ...revised });
    expect((await client.get(`/api/content/${itemId}`).expect(200)).body.body).toBe(
      "Thrown by hand.",
    );
    await client.delete(`/api/media/${image}`).expect(204);
    await db
      .update(schema.contentItems)
      .set({ status: "archived", archivedFromStatus: "draft" })
      .where(eq(schema.contentItems.id, itemId));
    const frozen = await client
      .put(uri)
      .send({ expectedRevision: 2, ...revised })
      .expect(409);
    expect(frozen.body.code).toBe("content_archived");
    expect((await client.get(uri).expect(200)).body).toEqual({ revision: 2, ...revised });
    await db.delete(schema.contentItems).where(eq(schema.contentItems.id, itemId));
    expect(
      await db
        .select({ id: schema.instagramCarouselSlides.id })
        .from(schema.instagramCarouselSlides)
        .where(eq(schema.instagramCarouselSlides.contentItemId, itemId)),
    ).toEqual([]);
  });
  it("enforces persisted bounds even on direct writes", async () => {
    const { client, uri, itemId } = await studio();
    const content = slides();
    await client
      .put(uri)
      .send({ expectedRevision: 0, caption: "Clay", slides: content })
      .expect(200);
    const projects = schema.instagramCarousels;
    for (const [invalid, constraint] of [
      [{ revision: 0 }, "instagram_carousels_revision_check"],
      [{ caption: "x".repeat(2201) }, "instagram_carousels_caption_check"],
    ] as const) {
      await expect(
        db.update(projects).set(invalid).where(eq(projects.contentItemId, itemId)),
      ).rejects.toMatchObject({ cause: { code: "23514", constraint } });
    }
    const stored = schema.instagramCarouselSlides;
    for (const [invalid, constraint] of [
      [{ position: 10 }, "instagram_carousel_slides_position_check"],
      [{ text: "x".repeat(141) }, "instagram_carousel_slides_text_check"],
    ] as const) {
      await expect(
        db.update(stored).set(invalid).where(eq(stored.contentItemId, itemId)),
      ).rejects.toMatchObject({ cause: { code: "23514", constraint } });
    }
    expect((await client.get(uri).expect(200)).body.slides).toEqual(content);
  });
  it.each(["brand", "organization"])(
    "deletes %s with a carousel using its own photo",
    async (kind) => {
      const { client, orgId, brandId, uri, itemId } = await studio();
      const image = await photo(orgId, brandId);
      await client
        .put(uri)
        .send({
          expectedRevision: 0,
          caption: "Clay",
          slides: slides().map((slide) => ({ ...slide, mediaId: image })),
        })
        .expect(200);
      if (kind === "brand") await client.delete(`/api/brands/${brandId}`).expect(200);
      else await db.delete(schema.organization).where(eq(schema.organization.id, orgId));
      expect(
        await db
          .select({ id: schema.instagramCarouselSlides.id })
          .from(schema.instagramCarouselSlides)
          .where(eq(schema.instagramCarouselSlides.contentItemId, itemId)),
      ).toEqual([]);
    },
  );
  it("keeps content and images inside their organization and brand and checks membership", async () => {
    const own = await studio();
    const other = await studio();
    const payload = { expectedRevision: 0, caption: "", slides: slides() };
    await other.client.put(other.uri).send(payload).expect(200);
    await own.client.get(other.uri).expect(404);
    await other.client.get(own.uri).expect(404);
    await other.client.put(own.uri).send(payload).expect(404);
    const foreignBrand = await own.client
      .post("/api/brands")
      .send({ name: "Other studio" })
      .expect(201);
    const extraAssets = [
      await photo(other.orgId, other.brandId),
      await photo(own.orgId, foreignBrand.body.id),
    ];
    const [clip] = await db
      .insert(schema.mediaAssets)
      .values({
        orgId: own.orgId,
        brandId: own.brandId,
        name: "Clip",
        kind: "video",
        mimeType: "video/mp4",
        byteSize: 1010,
      })
      .returning({ id: schema.mediaAssets.id });
    if (!clip) throw new Error("Missing fixture video");
    for (const mediaId of [...extraAssets, clip.id]) {
      const refused = await own.client
        .put(own.uri)
        .send({ ...payload, slides: payload.slides.map((slide) => ({ ...slide, mediaId })) })
        .expect(404);
      expect(refused.body.code).toBe("media_not_found");
    }
    expect((await own.client.get(own.uri)).text).toBe("null");
    await own.client
      .put(own.uri)
      .send({ ...payload, slides: [payload.slides[0]] })
      .expect(400);
    await db
      .update(schema.member)
      .set({ role: "author" })
      .where(eq(schema.member.userId, own.userId));
    await own.client.get(own.uri).expect(404);
    await own.client.put(own.uri).send(payload).expect(404);
    const [member] = await db
      .select({ id: schema.member.id })
      .from(schema.member)
      .where(eq(schema.member.userId, own.userId));
    if (!member) throw new Error("Missing fixture member");
    await db
      .insert(schema.brandAccess)
      .values({ orgId: own.orgId, brandId: own.brandId, memberId: member.id });
    await own.client.put(own.uri).send(payload).expect(200);
    await db
      .update(schema.member)
      .set({ role: "unrecognized" })
      .where(eq(schema.member.id, member.id));
    await own.client
      .put(own.uri)
      .send({ ...payload, expectedRevision: 1 })
      .expect(403);
  });
});
