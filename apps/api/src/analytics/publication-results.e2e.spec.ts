import { randomUUID } from "node:crypto";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { schema } from "@pubrick/db";
import {
  encodeContentCursor,
  encryptJson,
  type FrozenMetaPublicationInput,
  inboxDetailDtoSchema,
  publicationResultsPageSchema,
} from "@pubrick/shared";
import { eq, sql } from "drizzle-orm";
import pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const readLinkedin = vi.hoisted(() => vi.fn());
const inspectComment = vi.hoisted(() => vi.fn());
const writeComment = vi.hoisted(() => vi.fn());
const readComments = vi.hoisted(() => vi.fn());
const readInsights = vi.hoisted(() => vi.fn());
vi.mock("@pubrick/integrations", async (original) => ({
  ...(await original<typeof import("@pubrick/integrations")>()),
  readInstagramComments: readComments,
  inspectInstagramComment: inspectComment,
  writeInstagramComment: writeComment,
  readInstagramMediaInsights: readInsights,
  readLinkedinPageStatistics: readLinkedin,
}));
vi.mock("../channels/linkedin-runtime-config", () => ({
  linkedinRuntimeConfiguration: () => undefined,
}));
vi.mock("../channels/meta-runtime-config", () => ({ metaRuntimeConfiguration: () => undefined }));
const url = process.env.TEST_DATABASE_URL;
const period = { from: "2026-09-01T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" };
describe.skipIf(!url)("publication result cohorts", () => {
  let app: INestApplication;
  let db: typeof import("../db")["db"];
  beforeAll(async () => {
    vi.stubEnv("LINKEDIN_CLIENT_ID", "fixture-app");
    vi.stubEnv("LINKEDIN_CLIENT_SECRET", "fixture-secret");
    vi.stubEnv("INSTAGRAM_CLIENT_ID", "123456");
    vi.stubEnv("INSTAGRAM_CLIENT_SECRET", "synthetic-app-secret");
    process.env.DATABASE_URL = url;
    db = (await import("../db")).db;
    const { AppModule } = await import("../app.module");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication({ bodyParser: false });
    app.setGlobalPrefix("api");
    await app.init();
    await app.listen(0);
  });
  afterAll(async () => {
    await app?.close();
    vi.unstubAllEnvs();
  });
  async function fixture() {
    const agent = request.agent(app.getHttpServer());
    const id = randomUUID();
    await agent
      .post("/api/auth/sign-up/email")
      .send({ email: `results-${id}@example.com`, password: "password1234", name: "Results" })
      .expect(200);
    const org = await agent
      .post("/api/auth/organization/create")
      .send({ name: id, slug: id })
      .expect(200);
    await agent
      .post("/api/auth/organization/set-active")
      .send({ organizationId: org.body.id })
      .expect(200);
    const brand = await agent.post("/api/brands").send({ name: "Results" }).expect(201);
    const channel = await agent
      .post("/api/channels")
      .send({
        brandId: brand.body.id,
        platform: "vk",
        name: '=HYPERLINK("https://unsafe.example")',
        credentials: { accessToken: "synthetic-results-token", groupId: "123" },
      })
      .expect(201);
    return {
      agent,
      orgId: org.body.id as string,
      brandId: brand.body.id as string,
      channelId: channel.body.id as string,
    };
  }
  async function receipt(
    owner: Awaited<ReturnType<typeof fixture>>,
    at: string,
    status: "published" | "unknown" = "published",
  ) {
    const [item] = await db
      .insert(schema.contentItems)
      .values({
        orgId: owner.orgId,
        brandId: owner.brandId,
        title: "=SUM(1,2)",
        body: "Actual saved text",
      })
      .returning({ id: schema.contentItems.id });
    if (!item) throw new Error("Missing item fixture");
    const [adaptation] = await db
      .insert(schema.adaptations)
      .values({
        orgId: owner.orgId,
        contentItemId: item.id,
        channelId: owner.channelId,
        body: "Reviewed text",
        status: "published",
      })
      .returning({ id: schema.adaptations.id });
    if (!adaptation) throw new Error("Missing adaptation fixture");
    const [publication] = await db
      .insert(schema.publications)
      .values({
        orgId: owner.orgId,
        adaptationId: adaptation.id,
        channelId: owner.channelId,
        status,
        externalId: "-123_9",
        externalUrl: "https://vk.com/wall-123_9",
        createdAt: new Date(at),
      })
      .returning({ id: schema.publications.id });
    if (!publication) throw new Error("Missing publication fixture");
    return publication.id;
  }
  function endpoint(owner: Awaited<ReturnType<typeof fixture>>) {
    return `/api/analytics/brands/${owner.brandId}/results`;
  }

  it("counts the whole cohort before paging, preserves null/zero and exposes equal-length prior cohort", async () => {
    const owner = await fixture();
    const ids = [];
    for (let index = 0; index < 5; index++)
      ids.push(await receipt(owner, "2026-09-15T12:00:00.123Z"));
    await receipt(owner, period.to);
    await receipt(owner, "2026-08-15T00:00:00.000Z");
    await receipt(owner, "2026-09-10T00:00:00.000Z", "unknown");
    const [zero, measured, errored] = ids;
    if (!zero || !measured || !errored) throw new Error("Missing metric fixtures");
    await db.insert(schema.publicationMetrics).values([
      {
        orgId: owner.orgId,
        publicationId: zero,
        status: "available",
        views: 0,
        likes: 2,
        checkedAt: new Date("2026-09-20T00:00:00Z"),
      },
      { orgId: owner.orgId, publicationId: measured, status: "available", views: 7, likes: null },
      { orgId: owner.orgId, publicationId: errored, status: "error", views: 900 },
    ]);
    const response = await owner.agent
      .get(endpoint(owner))
      .query({ ...period, limit: 2 })
      .expect(200);
    const first = publicationResultsPageSchema.parse(response.body);
    expect(first.summary).toMatchObject({
      publishedCount: 5,
      measuredCount: 2,
      totals: { views: 7, likes: 2, comments: null, shares: null },
      observedCounts: { views: 2, likes: 1, comments: 0, shares: 0 },
    });
    expect(first.previous).toMatchObject({
      from: "2026-08-02T00:00:00.000Z",
      to: period.from,
      summary: { publishedCount: 1 },
    });
    expect(first.channels[0]).toMatchObject({
      id: owner.channelId,
      canCollectMetrics: true,
      summary: first.summary,
    });
    const seen = [...first.rows.map((row) => row.id)];
    let cursor = first.nextCursor;
    while (cursor) {
      const next = publicationResultsPageSchema.parse(
        (
          await owner.agent
            .get(endpoint(owner))
            .query({ ...period, limit: 2, cursor })
            .expect(200)
        ).body,
      );
      expect(next.summary).toEqual(first.summary);
      seen.push(...next.rows.map((row) => row.id));
      cursor = next.nextCursor;
    }
    expect(seen).toEqual([...ids].sort().reverse());
    expect(new Set(seen).size).toBe(5);
  });

  it("pins microsecond cursor position independently from displayed millisecond dates", async () => {
    const owner = await fixture();
    const low = await receipt(owner, "2026-09-15T12:00:00.123Z");
    const high = await receipt(owner, "2026-09-15T12:00:00.123Z");
    await db.execute(
      sql`update publications set created_at = '2026-09-15T12:00:00.123456Z'::timestamptz where id = ${high}::uuid`,
    );
    const first = publicationResultsPageSchema.parse(
      (
        await owner.agent
          .get(endpoint(owner))
          .query({ ...period, limit: 1 })
          .expect(200)
      ).body,
    );
    expect(first.rows[0]?.id).toBe(high);
    const second = publicationResultsPageSchema.parse(
      (
        await owner.agent
          .get(endpoint(owner))
          .query({ ...period, limit: 1, cursor: first.nextCursor })
          .expect(200)
      ).body,
    );
    expect(second.rows.map((row) => row.id)).toEqual([low]);
    expect(second.nextCursor).toBeNull();
  });

  it("refuses malformed or changed-filter cursors and isolates tenant, brand and channel", async () => {
    const owner = await fixture();
    const other = await fixture();
    await receipt(owner, "2026-09-15T12:00:00Z");
    await receipt(owner, "2026-09-14T12:00:00Z");
    await receipt(other, "2026-09-15T12:00:00Z");
    const first = (
      await owner.agent
        .get(endpoint(owner))
        .query({ ...period, limit: 1 })
        .expect(200)
    ).body;
    const malformedPosition = JSON.parse(Buffer.from(first.nextCursor, "base64url").toString()) as {
      position: string;
    };
    const malformedDateCursors = ["2026-02-30T00:00:00.000000Z", "0000-01-01T00:00:00.000000Z"].map(
      (createdAt) => {
        malformedPosition.position = encodeContentCursor({ createdAt, id: randomUUID() });
        return { cursor: Buffer.from(JSON.stringify(malformedPosition)).toString("base64url") };
      },
    );
    for (const change of [
      { cursor: "garbage" },
      ...malformedDateCursors,
      { cursor: first.nextCursor, channelId: owner.channelId },
      { cursor: first.nextCursor, from: "2026-09-02T00:00:00.000Z" },
    ]) {
      expect(
        (
          await owner.agent
            .get(endpoint(owner))
            .query({ ...period, ...change })
            .expect(400)
        ).body.code,
      ).toBe("invalid_request");
    }
    await other.agent.get(endpoint(owner)).query(period).expect(404);
    await owner.agent
      .get(endpoint(owner))
      .query({ ...period, channelId: other.channelId })
      .expect(404);
    const sibling = await owner.agent.post("/api/brands").send({ name: "Sibling" }).expect(201);
    await owner.agent
      .get(`/api/analytics/brands/${sibling.body.id}/results`)
      .query({ ...period, channelId: owner.channelId })
      .expect(404);
    const filtered = publicationResultsPageSchema.parse(
      (
        await owner.agent
          .get(endpoint(owner))
          .query({ ...period, channelId: owner.channelId })
          .expect(200)
      ).body,
    );
    expect(filtered.summary.publishedCount).toBe(2);
  });

  it("keeps attributable deleted-channel receipts and available observations without dead content links", async () => {
    const owner = await fixture();
    const id = await receipt(owner, "2026-09-15T00:00:00Z");
    await db
      .insert(schema.publicationMetrics)
      .values({ orgId: owner.orgId, publicationId: id, status: "available", views: 12 });
    await db.delete(schema.channels).where(eq(schema.channels.id, owner.channelId));
    const data = publicationResultsPageSchema.parse(
      (await owner.agent.get(endpoint(owner)).query(period).expect(200)).body,
    );
    expect(data.summary).toMatchObject({
      publishedCount: 1,
      measuredCount: 1,
      totals: { views: 12 },
    });
    expect(data.rows[0]).toMatchObject({
      id,
      channelId: null,
      contentItemId: null,
      archived: true,
      platform: "vk",
      canRefresh: false,
    });
    expect(data.channels[0]).toMatchObject({ id: null, archived: true, canCollectMetrics: false });
    await owner.agent
      .get(endpoint(owner))
      .query({ ...period, channelId: owner.channelId })
      .expect(404);
  });

  it("exports the complete cohort with maintained CSV quoting, formula protection and explicit unknowns", async () => {
    const owner = await fixture();
    const id = await receipt(owner, "2026-09-15T00:00:00Z");
    await db
      .insert(schema.publicationMetrics)
      .values({ orgId: owner.orgId, publicationId: id, status: "available", views: 0 });
    await receipt(owner, "2026-09-14T00:00:00Z");
    const response = await owner.agent
      .get(`${endpoint(owner)}.csv`)
      .query({ ...period, limit: 1 })
      .expect(200);
    expect(response.headers["content-type"]).toContain("text/csv");
    expect(response.headers["content-disposition"]).toContain("pubrick-publication-results.csv");
    expect(response.headers["cache-control"]).toBe("private, no-store");
    expect(response.text).toContain(id);
    expect(response.text).toContain("'=SUM(1,2)");
    expect(response.text).toContain("'=HYPERLINK");
    expect(response.text).toContain("not_collected");
    expect(response.text).toContain("not_collected,,false,,,,");
    expect(response.text.split("\n").filter(Boolean)).toHaveLength(3);
    expect(response.text).not.toContain("credentials");
    await owner.agent
      .get(`${endpoint(owner)}.csv`)
      .query({ ...period, cursor: "page" })
      .expect(400);
  });

  it("uses inclusive from and exclusive to in both adjacent publication cohorts", async () => {
    const owner = await fixture();
    const lower = await receipt(owner, period.from);
    await receipt(owner, period.to);
    await receipt(owner, "2026-08-02T00:00:00.000Z");
    await receipt(owner, "2026-08-01T23:59:59.999Z");
    const data = publicationResultsPageSchema.parse(
      (await owner.agent.get(endpoint(owner)).query(period).expect(200)).body,
    );
    expect(data.rows.map((row) => row.id)).toEqual([lower]);
    expect(data.summary.publishedCount).toBe(1);
    expect(data.previous.summary.publishedCount).toBe(1);
    expect(data.summary.totals).toEqual({ views: null, likes: null, comments: null, shares: null });
    expect(data.summary.observedCounts).toEqual({ views: 0, likes: 0, comments: 0, shares: 0 });
  });

  it("refuses an oversized whole-cohort CSV and still permits a bounded narrow period", async () => {
    const owner = await fixture();
    await db.execute(sql`insert into publications (org_id, brand_id, channel_name, channel_platform, status, created_at)
      select ${owner.orgId}, ${owner.brandId}::uuid, 'Archived', 'vk', 'published', '2026-09-15T00:00:00Z'::timestamptz
      from generate_series(1, 10001)`);
    const response = await owner.agent
      .get(`${endpoint(owner)}.csv`)
      .query(period)
      .expect(400);
    expect(response.body.code).toBe("invalid_request");
    expect(response.headers["content-disposition"]).toBeUndefined();
    const page = publicationResultsPageSchema.parse(
      (
        await owner.agent
          .get(endpoint(owner))
          .query({ ...period, limit: 1 })
          .expect(200)
      ).body,
    );
    expect(page.summary.publishedCount).toBe(10001);
    expect(page.rows).toHaveLength(1);
    expect(page.nextCursor).not.toBeNull();
    const empty = await owner.agent
      .get(`${endpoint(owner)}.csv`)
      .query({ ...period, to: "2026-09-14T00:00:00.000Z" })
      .expect(200);
    expect(empty.text.split("\n").filter(Boolean)).toHaveLength(1);
  });
  async function instagram(
    owner: Awaited<ReturnType<typeof fixture>>,
    granted = true,
    comments = false,
  ) {
    const channelId = randomUUID();
    const expiresAt = new Date(Date.now() + 3600_000);
    const scopes = `instagram_business_basic instagram_business_content_publish${granted ? " instagram_business_manage_insights" : ""}${comments ? " instagram_business_manage_comments" : ""}`;
    await db.insert(schema.channels).values({
      id: channelId,
      orgId: owner.orgId,
      brandId: owner.brandId,
      platform: "instagram_native",
      name: "Ceramics",
      connectionTarget: "instagram:88",
      connectionApplicationId: "123456",
      connectionScopes: scopes,
      connectionGeneration: 1,
      connectionExpiresAt: expiresAt,
      credentialsEncrypted: encryptJson(
        {
          accessToken: "private-fixture",
          accountId: "88",
          scopes,
          expiresAt: expiresAt.toISOString(),
        },
        process.env.APP_ENCRYPTION_KEY ?? "",
      ),
    });
    const add = async (format: "photo" | "carousel" | "reel", externalId: string) => {
      const id = await receipt({ ...owner, channelId }, "2026-09-17T11:00:00Z");
      const [row] = await db
        .update(schema.publications)
        .set({ externalId, externalUrl: null })
        .where(eq(schema.publications.id, id))
        .returning({ adaptationId: schema.publications.adaptationId });
      if (!row?.adaptationId) throw new Error("Missing adaptation");
      const [a] = await db
        .select({ item: schema.adaptations.contentItemId })
        .from(schema.adaptations)
        .where(eq(schema.adaptations.id, row.adaptationId));
      if (!a) throw new Error("Missing master");
      const image = {
        mediaId: randomUUID(),
        mimeType: "image/jpeg" as const,
        sha256: "a".repeat(64),
        byteSize: 500,
        width: 1080 as const,
        height: 1350 as const,
      };
      const frozenInput: FrozenMetaPublicationInput = {
        version: 1,
        platform: "instagram_native",
        text: "Saved",
      };
      if (format === "photo") frozenInput.image = image;
      else if (format === "carousel")
        frozenInput.instagramPublication = {
          format,
          revision: 1,
          assets: [image, { ...image, mediaId: randomUUID() }],
        };
      else
        frozenInput.instagramPublication = {
          format,
          revision: 1,
          assets: [{ ...image, mimeType: "video/mp4", width: 720, height: 1280 }],
        };
      await db.insert(schema.metaPublicationStages).values({
        orgId: owner.orgId,
        brandId: owner.brandId,
        contentItemId: a.item,
        channelId,
        adaptationId: row.adaptationId,
        platform: "instagram_native",
        target: "instagram:88",
        phase: "published",
        attempt: 1,
        credentialGeneration: 1,
        inputHash: "d".repeat(64),
        frozenInput,
        containerId: "456",
        finalPublicationId: id,
        externalId,
        preparationDeadline: new Date(Date.now() + 3600_000),
      });
      return {
        id,
        itemId: a.item,
        url: `/api/analytics/brands/${owner.brandId}/publications/${id}/refresh`,
      };
    };
    return { add, channelId };
  }

  it("collects confirmed Instagram comments, pages by opaque ID and reopens only on changes", async () => {
    const owner = await fixture();
    const { add, channelId } = await instagram(owner, false, true);
    const post = await add("reel", "17999999999999999");
    const path = `/api/brands/${owner.brandId}/inbox`;
    const collect = () => owner.agent.post(`${path}/collect`).send({ publicationId: post.id });
    const message = (id: number) => ({
      id: `18123456789012345${id}`,
      username: "studio",
      body: `Clay ${id}`,
      publishedAt: new Date(1762000000000 + id * 1000),
      bodyTruncated: false,
    });
    const page = {
      messages: Array.from({ length: 21 }, (_, i) => message(21 - i)),
      after: "privateCursor",
    };
    readComments.mockReset().mockResolvedValue(page);
    const picks = await owner.agent.get(`${path}/publications`).expect(200);
    expect(picks.body.rows).toContainEqual(
      expect.objectContaining({ id: post.id, platform: "instagram_native", canCollect: true }),
    );
    const created = await collect().expect(200);
    expect(created.body).toMatchObject({
      platform: "instagram_native",
      unread: true,
      hasOlder: true,
    });
    const results = await owner.agent
      .get(`/api/analytics/brands/${owner.brandId}/results`)
      .query({ ...period, channelId })
      .expect(200);
    expect(publicationResultsPageSchema.parse(results.body).rows[0]?.instagramComments).toEqual({
      canCollect: true,
      conversationId: created.body.id,
    });
    const url = `${path}/${created.body.id}`;
    const detail = async () =>
      inboxDetailDtoSchema.parse((await owner.agent.get(url).expect(200)).body);
    const first = await detail();
    expect(first.canReply).toBe(false);
    expect(first.messages.rows).toHaveLength(20);
    expect(first.messages.rows[0]).toMatchObject({
      providerMessageId: message(21).id,
      username: "studio",
    });
    expect(JSON.stringify([first, picks.body, created.body])).not.toMatch(
      /privateCursor|private-fixture|manage_comments/,
    );
    const foreign = await fixture();
    await foreign.agent.get(url).expect(404);
    const other = await owner.agent.post("/api/brands").send({ name: "Other" }).expect(201);
    await owner.agent
      .post(`/api/brands/${other.body.id}/inbox/collect`)
      .send({ publicationId: post.id })
      .expect(404);
    await owner.agent.post(`${url}/older`).send({ expectedCollectionRevision: 0 }).expect(409);
    expect(readComments).toHaveBeenCalledTimes(1);
    readComments.mockResolvedValueOnce({ messages: [message(1), message(0)], after: null });
    await owner.agent.post(`${url}/older`).send({ expectedCollectionRevision: 1 }).expect(200);
    expect(readComments.mock.calls.at(-1)?.slice(1)).toEqual([
      "instagram:88",
      "17999999999999999",
      "privateCursor",
    ]);
    const older = await owner.agent
      .get(`${url}/messages`)
      .query({ cursor: first.messages.nextCursor })
      .expect(200);
    expect(older.body.rows.map((v: { body: string }) => v.body)).toEqual(["Clay 1"]);
    const latest = await detail();
    await owner.agent
      .post(`${url}/state`)
      .send({ action: "resolve", expectedActivityRevision: latest.conversation.activityRevision })
      .expect(200);
    expect((await collect().expect(200)).body.resolved).toBe(true);
    readComments.mockResolvedValueOnce({ messages: [message(22)], after: "previousGeneration" });
    expect((await collect().expect(200)).body).toMatchObject({ resolved: false, unread: true });
    const list = await owner.agent.get(path).expect(200);
    expect(list.body.rows).toHaveLength(1);
    expect(list.body.rows[0].platform).toBe("instagram_native");
    await owner.agent
      .post(`${url}/replies`)
      .send({
        operationKey: randomUUID(),
        senderPreviewId: randomUUID(),
        messageId: first.messages.rows[0]?.id,
        expectedMessageRevision: 0,
        expectedMessageFingerprint: "a".repeat(64),
        body: "No",
      })
      .expect(409);
    expect((await detail()).conversation.hasOlder).toBe(true);
    readComments.mockImplementationOnce(async () => {
      await db
        .update(schema.channels)
        .set({ connectionGeneration: 2 })
        .where(eq(schema.channels.id, channelId));
      return { messages: [message(30)], after: null };
    });
    await collect().expect(409);
    const reconnected = await detail();
    expect(reconnected.messages.rows[0]?.body).toBe("Clay 22");
    expect(reconnected.canCollect).toBe(true);
    expect(reconnected.conversation.hasOlder).toBe(false);
    await owner.agent
      .post(`${url}/older`)
      .send({ expectedCollectionRevision: reconnected.conversation.collectionRevision })
      .expect(409);
    expect((await collect().expect(200)).body.hasOlder).toBe(true);
    expect(readComments.mock.calls.at(-1)?.at(-1)).toBeNull();
    await db
      .update(schema.channels)
      .set({ connectionExpiresAt: new Date(0) })
      .where(eq(schema.channels.id, channelId));
    await collect().expect(409);
    expect((await detail()).canCollect).toBe(false);
    await db
      .update(schema.channels)
      .set({ connectionTarget: "instagram:99" })
      .where(eq(schema.channels.id, channelId));
    await collect().expect(409);
    expect(readComments).toHaveBeenCalledTimes(6);
  });
  it("finds pending Instagram outcomes across resolved discussions and older message pages", async () => {
    const owner = await fixture();
    const { add } = await instagram(owner, false, true);
    const post = await add("reel", "17999999999999999");
    const path = `/api/brands/${owner.brandId}/inbox`;
    const list = async (filter: string, platform = "instagram_native") =>
      (await owner.agent.get(path).query({ filter, platform }).expect(200)).body.rows;
    readComments.mockReset().mockResolvedValue({
      messages: Array.from({ length: 42 }, (_, i) => ({
        id: String(6000 + i),
        body: `Clay ${i}`,
        username: "maker",
        publishedAt: new Date(1762000000000 + i * 1000),
        bodyTruncated: false,
        hidden: false,
      })),
      after: null,
    });
    const row = (
      await owner.agent.post(`${path}/collect`).send({ publicationId: post.id }).expect(200)
    ).body;
    const url = `${path}/${row.id}`;
    expect(await list("unread")).toMatchObject([{ id: row.id, pending: false }]);
    expect(await list("unread", "telegram")).toEqual([]);
    await owner.agent
      .post(`${url}/state`)
      .send({ action: "resolve", expectedActivityRevision: row.activityRevision })
      .expect(200);
    expect(await list("unread")).toEqual([]);
    expect(await list("pending")).toEqual([]);
    await db.execute(sql`insert into inbox_instagram_actions
      (org_id,brand_id,conversation_id,message_id,actor_id,operation_key,generation,sender_label,comment_id,message_revision,message_fingerprint,target_body,action,status,finished_at)
      select org_id,brand_id,conversation_id,id,'editor',gen_random_uuid(),1,'studio',instagram_comment_id,revision,repeat('a',64),body,'hide','unknown',now()
      from inbox_messages where conversation_id=${row.id} order by published_at limit 21`);
    expect(await list("pending")).toMatchObject([{ id: row.id, pending: true, resolved: true }]);
    expect(await list("pending", "telegram")).toEqual([]);
    const normal = inboxDetailDtoSchema.parse((await owner.agent.get(url).expect(200)).body);
    expect(normal.messages.rows[0]?.body).toBe("Clay 41");
    // READ COMMITTED gives each statement its own snapshot. A separate receipt read
    // could see a completed send while the message still has its earlier visibility.
    const statements = vi.spyOn(pg.Client.prototype, "query");
    const result = await (async () => {
      try {
        const response = await owner.agent.get(url).query({ view: "pending" }).expect(200);
        const reads = statements.mock.calls
          .map(([query]) =>
            typeof query === "string" ? query : ((query as { text?: string }).text ?? ""),
          )
          .filter((text) => /inbox_messages|inbox_instagram_actions/.test(text));
        expect(reads).toHaveLength(1);
        expect(reads[0]).toContain("inbox_instagram_actions");
        return response;
      } finally {
        statements.mockRestore();
      }
    })();
    const pending = inboxDetailDtoSchema.parse(result.body);
    expect(pending.messages.rows).toHaveLength(20);
    expect(pending.messages.rows[0]?.body).toBe("Clay 20");
    expect(pending.messages.rows.every((m) => m.instagramAction?.status === "unknown")).toBe(true);
    await owner.agent
      .get(`${url}/messages`)
      .query({ cursor: pending.messages.nextCursor })
      .expect(400);
    await owner.agent
      .get(`${url}/messages`)
      .query({ view: "pending", cursor: normal.messages.nextCursor })
      .expect(400);
    const older = await owner.agent
      .get(`${url}/messages`)
      .query({ view: "pending", cursor: pending.messages.nextCursor })
      .expect(200);
    expect(older.body.rows).toMatchObject([{ body: "Clay 0" }]);
    const foreign = await fixture();
    await foreign.agent.get(url).query({ view: "pending" }).expect(404);
    await owner.agent.get(url).query({ view: "unrestricted" }).expect(400);
    const message = pending.messages.rows[0];
    if (!message) throw new Error("Missing comment");
    const input = {
      messageId: message.id,
      expectedMessageRevision: message.revision,
      expectedMessageFingerprint: message.reviewFingerprint,
      title: "A guide to clay",
    };
    await foreign.agent.post(`${url}/topic`).send(input).expect(404);
    const saved = await owner.agent.post(`${url}/topic`).send(input).expect(200);
    const refreshed = inboxDetailDtoSchema.parse(
      (await owner.agent.get(url).query({ view: "pending" }).expect(200)).body,
    );
    expect(refreshed.messages.rows[0]).toEqual({ ...message, topicId: saved.body.topicId });
    expect(refreshed.conversation).toEqual(pending.conversation);
    await db.delete(schema.inboxMessages).where(eq(schema.inboxMessages.id, message.id));
    const bank = await owner.agent.get("/api/topics").query({ brandId: owner.brandId }).expect(200);
    expect(bank.body).toContainEqual(
      expect.objectContaining({
        id: saved.body.topicId,
        title: input.title,
        status: "idea",
        description: "",
        sourceUrl: null,
      }),
    );
    expect(readComments).toHaveBeenCalledTimes(1);
  });

  it("requires manager opt-in and binds each Instagram action to a fresh reviewed comment", async () => {
    const owner = await fixture();
    const { add, channelId } = await instagram(owner, false, true);
    const post = await add("photo", "17999999999999997");
    await db
      .update(schema.channels)
      .set({ connectionAccount: "claystudio" })
      .where(eq(schema.channels.id, channelId));
    const comment = {
      id: "17890000000000001",
      username: "ceramics",
      body: "What temperature?",
      hidden: false,
      bodyTruncated: false,
      publishedAt: new Date(),
    };
    readComments.mockReset().mockResolvedValue({ messages: [comment], after: null });
    inspectComment.mockReset().mockResolvedValue(comment);
    writeComment.mockReset().mockResolvedValue({ status: "sent", externalId: null });
    const base = `/api/brands/${owner.brandId}/inbox`;
    const collect = () => owner.agent.post(`${base}/collect`).send({ publicationId: post.id });
    const { body: conversation } = await collect().expect(200);
    const url = `${base}/${conversation.id}`;
    const detail = async () =>
      inboxDetailDtoSchema.parse((await owner.agent.get(url).expect(200)).body);
    const message = async () => {
      const row = (await detail()).messages.rows[0];
      if (!row) throw new Error("Missing comment");
      return row;
    };
    const input = async (action = "reply") => {
      const row = await message();
      return {
        operationKey: randomUUID(),
        action,
        ...(action === "reply" ? { body: "At 1200 degrees." } : {}),
        messageId: row.id,
        expectedMessageRevision: row.revision,
        expectedMessageFingerprint: row.reviewFingerprint,
        expectedGeneration: 1,
      };
    };
    const send = (data: object) => owner.agent.post(`${url}/instagram-actions`).send(data);
    const enable = (enabled = true, generation = 1) =>
      owner.agent
        .patch(`/api/channels/${channelId}`)
        .send({ instagramActionsEnabled: enabled, expectedGeneration: generation });
    const reply = await input();
    await send(reply).expect(409);
    expect(inspectComment).not.toHaveBeenCalled();
    await enable(true, 2).expect(409);
    expect((await enable().expect(200)).body.instagramActionsEnabled).toBe(true);
    expect((await detail()).instagram).toMatchObject({
      canAct: true,
      senderLabel: "claystudio",
      generation: 1,
    });
    await send({ ...reply, action: "hide" }).expect(400);
    await send({ ...reply, body: " " }).expect(400);
    await send({ ...reply, body: "x".repeat(1001) }).expect(400);
    await send({ ...reply, expectedGeneration: 2 }).expect(409);
    await send({ ...reply, expectedMessageFingerprint: "0".repeat(64) }).expect(409);
    const other = await fixture();
    await other.agent.post(`${url}/instagram-actions`).send(reply).expect(404);
    inspectComment.mockResolvedValueOnce({ ...comment, body: "Edited" });
    await send(reply).expect(409);
    inspectComment.mockImplementationOnce(async () => {
      await enable(false).expect(200);
      return comment;
    });
    await send(reply).expect(409);
    await enable().expect(200);
    expect(writeComment).not.toHaveBeenCalled();
    const externalId = "17890000000000002";
    writeComment.mockImplementationOnce(async () => {
      await send({ ...reply, operationKey: randomUUID() }).expect(409);
      await collect().expect(409);
      const pending = (await message()).instagramAction;
      expect(pending).toMatchObject({ status: "sending", canResolve: false });
      await owner.agent
        .post(`${url}/instagram-actions/${pending?.id}/resolve`)
        .send({ outcome: "not_sent", inspectedProvider: true })
        .expect(409);
      // A transient receipt write failure must not trigger another provider request.
      vi.spyOn(db, "transaction").mockRejectedValueOnce(new Error("Transient receipt failure"));
      return { status: "sent", externalId };
    });
    const receipt = (await send({ ...reply, messageId: reply.messageId.toUpperCase() }).expect(200))
      .body;
    expect(receipt).toMatchObject({
      action: "reply",
      body: reply.body,
      senderLabel: "claystudio",
      status: "sent",
      externalId,
    });
    expect(JSON.stringify(receipt)).not.toMatch(
      /private-fixture|operationKey|credentials|manage_comments/,
    );
    expect((await send(reply).expect(200)).body).toEqual(receipt);
    await send({ ...reply, body: "Different" }).expect(409);
    await send({ ...reply, operationKey: randomUUID() }).expect(409);
    expect(writeComment).toHaveBeenCalledTimes(1);
    expect(writeComment.mock.calls[0]?.slice(1)).toEqual([
      "instagram:88",
      "17999999999999997",
      comment.id,
      { action: "reply", body: reply.body },
    ]);
    expect((await message()).instagramAction).toEqual(receipt);
    inspectComment.mockResolvedValueOnce({ ...comment, owner: true });
    await send(await input("hide")).expect(409);
    expect(writeComment).toHaveBeenCalledTimes(1);
    await send(await input("hide")).expect(200);
    expect((await message()).hidden).toBe(true);
    await send(await input()).expect(409);
    inspectComment.mockResolvedValueOnce({ ...comment, hidden: true });
    await send(await input("show")).expect(200);
    expect((await message()).hidden).toBe(false);
    writeComment.mockRejectedValueOnce(new Error("lost reply"));
    const unknown = (await send(await input()).expect(200)).body;
    expect(unknown).toMatchObject({ status: "unknown", canResolve: true });
    await send(await input()).expect(409);
    const resolve = () =>
      owner.agent.post(
        `${url.replace(owner.brandId, owner.brandId.toUpperCase())}/instagram-actions/${unknown.id}/resolve`,
      );
    await resolve().send({ outcome: "not_sent" }).expect(400);
    expect(
      (await resolve().send({ outcome: "not_sent", inspectedProvider: true }).expect(200)).body
        .status,
    ).toBe("confirmed_not_sent");
    await resolve().send({ outcome: "sent", inspectedProvider: true }).expect(409);
    writeComment.mockResolvedValueOnce({ status: "failed" });
    expect((await send(await input()).expect(200)).body.status).toBe("failed");
    expect(writeComment).toHaveBeenCalledTimes(5);
    // A delayed commit acknowledgement must never dispatch after the recovery window.
    writeComment.mockResolvedValue({ status: "sent", externalId });
    const realNow = performance.now.bind(performance);
    let elapsed = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => realNow() + elapsed);
    try {
      inspectComment.mockImplementationOnce(async () => {
        const transaction = db.transaction.bind(db);
        vi.spyOn(db, "transaction").mockImplementationOnce(async (fn, config) => {
          const result = await transaction(fn, config);
          elapsed = 125_000;
          return result;
        });
        return comment;
      });
      expect((await send(await input()).expect(200)).body.status).toBe("failed");
      expect(writeComment).toHaveBeenCalledTimes(5);
    } finally {
      clock.mockRestore();
    }
    const grantRole = async (role: "editor" | "author") => {
      const [member] = await db
        .update(schema.member)
        .set({ role })
        .where(eq(schema.member.organizationId, owner.orgId))
        .returning({ id: schema.member.id });
      if (!member) throw new Error("Missing membership");
      await db
        .insert(schema.brandAccess)
        .values({ orgId: owner.orgId, brandId: owner.brandId, memberId: member.id });
    };
    await grantRole("editor");
    expect((await detail()).instagram?.canAct).toBe(true);
    await enable(false).expect(403);
    inspectComment.mockImplementationOnce(async () => {
      await db.delete(schema.brandAccess).where(eq(schema.brandAccess.brandId, owner.brandId));
      return comment;
    });
    await send(await input()).expect(403);
    expect(writeComment).toHaveBeenCalledTimes(5);
    await grantRole("author");
    expect((await detail()).instagram?.canAct).toBe(false);
    await send(await input()).expect(403);
    await enable(false).expect(403);
  });
  it("keeps analytics access separate from Instagram comment consent", async () => {
    const owner = await fixture();
    const { add } = await instagram(owner);
    const post = await add("photo", "123456789");
    readComments.mockReset();
    await owner.agent
      .post(`/api/brands/${owner.brandId}/inbox/collect`)
      .send({ publicationId: post.id })
      .expect(409);
    expect(readComments).not.toHaveBeenCalled();
  });

  it("measures the final media once and compares all formats before pagination without sending secrets", async () => {
    const owner = await fixture();
    const { add, channelId } = await instagram(owner);
    const carousel = await add("carousel", "901");
    await add("photo", "902");
    await add("reel", "903");
    const result = async (limit = 10) =>
      publicationResultsPageSchema.parse(
        (
          await owner.agent
            .get(endpoint(owner))
            .query({ ...period, limit, channelId })
            .expect(200)
        ).body,
      );
    const page = await result();
    expect(page.rows.find((r) => r.id === carousel.id)).toMatchObject({
      instagramFormat: "carousel",
      insightsAccess: "granted",
      sourceId: carousel.itemId,
      canRefresh: true,
    });
    expect(page.channels[0]?.canCollectMetrics).toBe(true);
    expect(JSON.stringify(page)).not.toMatch(/private-fixture|instagram_business|instagram:88/);
    const other = await fixture();
    await other.agent.post(carousel.url).expect(404);
    expect(readInsights).not.toHaveBeenCalled();
    readInsights.mockResolvedValueOnce({ views: 23, likes: 0, comments: null, shares: 4 });
    const response = await owner.agent.post(carousel.url).expect(200);
    expect(response.body).toMatchObject({
      status: "available",
      views: 23,
      likes: 0,
      comments: null,
      shares: 4,
      checkedAt: expect.any(String),
    });
    expect(readInsights).toHaveBeenCalledWith(
      expect.objectContaining({ accountId: "88" }),
      "instagram:88",
      "901",
    );
    await owner.agent.post(carousel.url).expect(409);
    expect(readInsights).toHaveBeenCalledTimes(1);
    const after = await result(1);
    expect(after.rows).toHaveLength(1);
    expect(after.instagramFormats?.map((f) => f.format).sort()).toEqual([
      "carousel",
      "photo",
      "reel",
    ]);
    expect(after.instagramFormats?.find((f) => f.format === "carousel")?.summary).toMatchObject({
      publishedCount: 1,
      measuredCount: 1,
      totals: { views: 23, likes: 0, comments: null, shares: 4 },
      observedCounts: { views: 1, likes: 1, comments: 0, shares: 1 },
    });
    const csv = await owner.agent
      .get(`${endpoint(owner)}.csv`)
      .query({ ...period, channelId })
      .expect(200);
    expect(csv.text).toContain("instagram_format");
    expect(csv.text).toContain("carousel");
    expect(csv.text).not.toContain("private-fixture");
    await owner.agent
      .patch(`/api/channels/${channelId}`)
      .send({ metricsAutoRefresh: true })
      .expect(200);
    await db.delete(schema.channels).where(eq(schema.channels.id, channelId));
    const archived = publicationResultsPageSchema.parse(
      (await owner.agent.get(endpoint(owner)).query(period).expect(200)).body,
    );
    expect(archived.rows.find((r) => r.id === carousel.id)).toMatchObject({
      instagramFormat: "carousel",
      archived: true,
      canRefresh: false,
      metrics: { views: 23 },
    });
  });

  it("uses an eligible original source, then the saved master if the original is removed", async () => {
    const owner = await fixture();
    const { add } = await instagram(owner);
    const { itemId } = await add("reel", "929");
    const { orgId, brandId } = owner;
    const sourceId = randomUUID();
    await db
      .insert(schema.contentItems)
      .values({ id: sourceId, orgId, brandId, body: "Private source material" });
    const runId = randomUUID();
    await db.execute(sql`insert into pipeline_runs (id,org_id,brand_id,input,status,content_item_id)
      values (${runId},${orgId},${brandId},'{}','succeeded',${itemId})`);
    await db.insert(schema.runSourceLineage).values({
      orgId,
      brandId,
      derivedRunId: runId,
      sourceContentId: sourceId,
      sourceRevision: 1,
      sourceDigest: "a".repeat(64),
      sourceOrigin: "human",
    });
    const view = async () => {
      const response = await owner.agent.get(endpoint(owner)).query(period).expect(200);
      expect(response.text).not.toContain("Private source material");
      return publicationResultsPageSchema.parse(response.body).rows[0];
    };
    expect((await view())?.sourceId).toBe(sourceId);
    await db.delete(schema.contentItems).where(eq(schema.contentItems.id, sourceId));
    expect((await view())?.sourceId).toBe(itemId);
    for (const body of ["x".repeat(8001), "🎨".repeat(4001), "\n\t"]) {
      await db.update(schema.contentItems).set({ body }).where(eq(schema.contentItems.id, itemId));
      expect((await view())?.sourceId).toBeUndefined();
    }
  });

  it("refuses publishing-only, expired or changed destinations and ambiguous receipts before claiming", async () => {
    readInsights.mockClear();
    const owner = await fixture();
    const { add, channelId } = await instagram(owner, false);
    const { id, url } = await add("photo", "904");
    const view = async () =>
      publicationResultsPageSchema.parse(
        (await owner.agent.get(endpoint(owner)).query(period).expect(200)).body,
      );
    expect((await view()).rows[0]).toMatchObject({
      canRefresh: false,
      insightsAccess: "reconnect",
    });
    await owner.agent.post(url).expect(409);
    await owner.agent
      .patch(`/api/channels/${channelId}`)
      .send({ metricsAutoRefresh: true })
      .expect(400);
    await db
      .update(schema.channels)
      .set({
        connectionScopes: "instagram_business_basic instagram_business_manage_insights",
        connectionExpiresAt: new Date(0),
      })
      .where(eq(schema.channels.id, channelId));
    await owner.agent.post(url).expect(409);
    await db
      .update(schema.channels)
      .set({
        connectionTarget: "instagram:89",
        connectionExpiresAt: new Date(Date.now() + 3600_000),
      })
      .where(eq(schema.channels.id, channelId));
    await owner.agent.post(url).expect(409);
    await db
      .update(schema.channels)
      .set({ connectionTarget: "instagram:88" })
      .where(eq(schema.channels.id, channelId));
    await db
      .update(schema.publications)
      .set({ externalId: "456" })
      .where(eq(schema.publications.id, id));
    expect((await view()).rows[0]).toMatchObject({
      insightsAccess: "unavailable",
      canRefresh: false,
    });
    await owner.agent.post(url).expect(409);
    expect(readInsights).not.toHaveBeenCalled();
    expect(
      await db
        .select({ status: schema.publicationMetrics.status })
        .from(schema.publicationMetrics)
        .where(eq(schema.publicationMetrics.publicationId, id)),
    ).toEqual([]);
  });

  it("only measures confirmed Page receipts after opt-in and keeps organic impressions distinct", async () => {
    const owner = await fixture();
    const channelId = randomUUID();
    await db.insert(schema.channels).values({
      id: channelId,
      orgId: owner.orgId,
      brandId: owner.brandId,
      platform: "linkedin",
      name: "Studio",
      connectionTarget: "urn:li:organization:17",
      connectionScopes: "openid,profile,rw_organization_admin,w_organization_social",
      connectionExpiresAt: new Date(Date.now() + 3600_000),
      credentialsEncrypted: encryptJson(
        { authorUrn: "urn:li:organization:17", accessToken: "fixture-personal-secret" },
        process.env.APP_ENCRYPTION_KEY ?? "",
      ),
    });
    const date = new Date(Date.now() - 60000);
    const query = {
      from: new Date(date.getTime() - 60000).toISOString(),
      to: new Date().toISOString(),
      channelId,
    };
    const view = async () =>
      publicationResultsPageSchema.parse(
        (await owner.agent.get(endpoint(owner)).query(query).expect(200)).body,
      );
    const add = async (externalId: string, assertedAt: Date | null = null) => {
      const id = await receipt({ ...owner, channelId }, date.toISOString());
      await db
        .update(schema.publications)
        .set({ externalId, assertedAt, externalUrl: null })
        .where(eq(schema.publications.id, id));
      return `/api/analytics/brands/${owner.brandId}/publications/${id}/refresh`;
    };
    const valid = await add("urn:li:ugcPost:242");
    const asserted = await add("urn:li:share:328", date);
    const malformed = await add("urn:li:activity:233");
    const update = (body: object) => owner.agent.patch(`/api/channels/${channelId}`).send(body);
    expect((await view()).channels[0]).toMatchObject({
      linkedinPage: true,
      canCollectMetrics: false,
    });
    await owner.agent.post(valid).expect(409);
    await update({ metricsAutoRefresh: true }).expect(400);
    await owner.agent
      .patch(`/api/channels/${owner.channelId}`)
      .send({ linkedinInsightsEnabled: true })
      .expect(400);
    await update({ linkedinInsightsEnabled: true }).expect(200);
    await update({ metricsAutoRefresh: true }).expect(200);
    const page = await view();
    expect(page.channels[0]).toMatchObject({ canCollectMetrics: true });
    expect(page.rows.filter((row) => row.canRefresh)).toHaveLength(1);
    await owner.agent.post(asserted).expect(409);
    await owner.agent.post(malformed).expect(409);
    expect(readLinkedin).not.toHaveBeenCalled();
    readLinkedin.mockResolvedValueOnce({
      impressions: 56,
      views: null,
      likes: 0,
      comments: 1,
      shares: null,
    });
    expect((await owner.agent.post(valid).expect(200)).body).toMatchObject({
      status: "available",
      impressions: 56,
      views: null,
      likes: 0,
    });
    await owner.agent.post(valid).expect(409);
    expect(readLinkedin).toHaveBeenCalledTimes(1);
    expect(readLinkedin).toHaveBeenCalledWith(
      expect.objectContaining({ authorUrn: "urn:li:organization:17" }),
      "urn:li:organization:17",
      "urn:li:ugcPost:242",
      expect.anything(),
    );
    const measured = await view();
    expect(measured.summary).toMatchObject({
      totals: { impressions: 56, views: null, likes: 0 },
      observedCounts: { impressions: 1, views: 0 },
    });
    expect(JSON.stringify(measured)).not.toContain("fixture-personal-secret");
    const csv = await owner.agent
      .get(`${endpoint(owner)}.csv`)
      .query(query)
      .expect(200);
    expect(csv.text).toContain("impressions");
    expect(csv.text).toContain(",56");
    expect((await update({ linkedinInsightsEnabled: false }).expect(200)).body).toMatchObject({
      metricsAutoRefresh: false,
      linkedinInsightsEnabled: false,
    });
  });
});
