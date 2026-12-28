import { randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { schema } from "@pubrick/db";
import { encryptJson, VK_METRICS_QUEUE, type VkMetricsJob } from "@pubrick/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const readLinkedin = vi.hoisted(() => vi.fn());
const readInsights = vi.hoisted(() => vi.fn());
vi.mock("@pubrick/integrations", async (original) => ({
  ...(await original<typeof import("@pubrick/integrations")>()),
  readInstagramMediaInsights: readInsights,
  readLinkedinPageStatistics: readLinkedin,
}));
const url = process.env.TEST_DATABASE_URL;

describe.skipIf(!url)("automatic publication metrics", () => {
  let server: Server;
  let service: import("./metrics.service").MetricsService;
  let db: typeof import("../db")["db"];
  let pool: typeof import("../db")["pool"];
  const orgId = randomUUID();
  const otherOrgId = randomUUID();
  let brandId: string;
  let channelId: string;
  let publicationId: string;
  let calls = 0;

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      if (req.url !== "/method/wall.getById") return void res.writeHead(404).end();
      calls++;
      const chunks: Uint8Array[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const post = new URLSearchParams(Buffer.concat(chunks).toString()).get("posts");
      res.setHeader("content-type", "application/json");
      if (post === "-123_3")
        return void res.end(JSON.stringify({ error: { error_code: 5, error_msg: "Denied" } }));
      res.end(
        JSON.stringify({
          response: {
            items:
              post === "-123_2"
                ? [{ owner_id: -123, id: 2 }]
                : [{ owner_id: -123, id: 1, views: { count: 0 }, likes: { count: 4 } }],
          },
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fake VK address");
    vi.stubEnv("LINKEDIN_CLIENT_ID", "fixture-app");
    vi.stubEnv("LINKEDIN_CLIENT_SECRET", "fixture-secret");
    vi.stubEnv("INSTAGRAM_CLIENT_ID", "123456");
    vi.stubEnv("INSTAGRAM_CLIENT_SECRET", "synthetic-app-secret");
    process.env.DATABASE_URL = url;
    process.env.VK_API_BASE_URL = `http://127.0.0.1:${address.port}/method`;
    process.env.APP_ENCRYPTION_KEY = "6DGyBr9BbF2sVZmyO8dQ7HkNq1w4x5z6A7B8C9D0E1E=";
    ({ db, pool } = await import("../db"));
    const { MetricsService } = await import("./metrics.service");
    service = new MetricsService();
    await db.insert(schema.organization).values([
      { id: orgId, name: "Metrics", slug: `metrics-${orgId}` },
      { id: otherOrgId, name: "Other", slug: `metrics-${otherOrgId}` },
    ]);
    const [brand] = await db
      .insert(schema.brands)
      .values({ orgId, name: "Newsroom" })
      .returning({ id: schema.brands.id });
    if (!brand) throw new Error("Missing brand");
    brandId = brand.id;
    const [channel] = await db
      .insert(schema.channels)
      .values({
        orgId,
        brandId,
        platform: "vk",
        name: "VK",
        credentialsEncrypted: encryptJson(
          { accessToken: "fake", groupId: "123" },
          process.env.APP_ENCRYPTION_KEY,
        ),
      })
      .returning({ id: schema.channels.id });
    if (!channel) throw new Error("Missing channel");
    channelId = channel.id;
    publicationId = await addPublication("1");
  });

  afterAll(async () => {
    if (db) await db.delete(schema.organization).where(eq(schema.organization.id, orgId));
    if (db) await db.delete(schema.organization).where(eq(schema.organization.id, otherOrgId));
    if (pool) await pool.end();
    vi.unstubAllEnvs();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function addPublication(externalId: string, destination = channelId): Promise<string> {
    const [item] = await db
      .insert(schema.contentItems)
      .values({ orgId, brandId, body: "Post", status: "published" })
      .returning({ id: schema.contentItems.id });
    if (!item) throw new Error("Missing item");
    const [adaptation] = await db
      .insert(schema.adaptations)
      .values({ orgId, contentItemId: item.id, channelId: destination, status: "published" })
      .returning({ id: schema.adaptations.id });
    if (!adaptation) throw new Error("Missing adaptation");
    const [publication] = await db
      .insert(schema.publications)
      .values({
        orgId,
        adaptationId: adaptation.id,
        channelId: destination,
        status: "published",
        externalId,
      })
      .returning({ id: schema.publications.id });
    if (!publication) throw new Error("Missing publication");
    return publication.id;
  }

  function job(id = publicationId): VkMetricsJob {
    return { orgId, brandId, channelId, publicationId: id };
  }

  it("stays off by default and rejects a forged tenant or brand before calling VK", async () => {
    const sent: VkMetricsJob[] = [];
    const boss = {
      send: async (queue: string, payload: VkMetricsJob) => {
        expect(queue).toBe(VK_METRICS_QUEUE);
        sent.push(payload);
      },
    } as unknown as Parameters<typeof service.scan>[0];
    expect(await service.scan(boss)).toBe(0);
    await service.handle(job());
    expect(calls).toBe(0);
    await db
      .update(schema.channels)
      .set({ metricsAutoRefresh: true })
      .where(eq(schema.channels.id, channelId));
    expect(await service.scan(boss)).toBe(1);
    expect(sent).toEqual([job()]);
    await service.handle({ ...job(), orgId: otherOrgId });
    await service.handle({ ...job(), brandId: randomUUID() });
    expect(calls).toBe(0);
  });

  it("claims once under concurrency and preserves unknown counters and measured zero", async () => {
    await Promise.all([service.handle(job()), service.handle(job())]);
    expect(calls).toBe(1);
    const [metric] = await db
      .select({
        status: schema.publicationMetrics.status,
        views: schema.publicationMetrics.views,
        likes: schema.publicationMetrics.likes,
        comments: schema.publicationMetrics.comments,
      })
      .from(schema.publicationMetrics)
      .where(
        and(
          eq(schema.publicationMetrics.orgId, orgId),
          eq(schema.publicationMetrics.publicationId, publicationId),
        ),
      );
    expect(metric).toEqual({ status: "available", views: 0, likes: 4, comments: null });
    await service.handle(job());
    expect(calls).toBe(1);
    await db
      .update(schema.channels)
      .set({ metricsAutoRefresh: false })
      .where(eq(schema.channels.id, channelId));
    expect(
      await service.scan({
        send: async () => {
          throw new Error("disabled channel queued");
        },
      } as unknown as Parameters<typeof service.scan>[0]),
    ).toBe(0);
    await service.handle(job());
    expect(calls).toBe(1);
  });

  it("records unavailable and provider errors with null counters", async () => {
    await db
      .update(schema.channels)
      .set({ metricsAutoRefresh: true })
      .where(eq(schema.channels.id, channelId));
    const missingId = await addPublication("2");
    const errorId = await addPublication("3");
    await service.handle(job(missingId));
    await service.handle(job(errorId));
    const rows = await db
      .select({
        id: schema.publicationMetrics.publicationId,
        status: schema.publicationMetrics.status,
        views: schema.publicationMetrics.views,
      })
      .from(schema.publicationMetrics)
      .where(eq(schema.publicationMetrics.orgId, orgId));
    expect(rows.find((row) => row.id === missingId)).toMatchObject({
      status: "unavailable",
      views: null,
    });
    expect(rows.find((row) => row.id === errorId)).toMatchObject({ status: "error", views: null });
  });

  it("only queues verified Instagram media and guards queued and in-flight observations", async () => {
    const instagramId = randomUUID();
    await db.insert(schema.channels).values({
      id: instagramId,
      orgId,
      brandId,
      platform: "instagram_native",
      name: "Studio",
      connectionTarget: "instagram:88",
      connectionApplicationId: "123456",
      connectionScopes: "instagram_business_basic instagram_business_manage_insights",
      connectionGeneration: 1,
      connectionExpiresAt: new Date(Date.now() + 3600_000),
      credentialsEncrypted: encryptJson({ accountId: "88" }, process.env.APP_ENCRYPTION_KEY ?? ""),
    });
    const id = await addPublication("926", instagramId);
    await addPublication("927", instagramId);
    const [receipt] = await db
      .select({
        adaptationId: schema.adaptations.id,
        contentItemId: schema.adaptations.contentItemId,
      })
      .from(schema.adaptations)
      .innerJoin(schema.publications, eq(schema.publications.adaptationId, schema.adaptations.id))
      .where(and(eq(schema.publications.orgId, orgId), eq(schema.publications.id, id)));
    if (!receipt) throw new Error("Missing Instagram fixture");
    await db.insert(schema.metaPublicationStages).values({
      orgId,
      brandId,
      channelId: instagramId,
      ...receipt,
      platform: "instagram_native",
      target: "instagram:88",
      phase: "published",
      attempt: 1,
      credentialGeneration: 1,
      inputHash: "d".repeat(64),
      frozenInput: {
        version: 1,
        platform: "instagram_native",
        text: "Photo",
        image: {
          mediaId: randomUUID(),
          mimeType: "image/jpeg",
          sha256: "a".repeat(64),
          byteSize: 500,
          width: 1080,
          height: 1350,
        },
      },
      containerId: "456",
      finalPublicationId: id,
      externalId: "926",
      preparationDeadline: new Date(Date.now() + 3600_000),
    });
    const queued: VkMetricsJob[] = [];
    const boss = {
      send: async (_: string, payload: VkMetricsJob) => {
        if (payload.channelId === instagramId) queued.push(payload);
      },
    } as unknown as Parameters<typeof service.scan>[0];
    const toggle = async (enabled: boolean) =>
      db
        .update(schema.channels)
        .set({ metricsAutoRefresh: enabled })
        .where(eq(schema.channels.id, instagramId));
    await service.scan(boss);
    expect(queued).toEqual([]);
    await toggle(true);
    await service.scan(boss);
    const payload = { ...job(id), channelId: instagramId };
    expect(queued).toEqual([payload]);
    await service.handle({ ...payload, orgId: otherOrgId });
    await toggle(false);
    await service.handle(payload);
    expect(readInsights).not.toHaveBeenCalled();
    await toggle(true);
    readInsights.mockImplementationOnce(async () => {
      await toggle(false);
      return { views: 12, likes: 5, comments: 0, shares: 0 };
    });
    await Promise.all([service.handle(payload), service.handle(payload)]);
    expect(readInsights).toHaveBeenCalledTimes(1);
    expect(readInsights).toHaveBeenCalledWith({ accountId: "88" }, "instagram:88", "926");
    const [observed] = await db
      .select({ status: schema.publicationMetrics.status, views: schema.publicationMetrics.views })
      .from(schema.publicationMetrics)
      .where(eq(schema.publicationMetrics.publicationId, id));
    expect(observed).toEqual({ status: "unavailable", views: null });

    // A job can sit in the queue while an editor refreshes manually.
    await toggle(true);
    const ageObservation = (minutes: number, status: "available" | "error") =>
      db
        .update(schema.publicationMetrics)
        .set({ status, checkedAt: new Date(Date.now() - minutes * 60_000) })
        .where(eq(schema.publicationMetrics.publicationId, id));
    await ageObservation(16, "available");
    await service.handle(payload);
    await ageObservation(59, "error");
    await service.handle(payload);
    expect(readInsights).toHaveBeenCalledTimes(1);
    await ageObservation(25 * 60, "available");
    readInsights.mockResolvedValueOnce({ views: 34, likes: 0, comments: null, shares: 1 });
    await service.handle(payload);
    expect(readInsights).toHaveBeenCalledTimes(2);
    await ageObservation(25 * 60, "available");
    await db
      .update(schema.publications)
      .set({ createdAt: new Date(Date.now() - 91 * 86_400_000) })
      .where(eq(schema.publications.id, id));
    await service.handle(payload);
    expect(readInsights).toHaveBeenCalledTimes(2);
  });

  it("queues only confirmed LinkedIn Page posts and discards results after revocation", async () => {
    const pageId = randomUUID();
    await db.insert(schema.channels).values({
      id: pageId,
      orgId,
      brandId,
      platform: "linkedin",
      name: "Studio",
      connectionTarget: "urn:li:organization:88",
      connectionScopes: "openid profile rw_organization_admin w_organization_social",
      connectionExpiresAt: new Date(Date.now() + 3600_000),
      linkedinInsightsEnabled: true,
      metricsAutoRefresh: true,
      credentialsEncrypted: encryptJson(
        { authorUrn: "urn:li:organization:88" },
        process.env.APP_ENCRYPTION_KEY ?? "",
      ),
    });
    const id = await addPublication("urn:li:share:941", pageId);
    await addPublication("urn:li:activity:12", pageId);
    const payload = { ...job(id), channelId: pageId };
    const queued: VkMetricsJob[] = [];
    await service.scan({
      send: async (_: string, next: VkMetricsJob) => {
        if (next.channelId === pageId) queued.push(next);
      },
    } as unknown as Parameters<typeof service.scan>[0]);
    expect(queued).toEqual([payload]);
    await service.handle({ ...payload, orgId: otherOrgId });
    expect(readLinkedin).not.toHaveBeenCalled();
    readLinkedin.mockImplementationOnce(async () => {
      await db
        .update(schema.channels)
        .set({ metricsAutoRefresh: false, linkedinInsightsEnabled: false })
        .where(eq(schema.channels.id, pageId));
      return { views: null, impressions: 42, likes: null, comments: 1, shares: null };
    });
    await Promise.all([service.handle(payload), service.handle(payload)]);
    await service.handle(payload);
    expect(readLinkedin).toHaveBeenCalledTimes(1);
    const [observed] = await db
      .select({
        status: schema.publicationMetrics.status,
        impressions: schema.publicationMetrics.impressions,
      })
      .from(schema.publicationMetrics)
      .where(eq(schema.publicationMetrics.publicationId, id));
    expect(observed).toEqual({ status: "unavailable", impressions: null });
  });
});
