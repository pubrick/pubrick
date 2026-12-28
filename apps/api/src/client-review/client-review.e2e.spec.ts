import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { schema } from "@pubrick/db";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("client approval links", () => {
  let app: INestApplication;
  let mediaDir: string;

  beforeAll(async () => {
    mediaDir = await mkdtemp(path.join(tmpdir(), "pubrick-client-review-media-"));
    process.env.MEDIA_STORAGE_DIR = mediaDir;
    process.env.DATABASE_URL = url as string;
    process.env.BETTER_AUTH_SECRET ??= "pubrick-test-secret";
    process.env.APP_ENCRYPTION_KEY ??= "6DGyBr9BbF2sVZmyO8dQ7HkNq1w4x5z6A7B8C9D0E1E=";
    const { AppModule } = await import("../app.module");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    app.setGlobalPrefix("api");
    await app.init();
    await app.listen(0);
  });

  afterAll(async () => {
    await app?.close();
    await rm(mediaDir, { recursive: true, force: true });
  });

  async function orgAgent() {
    const agent = request.agent(app.getHttpServer());
    const suffix = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
    await agent
      .post("/api/auth/sign-up/email")
      .send({ email: `review${suffix}@example.com`, password: "password1234", name: "Editor" })
      .expect(200);
    const org = await agent
      .post("/api/auth/organization/create")
      .send({ name: `Review ${suffix}`, slug: `review-${suffix}` })
      .expect(200);
    await agent
      .post("/api/auth/organization/set-active")
      .send({ organizationId: org.body.id })
      .expect(200);
    return agent;
  }

  async function draft(agent: request.Agent) {
    const brand = await agent.post("/api/brands").send({ name: "Example" }).expect(201);
    const channel = await agent
      .post("/api/channels")
      .send({
        brandId: brand.body.id,
        platform: "telegram",
        name: "Updates",
        credentials: { botToken: "123:abc", chatId: "-1001234567890" },
      })
      .expect(201);
    const item = await agent
      .post("/api/content")
      .send({
        brandId: brand.body.id,
        title: "Launch",
        body: "Saved body",
        channelIds: [channel.body.id],
      })
      .expect(201);
    return { itemId: item.body.id as string, brandId: brand.body.id as string };
  }

  async function instagramWeek(owner: request.Agent) {
    const brand = await owner.post("/api/brands").send({ name: "Studio" }).expect(201);
    const channel = await owner
      .post("/api/channels")
      .send({ brandId: brand.body.id, platform: "instagram", name: "Studio" })
      .expect(201);
    async function createItem(day: string) {
      const result = await owner
        .post("/api/content")
        .send({ brandId: brand.body.id, body: day, channelIds: [channel.body.id] })
        .expect(201);
      return { itemId: result.body.id as string, day };
    }
    const monday = await createItem("2027-01-04");
    const friday = await createItem("2027-01-08");
    return {
      brandId: brand.body.id as string,
      monday,
      friday,
      items: [friday, monday],
      route: `/api/content/${friday.itemId}/client-review-week`,
    };
  }

  it("scopes PDF media, approval and rotation to one Page and revision, independently of Instagram", async () => {
    const { db } = await import("../db");
    const { requireLinkedinClientApproval } = await import("./linkedin-review");
    const owner = await orgAgent();
    const guest = request(app.getHttpServer());
    const { route, friday, monday, brandId } = await instagramWeek(owner);
    const { itemId } = friday;
    const base = `/api/content/${itemId}`;
    const pdf = `${base}/linkedin-document`;
    const status = `${base}/client-review-link`;
    const query = "?linkedinDocument=true";
    const [item] = await db
      .select({ orgId: schema.contentItems.orgId })
      .from(schema.contentItems)
      .where(eq(schema.contentItems.id, itemId));
    if (!item) throw new Error("Missing source");
    const { orgId } = item;
    const pageUrn = "urn:li:organization:42";
    const [page] = await db
      .insert(schema.channels)
      .values({
        orgId,
        brandId,
        platform: "linkedin",
        name: "Internal only",
        connectionTarget: pageUrn,
        connectionAccount: "Workshop",
        connectionExpiresAt: new Date(Date.now() + 3600000),
        credentialsEncrypted: "private",
      })
      .returning();
    if (!page) throw new Error("Missing page");
    const photo = await sharp({
      create: { width: 64, height: 64, channels: 3, background: "blue" },
    })
      .jpeg()
      .toBuffer();
    const upload = await owner
      .post(`/api/media?brandId=${brandId}`)
      .attach("file", photo, "studio.jpg")
      .expect(201);
    const copy = {
      caption: "Making cups",
      documentTitle: "Workshop tour",
      pageUrn,
      slides: [
        { id: randomUUID(), text: "Day one", mediaId: upload.body.id },
        { id: randomUUID(), text: "Day two", mediaId: null },
      ],
    };
    await owner
      .put(pdf)
      .send({ ...copy, expectedRevision: 0 })
      .expect(200);
    const document = { ...friday, linkedinDocument: true, linkedinRevision: 1 };
    await owner
      .post(route)
      .send({ items: [{ ...document, linkedinRevision: 2 }] })
      .expect(409);
    const original = await owner.post(status).send({}).expect(201);
    const created = await owner
      .post(route)
      .send({ items: [document, monday] })
      .expect(201);
    const week = `/api/client-review/${created.body.token}/week`;
    const [sibling, child] = (await guest.get(week).expect(200)).body.items;
    expect(child.linkedinDocument).toBe(true);
    const url = `/api/client-review/${child.token}`;
    const preview = await guest.get(url).expect(200);
    expect(preview.body.preview).toEqual({
      title: copy.documentTitle,
      body: copy.caption,
      channels: [],
      images: [],
      videoUrl: null,
      coverUrl: null,
      linkedinDocument: {
        revision: 1,
        pageName: "Workshop",
        pageId: "42",
        slides: [
          { text: "Day one", hasImage: true },
          { text: "Day two", hasImage: false },
        ],
      },
    });
    for (const secret of [upload.body.id, itemId, "Internal only", "private", friday.day])
      expect(preview.text).not.toContain(secret);
    const picture = await guest.get(`${url}/linkedin/0`).expect(200);
    expect(picture.headers["cache-control"]).toContain("no-store");
    expect(picture.headers["content-type"]).toContain("image/jpeg");
    expect(await sharp(picture.body).metadata()).toMatchObject({ width: 1080, height: 1350 });
    await guest.get(`${url}/linkedin/1`).expect(200);
    await guest.get(`${url}/linkedin/2`).expect(404);
    await guest.get(`${url}/cover`).expect(410);
    await guest.get(`/api/client-review/${original.body.token}/linkedin/0`).expect(410);
    const gate = () => db.transaction((tx) => requireLinkedinClientApproval(tx, orgId, itemId));
    await expect(gate()).rejects.toMatchObject({ status: 409 });
    await guest.post(`${url}/verdict`).send({ verdict: "approved" }).expect(200);
    await gate();
    expect((await owner.get(status + query).expect(200)).body.status).toBe("approved");
    expect((await owner.get(status).expect(200)).body.status).toBe("pending");
    expect((await owner.get(pdf).expect(200)).body.reviewed).toBe(false);
    await owner.post(`${base}/approve`).send({}).expect(409);
    await owner
      .put(pdf)
      .send({ ...copy, expectedRevision: 1 })
      .expect(200);
    await expect(gate()).rejects.toMatchObject({ status: 409 });
    await guest.get(`${url}/linkedin/0`).expect(410);
    await owner.post(`${route}/refresh${query}`).send({ expectedRevision: 1 }).expect(409);
    await owner.post(`${route}/refresh${query}`).send({ expectedRevision: 2 }).expect(204);
    const refreshed = (await guest.get(week).expect(200)).body.items;
    expect(refreshed[0]).toEqual(sibling);
    const updated = `/api/client-review/${refreshed[1].token}`;
    expect((await guest.get(updated).expect(200)).body.preview.linkedinDocument.revision).toBe(2);
    await db
      .update(schema.channels)
      .set({ connectionAccount: "Different name" })
      .where(eq(schema.channels.id, page.id));
    await guest.post(`${updated}/verdict`).send({ verdict: "approved" }).expect(410);
    expect((await owner.get(status + query).expect(200)).body.status).toBe("stale");
    await owner.delete(route + query).expect(204);
    await guest.get(week).expect(410);
    await guest.get(`/api/client-review/${original.body.token}`).expect(200);
    await gate();
  });

  it("keeps decisions separate in a mixed week even after the source leaves the queue", async () => {
    const owner = await orgAgent();
    const guest = request(app.getHttpServer());
    const { route, friday, monday } = await instagramWeek(owner);
    const base = `/api/content/${friday.itemId}`;
    const pdf = `${base}/linkedin-document`;
    const copy = {
      caption: "Behind the scenes",
      documentTitle: "Workshop",
      pageUrn: null,
      slides: ["First", "Second"].map((text) => ({ id: randomUUID(), text, mediaId: null })),
    };
    await owner
      .put(pdf)
      .send({ ...copy, expectedRevision: 0 })
      .expect(200);
    const document = { ...friday, day: monday.day, linkedinDocument: true, linkedinRevision: 1 };
    const created = await owner
      .post(route)
      .send({ items: [friday, document] })
      .expect(201);
    const rows = (await owner.get("/api/content").expect(200)).body;
    const listed = rows.find((item: { id: string }) => item.id === friday.itemId);
    expect(listed).toMatchObject({
      reviewDay: friday.day,
      linkedinReviewDay: monday.day,
      linkedinReviewDocument: { revision: 1, title: copy.documentTitle, pageName: null },
    });
    const week = `/api/client-review/${created.body.token}/week`;
    const [child, original] = (await guest.get(week).expect(200)).body.items;
    const originalUrl = `/api/client-review/${original.token}`;
    const childUrl = `/api/client-review/${child.token}`;
    await guest.post(`${originalUrl}/verdict`).send({ verdict: "approved" }).expect(200);
    await owner.post(`${base}/approve`).send({}).expect(200);
    await guest.get(originalUrl).expect(410);
    await guest.get(childUrl).expect(200);
    await guest
      .post(`${childUrl}/verdict`)
      .send({ verdict: "changes_requested", comment: "Page 1" })
      .expect(200);
    const status = `${base}/client-review-link`;
    expect((await owner.get(status).expect(200)).body.status).toBe("approved");
    expect((await owner.get(`${status}?linkedinDocument=true`).expect(200)).body.status).toBe(
      "changes_requested",
    );
    await owner.delete(`${route}?linkedinDocument=true`).expect(204);
    await guest.get(week).expect(410);
    await guest.get(childUrl).expect(410);
  });

  it("uses a separate capability per day, rotates just the changed draft, and revokes the whole week", async () => {
    const owner = await orgAgent();
    const { items, route, monday, friday } = await instagramWeek(owner);
    const created = await owner.post(route).send({ items, expiresInHours: 24 }).expect(201);
    const guest = request(app.getHttpServer());
    const base = `/api/client-review/${created.body.token}`;
    await owner.delete(`/api/content/${friday.itemId}/client-review-link`).expect(409);
    const week = await guest.get(`${base}/week`).expect(200);
    expect(week.headers["cache-control"]).toContain("no-store");
    expect(week.headers["referrer-policy"]).toBe("no-referrer");
    expect(week.headers["x-robots-tag"]).toContain("noindex");
    expect(week.body).toEqual({
      expiresAt: created.body.expiresAt,
      items: [
        { day: monday.day, token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) },
        { day: friday.day, token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) },
      ],
    });
    const [first, second] = week.body.items;
    const mondayUrl = `/api/client-review/${first.token}`;
    const fridayUrl = `/api/client-review/${second.token}`;
    await guest.get(base).expect(404);
    await guest.get(`${mondayUrl}/week`).expect(404);
    expect((await guest.get(mondayUrl).expect(200)).body.preview.body).toBe(monday.day);
    expect((await guest.get(fridayUrl).expect(200)).body.preview.body).toBe(friday.day);
    await guest.post(`${mondayUrl}/verdict`).send({ verdict: "approved" }).expect(200);
    const mondayStatus = `/api/content/${monday.itemId}/client-review-link`;
    expect((await owner.get(mondayStatus).expect(200)).body).toMatchObject({
      status: "approved",
      reviewDay: monday.day,
    });
    await owner.post(`/api/content/${friday.itemId}/approve`).send({}).expect(409);
    await owner.post(`${route}/refresh`).send({}).expect(409);
    await owner.patch(`/api/content/${friday.itemId}`).send({ body: "Edited" }).expect(200);
    expect((await guest.get(`${base}/week`).expect(200)).body.items).toEqual([
      first,
      { day: friday.day, token: null },
    ]);
    await guest.get(fridayUrl).expect(410);
    await owner.post(`${route}/refresh`).send({}).expect(204);
    const refreshed = await guest.get(`${base}/week`).expect(200);
    expect(refreshed.body.items[0]).toEqual(first);
    expect(refreshed.body.expiresAt).toEqual(created.body.expiresAt);
    const updatedUrl = `/api/client-review/${refreshed.body.items[1].token}`;
    expect((await guest.get(updatedUrl).expect(200)).body.preview.body).toBe("Edited");
    await guest.post(`${fridayUrl}/verdict`).send({ verdict: "approved" }).expect(410);
    await guest
      .post(`${updatedUrl}/verdict`)
      .send({ verdict: "changes_requested", comment: "New caption" })
      .expect(200);
    expect((await owner.get(mondayStatus).expect(200)).body.status).toBe("approved");
    await owner.post(`/api/content/${monday.itemId}/approve`).send({}).expect(200);
    expect((await guest.get(`${base}/week`).expect(200)).body.items[0]).toEqual({
      day: monday.day,
      token: null,
      closed: true,
    });
    await owner.delete(route).expect(204);
    await guest.get(`${base}/week`).expect(410);
    await guest.get(updatedUrl).expect(410);
    const revoked = (await owner.get(mondayStatus).expect(200)).body;
    expect(revoked.status).toBe("revoked");
    expect(revoked).not.toHaveProperty("reviewDay");
  });

  it("stores only hashes and keeps the original week usable while its signing key is retained", async () => {
    const owner = await orgAgent();
    const { items, route, monday } = await instagramWeek(owner);
    const created = await owner.post(route).send({ items }).expect(201);
    const guest = request(app.getHttpServer());
    const week = `/api/client-review/${created.body.token}/week`;
    const initial = (await guest.get(week).expect(200)).body;
    const { db } = await import("../db");
    const { env } = await import("../env");
    const links = schema.clientReviewLinks;
    const [stored] = await db
      .select({ parent: links.seriesHash, child: links.tokenHash })
      .from(links)
      .where(eq(links.contentItemId, monday.itemId));
    expect(stored).toEqual({
      parent: createHash("sha256").update(created.body.token).digest("hex"),
      child: createHash("sha256").update(initial.items[0].token).digest("hex"),
    });
    const old = env.APP_ENCRYPTION_KEY;
    try {
      env.APP_ENCRYPTION_KEY = `${randomBytes(32).toString("base64")},${old}`;
      expect((await guest.get(week).expect(200)).body).toEqual(initial);
    } finally {
      env.APP_ENCRYPTION_KEY = old;
    }
  });

  it("rejects mixed brands, foreign items and existing links without starting a partial week", async () => {
    const owner = await orgAgent();
    const outsider = await orgAgent();
    const { items, route, monday, friday } = await instagramWeek(owner);
    const otherBrand = await instagramWeek(owner);
    const otherOrg = await instagramWeek(outsider);
    await owner
      .post(route)
      .send({ items: [monday, friday] })
      .expect(400);
    await owner
      .post(route)
      .send({ items: [friday, otherBrand.monday] })
      .expect(409);
    await owner
      .post(route)
      .send({ items: [friday, otherOrg.monday] })
      .expect(404);
    const ordinary = await draft(owner);
    await owner
      .post(`/api/content/${ordinary.itemId}/client-review-week`)
      .send({ items: [{ itemId: ordinary.itemId, day: monday.day }] })
      .expect(409);
    const single = await owner
      .post(`/api/content/${monday.itemId}/client-review-link`)
      .send({})
      .expect(201);
    await owner.post(route).send({ items }).expect(409);
    await request(app.getHttpServer()).get(`/api/client-review/${single.body.token}`).expect(200);
    expect(
      (await owner.get(`/api/content/${friday.itemId}/client-review-link`).expect(200)).body.status,
    ).toBe("none");
  });

  it("serializes overlapping weeks in opposite order without replacing the winning link", async () => {
    const owner = await orgAgent();
    const { items, route, monday, friday } = await instagramWeek(owner);
    const attempts = await Promise.all([
      owner.post(route).send({ items }),
      owner
        .post(`/api/content/${monday.itemId}/client-review-week`)
        .send({ items: [monday, friday] }),
    ]);
    expect(attempts.map((r) => r.status).sort()).toEqual([201, 409]);
    await owner.post(`/api/content/${monday.itemId}/client-review-link`).send({}).expect(409);
    const token = attempts.find((r) => r.status === 201)?.body.token;
    const guest = request(app.getHttpServer());
    const week = await guest.get(`/api/client-review/${token}/week`).expect(200);
    expect(week.body.items).toHaveLength(2);
    const { db } = await import("../db");
    await db
      .update(schema.clientReviewLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.clientReviewLinks.contentItemId, friday.itemId));
    await owner.patch(`/api/content/${friday.itemId}`).send({ body: "Changed" }).expect(200);
    await owner.post(`${route}/refresh`).send({}).expect(410);
  });

  it("binds Stories to the saved revision and protects only the active review's rendered files", async () => {
    const owner = await orgAgent();
    const { route, friday, monday, brandId } = await instagramWeek(owner);
    const photo = await sharp({
      create: { width: 64, height: 64, channels: 3, background: "blue" },
    })
      .jpeg()
      .toBuffer();
    const upload = await owner
      .post(`/api/media?brandId=${brandId}`)
      .attach("file", photo, "studio.jpg")
      .expect(201);
    const studio = `/api/content/${friday.itemId}/instagram-studio/stories`;
    const shots = [
      {
        id: randomUUID(),
        text: "Shop now",
        direction: "Private notes",
        mediaId: upload.body.id,
        durationSeconds: 2,
      },
    ];
    await owner.put(studio).send({ expectedRevision: 0, caption: "Opening", shots }).expect(200);
    const post = (await owner.get(`/api/content/${friday.itemId}`).expect(200)).body;
    await owner
      .patch(`/api/content/${friday.itemId}/adaptations/${post.adaptations[0].id}`)
      .send({ body: "Manual channel text" })
      .expect(200);
    const withStory = { ...friday, stories: true };
    const before = (await readdir(mediaDir)).sort();
    await owner
      .post(route)
      .send({ items: [withStory, { ...monday, stories: true }] })
      .expect(409);
    expect((await readdir(mediaDir)).sort()).toEqual(before);
    const created = await owner
      .post(route)
      .send({ items: [withStory] })
      .expect(201);
    const guest = request(app.getHttpServer());
    const week = `/api/client-review/${created.body.token}/week`;
    const [item] = (await guest.get(week).expect(200)).body.items;
    const base = `/api/client-review/${item.token}`;
    const { preview } = (await guest.get(base).expect(200)).body;
    expect(preview.body).toBe(friday.day);
    expect(preview.channels).toEqual([
      {
        name: "Studio",
        platform: "instagram",
        body: "Manual channel text",
        instagram: {
          caption: "Opening",
          format: "stories",
          assets: [{ url: `${base}/instagram/0/0`, mimeType: "image/jpeg" }],
        },
      },
    ]);
    expect(JSON.stringify(preview)).not.toContain("Private notes");
    expect(JSON.stringify(preview)).not.toContain(upload.body.id);
    const asset = preview.channels[0].instagram.assets[0];
    const file = await guest.get(asset.url).expect(200);
    expect(await sharp(file.body).metadata()).toMatchObject({ width: 720, height: 1280 });
    const { db } = await import("../db");
    const [row] = await db
      .select({ story: schema.clientReviewLinks.storyReview })
      .from(schema.clientReviewLinks)
      .where(eq(schema.clientReviewLinks.contentItemId, friday.itemId));
    const rendered = row?.story?.assets[0]?.mediaId;
    if (!rendered) throw new Error("Missing rendered Story");
    await owner.delete(`/api/media/${rendered.toUpperCase()}`).expect(409);
    await guest.post(`${base}/verdict`).send({ verdict: "approved" }).expect(200);
    await owner
      .put(studio)
      .send({ expectedRevision: 1, caption: "Later opening", shots })
      .expect(200);
    expect(
      (await owner.get(`/api/content/${friday.itemId}/client-review-link`).expect(200)).body.status,
    ).toBe("stale");
    const blocked = await owner.post(`/api/content/${friday.itemId}/approve`).send({}).expect(409);
    expect(blocked.body.code).toBe("client_review_required");
    expect((await guest.get(week).expect(200)).body.items).toEqual([
      { day: friday.day, token: null },
    ]);
    await guest.get(asset.url).expect(410);
    await owner.post(`${route}/refresh`).send({}).expect(204);
    const [updated] = (await guest.get(week).expect(200)).body.items;
    const revised = await guest.get(`/api/client-review/${updated.token}`).expect(200);
    expect(revised.body.status).toBe("pending");
    expect(revised.body.preview.channels[0].body).toBe("Manual channel text");
    expect(revised.body.preview.channels[0].instagram.caption).toBe("Later opening");
    await owner.delete(`/api/media/${rendered}`).expect(204);
    await guest.get(revised.body.preview.channels[0].instagram.assets[0].url).expect(200);
  });

  it("allows an admin to manage a week and refuses a regular workspace member", async () => {
    const owner = await orgAgent();
    const { route, items, brandId } = await instagramWeek(owner);
    const { db } = await import("../db");
    const [brand] = await db
      .select({ orgId: schema.brands.orgId })
      .from(schema.brands)
      .where(eq(schema.brands.id, brandId));
    if (!brand) throw new Error("Missing test brand");
    const role = (role: string) =>
      db.update(schema.member).set({ role }).where(eq(schema.member.organizationId, brand.orgId));
    await role("member");
    await owner.post(route).send({ items }).expect(403);
    await role("admin");
    await owner.post(route).send({ items }).expect(201);
    await role("member");
    await owner.post(`${route}/refresh`).send({}).expect(403);
    await owner.delete(route).expect(403);
    await role("admin");
    await owner.delete(route).expect(204);
  });

  it("requires the guest decision before internal approval and keeps it final", async () => {
    const owner = await orgAgent();
    const { itemId } = await draft(owner);
    const created = await owner
      .post(`/api/content/${itemId}/client-review-link`)
      .send({})
      .expect(201);
    const token = created.body.token as string;
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(created.body.status).toBe("pending");
    const guest = request(app.getHttpServer());
    const preview = await guest.get(`/api/client-review/${token}`).expect(200);
    expect(preview.headers["cache-control"]).toContain("no-store");
    expect(preview.headers["referrer-policy"]).toBe("no-referrer");
    expect(preview.body.preview).toMatchObject({
      title: "Launch",
      body: "Saved body",
      channels: [{ platform: "telegram", name: "Updates", body: "Saved body" }],
    });
    const blocked = await owner.post(`/api/content/${itemId}/approve`).send({}).expect(409);
    expect(blocked.body.code).toBe("client_review_required");
    await guest
      .post(`/api/client-review/${token}/verdict`)
      .send({ verdict: "changes_requested", comment: "Correct the date" })
      .expect(200);
    await guest
      .post(`/api/client-review/${token}/verdict`)
      .send({ verdict: "approved" })
      .expect(409);
    const status = await owner.get(`/api/content/${itemId}/client-review-link`).expect(200);
    expect(status.body).toMatchObject({
      status: "changes_requested",
      comment: "Correct the date",
    });
    await owner.post(`/api/content/${itemId}/approve`).send({}).expect(409);

    const replacement = await owner
      .post(`/api/content/${itemId}/client-review-link`)
      .send({ expiresInHours: 24 })
      .expect(201);
    const closed = await guest.get(`/api/client-review/${token}`).expect(410);
    expect(closed.headers["cache-control"]).toContain("no-store");
    expect(closed.headers["referrer-policy"]).toBe("no-referrer");
    await guest
      .post(`/api/client-review/${replacement.body.token}/verdict`)
      .send({ verdict: "approved" })
      .expect(200);
    const approved = await owner.get(`/api/content/${itemId}/client-review-link`).expect(200);
    expect(approved.body.status).toBe("approved");
    await owner.post(`/api/content/${itemId}/approve`).send({}).expect(200);
    await owner.post(`/api/content/${itemId}/client-review-link`).send({}).expect(409);
  });

  it("closes a changed preview and keeps status scoped to the workspace", async () => {
    const owner = await orgAgent();
    const outsider = await orgAgent();
    const { itemId } = await draft(owner);
    const created = await owner
      .post(`/api/content/${itemId}/client-review-link`)
      .send({})
      .expect(201);
    await outsider.get(`/api/content/${itemId}/client-review-link`).expect(404);
    await owner.patch(`/api/content/${itemId}`).send({ body: "Changed after link" }).expect(200);
    await request(app.getHttpServer()).get(`/api/client-review/${created.body.token}`).expect(410);
    const status = await owner.get(`/api/content/${itemId}/client-review-link`).expect(200);
    expect(status.body.status).toBe("stale");
    await owner.post(`/api/content/${itemId}/approve`).send({}).expect(409);
    await owner.delete(`/api/content/${itemId}/client-review-link`).expect(204);
    await owner.post(`/api/content/${itemId}/approve`).send({}).expect(200);
  });

  it("keeps an approved verdict after expiry but blocks an unanswered expired link", async () => {
    const owner = await orgAgent();
    const { itemId } = await draft(owner);
    const created = await owner
      .post(`/api/content/${itemId}/client-review-link`)
      .send({})
      .expect(201);
    const { db } = await import("../db");
    await db
      .update(schema.clientReviewLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.clientReviewLinks.contentItemId, itemId));
    await request(app.getHttpServer()).get(`/api/client-review/${created.body.token}`).expect(410);
    const expired = await owner.get(`/api/content/${itemId}/client-review-link`).expect(200);
    expect(expired.body.status).toBe("expired");
    await owner.post(`/api/content/${itemId}/approve`).send({}).expect(409);

    const replacement = await owner
      .post(`/api/content/${itemId}/client-review-link`)
      .send({})
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/client-review/${replacement.body.token}/verdict`)
      .send({ verdict: "approved" })
      .expect(200);
    await db
      .update(schema.clientReviewLinks)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.clientReviewLinks.contentItemId, itemId));
    const approved = await owner.get(`/api/content/${itemId}/client-review-link`).expect(200);
    expect(approved.body.status).toBe("approved");
    await owner.post(`/api/content/${itemId}/approve`).send({}).expect(200);
  });

  it("exposes only snapshot inline images through the live capability", async () => {
    const owner = await orgAgent();
    const { itemId, brandId } = await draft(owner);
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#ffcc00" } })
      .png()
      .toBuffer();
    const uploaded = await owner
      .post(`/api/media?brandId=${brandId}`)
      .attach("file", png, { filename: "inline.png", contentType: "image/png" })
      .expect(201);
    const { db } = await import("../db");
    const [item] = await db
      .select({ orgId: schema.contentItems.orgId })
      .from(schema.contentItems)
      .where(eq(schema.contentItems.id, itemId));
    if (!item) throw new Error("Draft missing");
    const [slot] = await db
      .insert(schema.contentImageSlots)
      .values({
        orgId: item.orgId,
        brandId,
        contentItemId: itemId,
        mediaId: uploaded.body.id,
        afterParagraph: 0,
        alt: "Illustration",
        caption: "Important caption",
        alignment: "center",
      })
      .returning({ id: schema.contentImageSlots.id });
    if (!slot) throw new Error("Image slot missing");
    await db
      .update(schema.contentItems)
      .set({ imagesRevision: 1 })
      .where(eq(schema.contentItems.id, itemId));
    const created = await owner
      .post(`/api/content/${itemId}/client-review-link`)
      .send({})
      .expect(201);
    const guest = request(app.getHttpServer());
    const base = `/api/client-review/${created.body.token}`;
    const preview = await guest.get(base).expect(200);
    expect(preview.body.preview.images).toEqual([
      {
        id: slot.id,
        afterParagraph: 0,
        alt: "Illustration",
        caption: "Important caption",
        alignment: "center",
      },
    ]);
    const image = await guest.get(`${base}/images/${slot.id}`).expect(200);
    expect(image.headers["content-type"]).toMatch(/^image\/jpeg/);
    expect(image.headers["cache-control"]).toContain("no-store");
    await guest.get(`${base}/images/${uploaded.body.id}`).expect(404);
    await owner.delete(`/api/content/${itemId}/client-review-link`).expect(204);
    await guest.get(`${base}/images/${slot.id}`).expect(410);
  });

  it("serves only the attached JPEG cover through the capability", async () => {
    const owner = await orgAgent();
    const { itemId, brandId } = await draft(owner);
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "#ffcc00" },
    })
      .png()
      .toBuffer();
    const uploaded = await owner
      .post(`/api/media?brandId=${brandId}`)
      .attach("file", png, { filename: "cover.png", contentType: "image/png" })
      .expect(201);
    await owner
      .patch(`/api/media/posts/${itemId}/cover`)
      .send({ mediaId: uploaded.body.id })
      .expect(200);
    const created = await owner
      .post(`/api/content/${itemId}/client-review-link`)
      .send({})
      .expect(201);
    const guest = request(app.getHttpServer());
    const preview = await guest.get(`/api/client-review/${created.body.token}`).expect(200);
    expect(preview.body.preview.coverUrl).toBe(`/api/client-review/${created.body.token}/cover`);
    const cover = await guest.get(preview.body.preview.coverUrl).expect(200);
    expect(cover.headers["content-type"]).toMatch(/^image\/jpeg/);
    expect(cover.headers["cache-control"]).toContain("no-store");
    expect(cover.headers["referrer-policy"]).toBe("no-referrer");
    expect(cover.body.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    await owner.patch(`/api/content/${itemId}`).send({ body: "Changed" }).expect(200);
    const closed = await guest.get(preview.body.preview.coverUrl).expect(410);
    expect(closed.headers["cache-control"]).toContain("no-store");
  });

  it("streams a bounded video through the live capability and makes replacement stale", async () => {
    const owner = await orgAgent();
    const { itemId, brandId } = await draft(owner);
    const bytes = await readFile(path.resolve(process.cwd(), "src/media/fixtures/tiny-h264.mp4"));
    const uploaded = await owner
      .post(`/api/media?brandId=${brandId}`)
      .attach("file", bytes, { filename: "review.mp4", contentType: "video/mp4" })
      .expect(201);
    await owner
      .patch(`/api/media/posts/${itemId}/video`)
      .send({ mediaId: uploaded.body.id })
      .expect(200);
    const created = await owner
      .post(`/api/content/${itemId}/client-review-link`)
      .send({})
      .expect(201);
    const guest = request(app.getHttpServer());
    const url = `/api/client-review/${created.body.token}/video`;
    const preview = await guest.get(`/api/client-review/${created.body.token}`).expect(200);
    expect(preview.body.preview.videoUrl).toBe(url);
    expect(preview.body.preview.coverUrl).toBeNull();
    const range = await guest.get(url).set("Range", "bytes=0-15").expect(206);
    expect(range.headers["content-type"]).toMatch(/^video\/mp4/);
    expect(range.headers["content-range"]).toBe(`bytes 0-15/${bytes.length}`);
    expect(range.headers["cache-control"]).toContain("no-store");
    expect(range.headers["referrer-policy"]).toBe("no-referrer");
    await owner.patch(`/api/media/posts/${itemId}/video`).send({ mediaId: null }).expect(200);
    await guest.get(url).set("Range", "bytes=16-31").expect(410);
    expect(
      (await owner.get(`/api/content/${itemId}/client-review-link`).expect(200)).body.status,
    ).toBe("stale");
  });
});
