import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { Test } from "@nestjs/testing";
import {
  editorialPlanCreateSchema,
  editorialPlanListSchema,
  editorialPlanSummarySchema,
  encodeContentCursor,
  encodePublicContentCursorV2,
  publicContentListV2Schema,
} from "@pubrick/shared";
import sharp from "sharp";
import request from "supertest";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const url = process.env.TEST_DATABASE_URL;

/**
 * One collection endpoint, and everything this file needs to prove it is
 * tenant-scoped.
 *
 * `seed` creates ONE row of the collection for the caller and reports back both
 * the value that identifies it in the response and every URL that lists it —
 * query-parameter branches included. A filtered branch is a SECOND copy of the
 * tenancy predicate in the query builder, and a test that only ever sends the
 * bare path proves nothing about it: that is exactly how
 * `GET /api/channels?brandId=` came to have a correct org filter that no test
 * observed.
 */
type ListEndpoint = {
  /** The `@Controller("…")` path. The ratchet at the bottom matches on this. */
  controller: string;
  /** Distinguishes named collections on the same guarded controller. */
  label?: string;
  /** Pulls the identifying value out of one row of the response. */
  identify: (row: Record<string, unknown>) => string;
  /** Unwrap a collection response that also carries metadata. */
  rows?: (body: unknown) => Record<string, unknown>[];
  seed: (agent: request.Agent) => Promise<Seeded>;
  /** A foreign brand id is rejected before listing, rather than returning an empty list. */
  foreignBrandNotFound?: boolean;
};

type Seeded = {
  /** What `identify` will return for the row this seed just created. */
  id: string;
  /** Every list URL that must contain it — one per branch of the query. */
  paths: string[];
  /** Public routes have no cookie authority; seed supplies their bearer key. */
  bearer?: string;
  /** Mutually exclusive filters prepare their actual saved state before a positive read. */
  beforeList?: (path: string) => Promise<void>;
};

/**
 * Endpoints that answer a bare `@Get()` and are NOT a tenant collection.
 * Keyed by controller path, valued by the reason, because "no test" and "no
 * test needed" have to look different to the next reader.
 */
const NOT_A_TENANT_LIST: Record<string, string> = {
  health: "anonymous liveness probe; returns a status and a version, never a row",
  notifications:
    "one org-scoped settings singleton, not a collection; notifications.repository.e2e.spec.ts proves another org sees only its defaults",
  "notifications/telegram-binding":
    "one current-user binding status singleton; telegram-binding.e2e.spec.ts proves other users and workspaces cannot read its candidate or challenge",
  "notifications/telegram-decisions":
    "one workspace bot setup status singleton; telegram-binding.e2e.spec.ts proves an unrelated workspace sees only its disabled defaults",
  "search-credentials":
    "one org-scoped search key setting, not a collection; search-credentials.e2e.spec.ts proves another org sees only its own configuration",
  "content/:id/visual-series":
    "one source post with format availability. instagram-carousel.e2e.spec.ts checks cross-organization reads and creation",
  "content/:id/instagram-studio/:format":
    "one versioned storyboard per scoped post and format, with tenant and brand isolation covered by instagram-studio.e2e.spec.ts",
  "content/:id/linkedin-document":
    "one versioned PDF per scoped post. instagram-carousel.e2e.spec.ts checks cross-organization reads, edits and approval",
  "content/:id/instagram-carousel":
    "one versioned project per scoped post; instagram-carousel.e2e.spec.ts verifies another organization cannot read or change it",
  "content/:id/claim-review":
    "the latest review for one scoped article, not a collection; claim-review.e2e.spec.ts proves another org receives 404",
  "brands/:brandId/feed":
    "one brand-scoped feed resource, not an array collection; feeds.e2e.spec.ts proves another org cannot read its URL or entries",
  "brands/:brandId/autopilot":
    "one brand-scoped settings resource, not an array collection; autopilot.e2e.spec.ts proves another org cannot read its URL or history",
  "channels/:id/posting-schedule":
    "one channel-scoped weekly schedule, not a collection; posting-queue.e2e.spec.ts proves another org receives 404 when reading it",
  "client-review/:token":
    "one bearer-capability preview, not a collection; client-review.e2e.spec.ts proves invalid and changed links close and status remains org-scoped",
  "media/meta/:orgId/:token":
    "one purpose-bound expiring bearer image, not a collection; media/meta-media.e2e.spec.ts proves exact reviewed bytes and rejects another tenant, changed parent/channel, expired or cancelled stage, changed hash and file bytes",
};

async function orgAgent(app: INestApplication): Promise<request.Agent> {
  const agent = request.agent(app.getHttpServer());
  const uniq = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  await agent
    .post("/api/auth/sign-up/email")
    .send({ email: `u${uniq}@example.com`, password: "password1234", name: "U" })
    .expect(200);
  const created = await agent
    .post("/api/auth/organization/create")
    .send({ name: `Org ${uniq}`, slug: `org-${uniq}` })
    .expect(200);
  await agent
    .post("/api/auth/organization/set-active")
    .send({ organizationId: created.body.id })
    .expect(200);
  return agent;
}

async function brandWithChannel(agent: request.Agent) {
  const brand = await agent.post("/api/brands").send({ name: "B" }).expect(201);
  const channel = await agent
    .post("/api/channels")
    .send({
      brandId: brand.body.id,
      platform: "telegram",
      name: "Main",
      credentials: { botToken: "123:abc", chatId: "-1001234567890" },
    })
    .expect(201);
  return { brandId: brand.body.id as string, channelId: channel.body.id as string };
}

const id = (row: Record<string, unknown>) => row.id as string;

/**
 * A queue cursor naming the position one millisecond after `createdAt`.
 *
 * ROUNDED UP, not down, and that is the load-bearing millisecond. The wire
 * carries `created_at` at millisecond precision while the column holds
 * microseconds, so the same instant written back as `.123000Z` names a moment
 * BEFORE the row it came from and the keyset predicate would exclude it. One
 * millisecond later is the nearest position that certainly includes it.
 */
function justAfter(createdAt: string): string {
  const at = new Date(Date.parse(createdAt) + 1).toISOString().replace("Z", "000Z");
  return encodeContentCursor({ createdAt: at, id: "00000000-0000-4000-8000-000000000000" });
}

function inboxCursor(
  orgId: string,
  brandId: string,
  collection: string,
  value: Record<string, unknown>,
  filter?: string,
) {
  const identity = [orgId, brandId, collection, ...(filter ? [filter] : [])];
  const scope = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return encodeURIComponent(Buffer.from(JSON.stringify({ scope, ...value })).toString("base64url"));
}

/** Persist the normalized collection writer's actual rows, without any Telegram or AI call. */
async function seedInbox(agent: request.Agent) {
  const { brandId, channelId } = await brandWithChannel(agent);
  const item = await agent
    .post("/api/content")
    .send({
      brandId,
      title: "Scoped discussion",
      body: "Published discussion",
      channelIds: [channelId],
    })
    .expect(201);
  const adaptationId = item.body.adaptations[0].id as string;
  const { createDb, schema } = await import("@pubrick/db");
  const { eq } = await import("drizzle-orm");
  const fixture = createDb(url as string);
  try {
    const [adaptation] = await fixture.db
      .update(schema.adaptations)
      .set({ status: "published", attemptCount: 1 })
      .where(eq(schema.adaptations.id, adaptationId))
      .returning({ orgId: schema.adaptations.orgId });
    if (!adaptation) throw new Error("Expected owned discussion adaptation");
    const orgId = adaptation.orgId;
    const [publication] = await fixture.db
      .insert(schema.publications)
      .values({
        orgId,
        adaptationId,
        channelId,
        status: "published",
        attempt: 1,
        externalId: "7",
        externalUrl: "https://t.me/pubrick/7",
      })
      .returning({ id: schema.publications.id, createdAt: schema.publications.createdAt });
    if (!publication) throw new Error("Expected owned discussion publication");
    const at = new Date();
    const [conversation] = await fixture.db
      .insert(schema.inboxConversations)
      .values({
        orgId,
        brandId,
        publicationId: publication.id,
        postUrl: "https://t.me/pubrick/7",
        title: "Scoped discussion",
        peerId: -1001234567890,
        rootId: 7,
        activityRevision: 1,
        readRevision: 0,
        collectionRevision: 1,
        lastActivityAt: at,
        collectedAt: at,
        windowMaxId: 8,
      })
      .returning({ id: schema.inboxConversations.id });
    if (!conversation) throw new Error("Expected normalized discussion conversation");
    const [message] = await fixture.db
      .insert(schema.inboxMessages)
      .values({
        orgId,
        brandId,
        conversationId: conversation.id,
        providerMessageId: 8,
        body: "Scoped normalized reply",
        publishedAt: at,
      })
      .returning({ id: schema.inboxMessages.id });
    const [activity] = await fixture.db
      .insert(schema.inboxActivities)
      .values({
        orgId,
        brandId,
        conversationId: conversation.id,
        activityAt: at,
      })
      .returning({ seq: schema.inboxActivities.seq });
    if (!message || !activity) throw new Error("Expected normalized discussion activity");
    return {
      orgId,
      brandId,
      conversationId: conversation.id,
      messageId: message.id,
      publicationId: publication.id,
      publicationAt: publication.createdAt,
      activityAt: at,
      window: activity.seq.toString(),
    };
  } finally {
    await fixture.pool.end();
  }
}

const LIST_ENDPOINTS: ListEndpoint[] = [
  {
    controller: "calendar/editorial-plans",
    identify: id,
    rows: (body) => editorialPlanListSchema.parse(body),
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      const today = new Date().toISOString().slice(0, 10);
      const draft = editorialPlanCreateSchema.parse({
        brandId,
        name: "Scoped weekly plan",
        brief: "Write a useful social post",
        channelIds: [channelId],
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        localTime: "23:59",
        timezone: "UTC",
        startDate: today,
        endDate: today,
      });
      const response = await agent.post("/api/calendar/editorial-plans").send(draft).expect(201);
      const plan = editorialPlanSummarySchema.parse(response.body);
      expect(plan.enabled).toBe(false);
      expect(plan.occurrences).toEqual([]);
      return {
        id: plan.id,
        paths: [`/api/calendar/editorial-plans?brandId=${brandId}`],
      };
    },
  },
  {
    controller: "webhooks",
    identify: id,
    seed: async (agent) => {
      const webhook = await agent
        .post("/api/webhooks")
        .send({ name: "Tenant list ratchet", url: "https://hooks.example.com/pubrick" })
        .expect(201);
      return { id: webhook.body.id as string, paths: ["/api/webhooks"] };
    },
  },
  {
    controller: "api-keys",
    identify: id,
    seed: async (agent) => {
      const key = await agent
        .post("/api/api-keys")
        .send({ name: "List ratchet", scope: "content:read" })
        .expect(201);
      return { id: key.body.id as string, paths: ["/api/api-keys"] };
    },
  },
  {
    controller: "v1/content",
    identify: id,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      const item = await agent
        .post("/api/content")
        .send({ brandId, body: "Public read.", channelIds: [channelId] })
        .expect(201);
      const key = await agent
        .post("/api/api-keys")
        .send({ name: "List ratchet", scope: "content:read" })
        .expect(201);
      return {
        id: item.body.id as string,
        bearer: key.body.key as string,
        paths: [
          "/api/v1/content",
          "/api/v1/content?status=draft",
          `/api/v1/content?cursor=${encodeURIComponent(justAfter(item.body.createdAt as string))}`,
        ],
      };
    },
  },
  {
    controller: "v2/content",
    identify: id,
    rows: (body) => publicContentListV2Schema.parse(body).rows,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      const writeKey = await agent
        .post("/api/api-keys")
        .send({ name: "V2 import ratchet", scope: "content:create" })
        .expect(201);
      const item = await agent
        .post("/api/v2/content")
        .set("Authorization", `Bearer ${writeKey.body.key}`)
        .set("Idempotency-Key", `tenant-list-${brandId}`)
        .send({ brandId, body: "Imported public read.", channelIds: [channelId] })
        .expect(201);
      const key = await agent
        .post("/api/api-keys")
        .send({ name: "V2 list ratchet", scope: "content:read" })
        .expect(201);
      const detail = await agent
        .get(`/api/v2/content/${item.body.id}`)
        .set("Authorization", `Bearer ${key.body.key}`)
        .expect(200);
      const cursor = encodePublicContentCursorV2({
        createdAt: new Date(Date.parse(detail.body.createdAt as string) + 1)
          .toISOString()
          .replace("Z", "000Z"),
        id: "00000000-0000-4000-8000-000000000000",
      });
      return {
        id: item.body.id as string,
        bearer: key.body.key as string,
        paths: [
          "/api/v2/content",
          "/api/v2/content?status=draft",
          "/api/v2/content?limit=1",
          `/api/v2/content?cursor=${encodeURIComponent(cursor)}`,
          `/api/v2/content?status=draft&limit=1&cursor=${encodeURIComponent(cursor)}`,
        ],
      };
    },
  },
  {
    controller: "v1/brands/:brandId/publications",
    identify: id,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      const item = await agent
        .post("/api/content")
        .send({ brandId, body: "Public delivery status.", channelIds: [channelId] })
        .expect(201);
      const adaptationId = item.body.adaptations[0].id as string;
      const { createDb, schema } = await import("@pubrick/db");
      const { eq } = await import("drizzle-orm");
      const { db, pool } = createDb(url as string);
      const [adaptation] = await db
        .update(schema.adaptations)
        .set({ status: "failed", failureReason: "platform_rejected" })
        .where(eq(schema.adaptations.id, adaptationId))
        .returning({ createdAt: schema.adaptations.createdAt });
      await pool.end();
      const key = await agent
        .post("/api/api-keys")
        .send({ name: "Publication list ratchet", scope: "publications:read" })
        .expect(201);
      return {
        id: adaptationId,
        bearer: key.body.key as string,
        paths: [
          `/api/v1/brands/${brandId}/publications`,
          `/api/v1/brands/${brandId}/publications?filter=all`,
          `/api/v1/brands/${brandId}/publications?cursor=${encodeURIComponent(justAfter(adaptation?.createdAt.toISOString() as string))}`,
        ],
      };
    },
  },
  {
    controller: "calendar/memorable-dates",
    identify: id,
    rows: (body) => (body as { dates: Record<string, unknown>[] }).dates,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const brand = await agent.post("/api/brands").send({ name: "Date brand" }).expect(201);
      const date = await agent
        .post("/api/calendar/memorable-dates")
        .send({
          brandId: brand.body.id,
          monthDay: "02-29",
          title: "Leap day",
          leadDays: 14,
          suggestedContentTypes: ["social_post"],
          isActive: true,
        })
        .expect(201);
      return {
        id: date.body.id as string,
        paths: [`/api/calendar/memorable-dates?brandId=${brand.body.id}`],
      };
    },
  },
  {
    controller: "calendar/slots",
    identify: id,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      const slot = await agent
        .post("/api/calendar/slots")
        .send({
          brandId,
          scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
          brief: "Our launch",
          channelIds: [channelId],
        })
        .expect(201);
      const from = encodeURIComponent(new Date().toISOString());
      const to = encodeURIComponent(new Date(Date.now() + 3 * 86_400_000).toISOString());
      return {
        id: slot.body.id as string,
        paths: [`/api/calendar/slots?brandId=${brandId}&from=${from}&to=${to}`],
      };
    },
  },
  {
    controller: "calendar/editorial-placeholders",
    identify: id,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const brand = await agent.post("/api/brands").send({ name: "Editorial brand" }).expect(201);
      const placeholder = await agent
        .post("/api/calendar/editorial-placeholders")
        .send({ brandId: brand.body.id, date: "2026-09-30", notes: "Editorial hold" })
        .expect(201);
      return {
        id: placeholder.body.id as string,
        paths: [
          `/api/calendar/editorial-placeholders?brandId=${brand.body.id}&from=2026-09-01&to=2026-10-01`,
        ],
      };
    },
  },
  {
    controller: "media",
    identify: id,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const brand = await agent.post("/api/brands").send({ name: "Media brand" }).expect(201);
      const bytes = await sharp({
        create: { width: 2, height: 2, channels: 3, background: "#ad5438" },
      })
        .png()
        .toBuffer();
      const uploaded = await agent
        .post(`/api/media?brandId=${brand.body.id}`)
        .attach("file", bytes, { filename: "cover.png", contentType: "image/png" })
        .expect(201);
      return {
        id: uploaded.body.id as string,
        paths: [
          `/api/media?brandId=${brand.body.id}`,
          `/api/media?brandId=${brand.body.id}&offset=0`,
        ],
      };
    },
  },
  {
    controller: "brands",
    identify: id,
    seed: async (agent) => {
      const brand = await agent.post("/api/brands").send({ name: "B" }).expect(201);
      return { id: brand.body.id as string, paths: ["/api/brands"] };
    },
  },
  {
    controller: "brands/:brandId/access",
    identify: (row) => row.memberId as string,
    rows: (body) => (body as { members: Record<string, unknown>[] }).members,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const brand = await agent.post("/api/brands").send({ name: "Access brand" }).expect(201);
      const access = await agent.get(`/api/brands/${brand.body.id}/access`).expect(200);
      const owner = access.body.members.find((member: { role: string }) => member.role === "owner");
      if (!owner) throw new Error("Organization owner missing from access list");
      return { id: owner.memberId as string, paths: [`/api/brands/${brand.body.id}/access`] };
    },
  },
  {
    controller: "knowledge",
    identify: id,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const brand = await agent.post("/api/brands").send({ name: "B" }).expect(201);
      const entry = await agent
        .post("/api/knowledge")
        .send({
          brandId: brand.body.id,
          title: "Origin",
          content: "Arabica beans",
          category: "product_info",
        })
        .expect(201);
      return { id: entry.body.id as string, paths: [`/api/knowledge?brandId=${brand.body.id}`] };
    },
  },
  {
    controller: "channels",
    identify: id,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      // Both branches. The brand-filtered one is the URL the channels screen
      // actually loads, and it carries an id the OTHER org can guess at.
      return { id: channelId, paths: ["/api/channels", `/api/channels?brandId=${brandId}`] };
    },
  },
  {
    controller: "sources",
    identify: id,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const brand = await agent.post("/api/brands").send({ name: "Newsroom" }).expect(201);
      const source = await agent
        .post("/api/sources")
        .send({
          brandId: brand.body.id,
          name: "Journal",
          url: "https://example.com/feed.xml",
        })
        .expect(201);
      return {
        id: source.body.id as string,
        paths: [`/api/sources?brandId=${brand.body.id}`],
      };
    },
  },
  {
    controller: "topics",
    identify: id,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const brand = await agent.post("/api/brands").send({ name: "Ideas" }).expect(201);
      const topic = await agent
        .post("/api/topics")
        .send({ brandId: brand.body.id, title: "A better market report" })
        .expect(201);
      return { id: topic.body.id as string, paths: [`/api/topics?brandId=${brand.body.id}`] };
    },
  },
  {
    controller: "content",
    identify: id,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      const item = await agent
        .post("/api/content")
        .send({ brandId, body: "Mine.", channelIds: [channelId] })
        .expect(201);
      return {
        id: item.body.id as string,
        // THREE BRANCHES, and the third is the one design 0009 added: a keyset
        // page carries a SECOND copy of the tenancy predicate, in a `where`
        // built from a different set of clauses, and the bare path never
        // reaches it. That is exactly how `GET /api/channels?brandId=` came to
        // have a correct org filter nobody observed.
        //
        // The cursor is positioned one millisecond AFTER this row, so the row
        // is inside the page rather than excluded by it — the positive
        // assertion above has to stay meaningful — and close enough to the
        // boundary that a cursor silently ignored and a cursor applied are not
        // the same request. It carries the OWNER's position when the stranger
        // replays it, which is the whole point of the second loop below: a
        // cursor names an instant, instants are not owned, and the only thing
        // between it and another tenant's rows is `org_id` in the query.
        paths: [
          "/api/content",
          "/api/content?status=draft",
          `/api/content?cursor=${encodeURIComponent(justAfter(item.body.createdAt as string))}`,
        ],
      };
    },
  },
  {
    controller: "content/:id/meta-preparations",
    identify: (row) => row.stageId as string,
    rows: (body) => (body as { stages: Record<string, unknown>[] }).stages,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      const item = await agent
        .post("/api/content")
        .send({ brandId, body: "Scoped retained preparation", channelIds: [channelId] })
        .expect(201);
      const { createDb, schema } = await import("@pubrick/db");
      const { eq } = await import("drizzle-orm");
      const fixture = createDb(url as string);
      const stageId = randomUUID();
      const anchorId = randomUUID();
      const at = new Date();
      let orgId: string;
      try {
        const [content] = await fixture.db
          .select({ orgId: schema.contentItems.orgId })
          .from(schema.contentItems)
          .where(eq(schema.contentItems.id, item.body.id));
        if (!content) throw new Error("Expected owned preparation content");
        orgId = content.orgId;
        // Retained UUIDs intentionally outlive deleted adapters/channels. The live scoped item
        // still grants read authority, while an absent destination prevents recovery.
        await fixture.db.insert(schema.metaPublicationStages).values({
          id: stageId,
          orgId,
          brandId,
          contentItemId: item.body.id,
          adaptationId: randomUUID(),
          channelId: randomUUID(),
          platform: "threads",
          attempt: 1,
          inputHash: "a".repeat(64),
          frozenInput: { version: 1, platform: "threads", text: "Reviewed content" },
          target: "threads:123",
          credentialGeneration: 1,
          phase: "preparation_unknown",
          failureReason: "preparation_receipt_lost",
          createdAt: at,
          preparationDeadline: new Date(at.getTime() + 3_600_000),
        });
      } finally {
        await fixture.pool.end();
      }
      const base = `/api/content/${item.body.id}/meta-preparations`;
      return {
        id: stageId,
        paths: [base, `${base}?cursor=${anchorId}`],
        beforeList: async (path) => {
          if (!path.includes("?cursor=")) return;
          const anchor = createDb(url as string);
          try {
            const createdAt = new Date(at.getTime() + 1);
            await anchor.db.insert(schema.metaPublicationStages).values({
              id: anchorId,
              orgId,
              brandId,
              contentItemId: item.body.id,
              adaptationId: randomUUID(),
              channelId: randomUUID(),
              platform: "threads",
              attempt: 1,
              inputHash: "b".repeat(64),
              frozenInput: { version: 1, platform: "threads", text: "Cursor anchor" },
              target: "threads:123",
              credentialGeneration: 1,
              phase: "cancelled",
              createdAt,
              preparationDeadline: new Date(createdAt.getTime() + 3_600_000),
            });
          } finally {
            await anchor.pool.end();
          }
        },
      };
    },
  },
  {
    controller: "brands/:brandId/inbox",
    identify: id,
    rows: (body) => (body as { rows: Record<string, unknown>[] }).rows,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const fixture = await seedInbox(agent);
      const base = `/api/brands/${fixture.brandId}/inbox`;
      const paths = [base];
      for (const filter of ["open", "resolved", "all"] as const) {
        const cursor = inboxCursor(
          fixture.orgId,
          fixture.brandId,
          "conversations",
          {
            window: fixture.window,
            at: new Date(fixture.activityAt.getTime() + 1).toISOString(),
            id: "00000000-0000-4000-8000-000000000000",
          },
          filter,
        );
        paths.push(`${base}?filter=${filter}`, `${base}?filter=${filter}&cursor=${cursor}`);
      }
      return {
        id: fixture.conversationId,
        paths,
        beforeList: async (path) => {
          await agent
            .post(`${base}/${fixture.conversationId}/state`)
            .send({
              action: path.includes("filter=resolved") ? "resolve" : "reopen",
              expectedActivityRevision: 1,
            })
            .expect(200);
        },
      };
    },
  },
  {
    controller: "brands/:brandId/inbox",
    label: "publications",
    identify: id,
    rows: (body) => (body as { rows: Record<string, unknown>[] }).rows,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const fixture = await seedInbox(agent);
      const base = `/api/brands/${fixture.brandId}/inbox/publications`;
      const cursor = inboxCursor(fixture.orgId, fixture.brandId, "publications", {
        window: "0",
        at: new Date(fixture.publicationAt.getTime() + 1).toISOString(),
        id: "00000000-0000-4000-8000-000000000000",
      });
      return { id: fixture.publicationId, paths: [base, `${base}?cursor=${cursor}`] };
    },
  },
  {
    controller: "brands/:brandId/inbox",
    label: "messages",
    identify: id,
    rows: (body) => (body as { rows: Record<string, unknown>[] }).rows,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const fixture = await seedInbox(agent);
      const base = `/api/brands/${fixture.brandId}/inbox/${fixture.conversationId}/messages`;
      const cursor = inboxCursor(
        fixture.orgId,
        fixture.brandId,
        "messages",
        { upper: 9, last: 9 },
        fixture.conversationId,
      );
      return { id: fixture.messageId, paths: [base, `${base}?cursor=${cursor}`] };
    },
  },
  {
    controller: "brands/:brandId/publications",
    identify: id,
    rows: (body) => (body as { rows: Record<string, unknown>[] }).rows,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      const item = await agent
        .post("/api/content")
        .send({ brandId, body: "Review this delivery.", channelIds: [channelId] })
        .expect(201);
      const adaptationId = item.body.adaptations[0].id as string;
      const { createDb, schema } = await import("@pubrick/db");
      const { eq } = await import("drizzle-orm");
      const { db, pool } = createDb(url as string);
      const [adaptation] = await db
        .update(schema.adaptations)
        .set({ status: "failed", failureReason: "platform_rejected" })
        .where(eq(schema.adaptations.id, adaptationId))
        .returning({ createdAt: schema.adaptations.createdAt });
      await pool.end();
      return {
        id: adaptationId,
        // Scheduled and published have separate positive branch tests in
        // content.e2e; this seed exercises both tenant predicates here.
        paths: [
          `/api/brands/${brandId}/publications`,
          `/api/brands/${brandId}/publications?filter=all`,
          `/api/brands/${brandId}/publications?cursor=${encodeURIComponent(justAfter(adaptation?.createdAt.toISOString() as string))}`,
        ],
      };
    },
  },
  {
    controller: "brands/:brandId/publications/archive",
    identify: id,
    rows: (body) => (body as { rows: Record<string, unknown>[] }).rows,
    foreignBrandNotFound: true,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      const item = await agent
        .post("/api/content")
        .send({ brandId, body: "Archived delivery.", channelIds: [channelId] })
        .expect(201);
      const adaptationId = item.body.adaptations[0].id as string;
      const { createDb, schema } = await import("@pubrick/db");
      const { eq } = await import("drizzle-orm");
      const { db, pool } = createDb(url as string);
      let receipt: { id: string; createdAt: Date };
      try {
        const [adaptation] = await db
          .select({ orgId: schema.adaptations.orgId })
          .from(schema.adaptations)
          .where(eq(schema.adaptations.id, adaptationId))
          .limit(1);
        if (!adaptation) throw new Error("Missing archive adaptation fixture");
        const [created] = await db
          .insert(schema.publications)
          .values({
            orgId: adaptation.orgId,
            adaptationId,
            channelId,
            status: "published",
            externalUrl: "https://t.me/pubrick/archived",
          })
          .returning({ id: schema.publications.id, createdAt: schema.publications.createdAt });
        if (!created) throw new Error("Missing archive receipt fixture");
        receipt = created;
      } finally {
        await pool.end();
      }
      await agent.delete(`/api/channels/${channelId}`).expect(200);
      return {
        id: receipt.id,
        paths: [
          `/api/brands/${brandId}/publications/archive`,
          `/api/brands/${brandId}/publications/archive?cursor=${encodeURIComponent(justAfter(receipt.createdAt.toISOString()))}`,
        ],
      };
    },
  },
  {
    controller: "runs",
    identify: id,
    seed: async (agent) => {
      const { brandId, channelId } = await brandWithChannel(agent);
      await agent
        .put("/api/ai-credentials")
        .send({ provider: "google", apiKey: "synthetic-tenancy-fixture-key" })
        .expect(200);
      const settings = await agent.get("/api/ai-credentials/text-settings").expect(200);
      await agent
        .put("/api/ai-credentials/text-settings")
        .send({
          provider: "google",
          model: "gemini-3.8-flash",
          expectedRevision: settings.body.revision,
        })
        .expect(200);
      const run = await agent
        .post("/api/runs")
        .send({ brandId, brief: "Write about our new release", channelIds: [channelId] })
        .expect(201);
      return { id: run.body.id as string, paths: ["/api/runs", "/api/runs?state=open"] };
    },
  },
  {
    controller: "ai-credentials",
    // `provider` is the resource's key and both orgs store the same one, so it
    // cannot tell two orgs' rows apart. `defaultModel` is free text and unique
    // per seed here, which is what makes "does not contain theirs" mean anything.
    identify: (row) => row.defaultModel as string,
    seed: async (agent) => {
      const model = `model-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      await agent
        .put("/api/ai-credentials")
        .send({ provider: "google", apiKey: "sk-test-key-0123456789", defaultModel: model })
        .expect(200);
      return { id: model, paths: ["/api/ai-credentials"] };
    },
  },
  {
    controller: "prompts",
    identify: id,
    seed: async (agent) => {
      const revision = await agent
        .post("/api/prompts/researcher/revisions")
        .send({ guidance: "Prefer primary sources." })
        .expect(201);
      return { id: revision.body.id as string, paths: ["/api/prompts"] };
    },
  },
];

describe.skipIf(!url)("every list endpoint returns only this org's rows", () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    process.env.DATABASE_URL = url as string;
    process.env.BETTER_AUTH_SECRET ??= "pubrick-test-secret";
    process.env.APP_ENCRYPTION_KEY ??= "6DGyBr9BbF2sVZmyO8dQ7HkNq1w4x5z6A7B8C9D0E1E=";
    // Migrations run once for the whole suite in vitest.global-setup.ts.
    const { AppModule } = await import("./app.module");
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ bodyParser: false });
    const { installPublicWriteParser } = await import("./public-api/public-write-parser");
    installPublicWriteParser(app);
    app.setGlobalPrefix("api");
    await app.init();
    // Listen for the whole file: supertest otherwise starts the server per
    // request and closes it when that request ends, killing any other request
    // in flight (see content.e2e.spec.ts for the measurement).
    await app.listen(0);
  });

  afterAll(async () => {
    await app.close();
  });

  it("v2/content: emitted pagination cursors stay scoped and v1 cursors are refused", async () => {
    const endpoint = LIST_ENDPOINTS.find((entry) => entry.controller === "v2/content");
    if (!endpoint) throw new Error("Missing v2 collection contract");
    const owner = await orgAgent(app);
    const first = await endpoint.seed(owner);
    const second = await endpoint.seed(owner);
    const stranger = await orgAgent(app);
    const foreign = await endpoint.seed(stranger);
    const read = (path: string, bearer = first.bearer) =>
      owner.get(path).set("Authorization", `Bearer ${bearer}`);
    const page = publicContentListV2Schema.parse(
      (await read("/api/v2/content?status=draft&limit=1").expect(200)).body,
    );
    expect(page.rows.map(id)).toEqual([second.id]);
    expect(page.nextCursor).toMatch(/^v2\.content\./);
    const next = `/api/v2/content?status=draft&limit=1&cursor=${encodeURIComponent(page.nextCursor as string)}`;
    const later = publicContentListV2Schema.parse((await read(next).expect(200)).body);
    expect(later.rows.map(id)).toEqual([first.id]);
    expect(later.nextCursor).toBeNull();
    const outsider = publicContentListV2Schema.parse(
      (await read(next, foreign.bearer).expect(200)).body,
    );
    expect(outsider.rows.map(id)).not.toContain(first.id);
    expect(outsider.rows.map(id)).not.toContain(second.id);
    await read(
      `/api/v2/content?cursor=${encodeURIComponent(justAfter(new Date().toISOString()))}`,
    ).expect(400);
    await read("/api/v2/content?unknown=true").expect(400);
    await read("/api/v2/content?limit=0").expect(400);
    await read("/api/v2/content?status=unknown").expect(400);
  });

  for (const endpoint of LIST_ENDPOINTS) {
    it(`${endpoint.controller}${endpoint.label ? `/${endpoint.label}` : ""}: mine on every branch, and never theirs`, async () => {
      const stranger = await orgAgent(app);
      const mine = await endpoint.seed(stranger);
      const owner = await orgAgent(app);
      const theirs = await endpoint.seed(owner);

      // Asserted POSITIVELY: the stranger has a row of its own on every branch,
      // so an endpoint that answered `[]` to everything — a broken query, a
      // filter on the wrong column — cannot pass for correct scoping.
      for (const path of mine.paths) {
        await mine.beforeList?.(path);
        const query = stranger.get(path);
        if (mine.bearer) query.set("Authorization", `Bearer ${mine.bearer}`);
        const body = (await query.expect(200)).body as unknown;
        const listed = endpoint.rows ? endpoint.rows(body) : (body as Record<string, unknown>[]);
        expect(listed.map(endpoint.identify)).toEqual([mine.id]);
      }

      // And the same request the OWNER makes, made by the stranger. For a
      // parameterised branch this is a different URL carrying the owner's ids,
      // which is the only way to reach that branch's copy of the predicate: the
      // stranger asking with its OWN parameters would be filtered correctly by
      // the parameter alone and prove nothing.
      for (const path of theirs.paths) {
        if (endpoint.foreignBrandNotFound) {
          const query = stranger.get(path);
          if (mine.bearer) query.set("Authorization", `Bearer ${mine.bearer}`);
          await query.expect(404);
        } else {
          const query = stranger.get(path);
          if (mine.bearer) query.set("Authorization", `Bearer ${mine.bearer}`);
          const body = (await query.expect(200)).body as unknown;
          const listed = endpoint.rows ? endpoint.rows(body) : (body as Record<string, unknown>[]);
          expect(listed.map(endpoint.identify)).not.toContain(theirs.id);
        }
      }
    });
  }
});

/**
 * The ratchet, and the reason this file is a table rather than five tests
 * written out longhand.
 *
 * Every finding above was of one shape: a filter that was present, correct, and
 * observed by nothing. The tests answer today's instances; this answers the
 * next one, by making a collection endpoint that nobody scoped a FAILING BUILD
 * rather than a quiet omission. It runs without a database, so it fails in the
 * same second as a typo.
 *
 * Below sits a SECOND, broader property over the same controllers: not just
 * "does the list have a scoping test", but "does every route — list, get-one,
 * write, whatever verb — actually carry the guard that makes org scoping
 * possible at all". They share one AST walk (`parseController`) rather than
 * each re-deriving "what is a route" from the source text in its own way —
 * that duplication is exactly how a scanner drifts from what it claims to
 * cover. The two properties stay separate assertions because they check
 * different things: the first is about the QUERY (does the filter exist and
 * get exercised), the second is about the GUARD (does `orgId` even reach the
 * request in the first place, which is the precondition for the first
 * property meaning anything).
 */

const controllersRoot = join(process.cwd(), "src");

function controllerFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return controllerFiles(path);
    return entry.endsWith(".controller.ts") ? [path] : [];
  });
}

/** HTTP-verb decorators that mark a class method as a route handler. */
const HTTP_VERBS = new Set(["Get", "Post", "Put", "Patch", "Delete", "All", "Options", "Head"]);

type DecoratorInfo = { name: string; args: readonly ts.Expression[] };

/** A decorator's name and call arguments — `@Foo` and `@Foo()` both resolve, with
 *  an empty argument list for the bare form. Anything more exotic (a decorator
 *  expression that isn't a plain identifier, called or not) resolves to null and
 *  is refused by the caller rather than silently skipped. */
function decoratorInfo(decorator: ts.Decorator): DecoratorInfo | null {
  const expression = decorator.expression;
  if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)) {
    return { name: expression.expression.text, args: expression.arguments };
  }
  if (ts.isIdentifier(expression)) return { name: expression.text, args: [] };
  return null;
}

/** Every decorator on a class or method declaration, resolved via decoratorInfo.
 *  `null` entries (an unresolvable decorator expression) are kept as nulls so a
 *  caller that needs to notice them can, rather than the list just being shorter. */
function decorators(node: ts.ClassDeclaration | ts.MethodDeclaration): (DecoratorInfo | null)[] {
  const list = ts.canHaveDecorators(node) ? ts.getDecorators(node) : undefined;
  return (list ?? []).map(decoratorInfo);
}

function hasGuard(infos: (DecoratorInfo | null)[], guardName: string): boolean {
  return infos.some(
    (d) =>
      d?.name === "UseGuards" &&
      d.args.some((arg) => ts.isIdentifier(arg) && arg.text === guardName),
  );
}

function has(infos: (DecoratorInfo | null)[], name: string): boolean {
  return infos.some((d) => d?.name === name);
}

/** The literal string argument of the first decorator named `name`, if there is
 *  exactly one such argument and it is a plain string literal. `undefined` means
 *  the decorator is absent; `null` means it is present but not in that shape
 *  (a computed path, no argument where one is required) — the two are kept
 *  distinct so a caller can refuse the second instead of reading it as the first. */
function literalArg(infos: (DecoratorInfo | null)[], name: string): string | null | undefined {
  const found = infos.find((d): d is DecoratorInfo => d !== null && d.name === name);
  if (found === undefined) return undefined;
  if (found.args.length === 0) return null;
  const [arg] = found.args;
  return arg && ts.isStringLiteralLike(arg) ? arg.text : null;
}

type Route = {
  methodName: string;
  verb: string;
  /** `@Get()` with no argument — the collection route, per LIST_ENDPOINTS above. */
  bare: boolean;
  guarded: boolean;
  anonymous: boolean;
};

type ParsedController = {
  file: string;
  path: string;
  classGuarded: boolean;
  classAnonymous: boolean;
  /** Set by `@NotOrgScoped("reason")`; null when the decorator is absent. */
  notOrgScopedReason: string | null;
  routes: Route[];
};

type ControllerProblem = { file: string; reason: string };

/** Parses one `*.controller.ts` file into its route shape, or explains why it
 *  couldn't — fail-closed, same reason as db-tier.guard.spec.ts: a file this
 *  cannot read is a failure here, not a silent absence from either scan below. */
function parseController(
  file: string,
):
  | { controller: ParsedController; problem?: undefined }
  | { controller?: undefined; problem: ControllerProblem } {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const parseErrors =
    (source as unknown as { parseDiagnostics?: readonly ts.Diagnostic[] }).parseDiagnostics ?? [];
  if (parseErrors[0]) {
    return { problem: { file, reason: "does not parse, so nothing about it can be checked" } };
  }

  // A controller file may also export a helper class alongside the controller
  // (ai-credentials.controller.ts's ParseAiProviderPipe, for one) — the class
  // that carries `@Controller(...)` is the one this scan is about, not "the
  // only class in the file".
  const candidates = source.statements
    .filter(ts.isClassDeclaration)
    .map((candidate) => ({ candidate, infos: decorators(candidate) }))
    .filter(({ infos }) => literalArg(infos, "Controller") !== undefined);
  const only = candidates[0];
  if (!only || candidates.length !== 1) {
    return {
      problem: {
        file,
        reason: `expected exactly one class carrying @Controller(...), found ${candidates.length}`,
      },
    };
  }
  const { candidate: cls, infos: classInfos } = only;
  const path = literalArg(classInfos, "Controller");
  if (path === null || path === undefined) {
    return { problem: { file, reason: "@Controller(...) argument is not a plain string literal" } };
  }

  const notOrgScoped = classInfos.find((d) => d?.name === "NotOrgScoped");
  let notOrgScopedReason: string | null = null;
  if (notOrgScoped) {
    const [arg] = notOrgScoped.args;
    if (!arg || !ts.isStringLiteralLike(arg) || arg.text.trim().length === 0) {
      return {
        problem: { file, reason: "@NotOrgScoped(...) needs a non-empty string literal reason" },
      };
    }
    notOrgScopedReason = arg.text;
  }

  const routes: Route[] = [];
  for (const member of cls.members) {
    if (!ts.isMethodDeclaration(member)) continue;
    const methodInfos = decorators(member);
    const verbInfo = methodInfos.find((d) => d !== null && HTTP_VERBS.has(d.name));
    if (!verbInfo) continue; // not a route handler — a private helper method, most likely
    routes.push({
      methodName: member.name.getText(source),
      verb: verbInfo.name,
      bare: verbInfo.args.length === 0,
      guarded: hasGuard(methodInfos, "ActiveOrgGuard"),
      anonymous: has(methodInfos, "AllowAnonymous"),
    });
  }

  return {
    controller: {
      file,
      path,
      classGuarded: hasGuard(classInfos, "ActiveOrgGuard"),
      classAnonymous: has(classInfos, "AllowAnonymous"),
      notOrgScopedReason,
      routes,
    },
  };
}

function parseAllControllers(): { controllers: ParsedController[]; problems: ControllerProblem[] } {
  const controllers: ParsedController[] = [];
  const problems: ControllerProblem[] = [];
  for (const file of controllerFiles(controllersRoot)) {
    const result = parseController(file);
    if (result.problem) problems.push(result.problem);
    else controllers.push(result.controller);
  }
  return { controllers, problems };
}

describe("no collection endpoint ships without a scoping test", () => {
  it("finds the controllers at all — a scan that matches nothing is a green light for anything", () => {
    // Without this the whole ratchet degrades to `[] ⊆ registry` the first time
    // the layout or the working directory moves, and reports success forever.
    expect(controllerFiles(controllersRoot).length).toBeGreaterThanOrEqual(5);
  });

  it("parses every controller file", () => {
    const { problems } = parseAllControllers();
    expect(
      problems.map((p) => `${p.file}: ${p.reason}`),
      "A controller file this scan cannot parse reads identically to one with nothing to " +
        "report, which is the failure this file exists to remove:",
    ).toEqual([]);
  });

  it("has a table entry (or a written reason) for every bare @Get()", () => {
    const registered = new Set(LIST_ENDPOINTS.map((endpoint) => endpoint.controller));
    const { controllers } = parseAllControllers();
    const unscoped = new Set<string>();

    for (const controller of controllers) {
      // A bare `@Get()` is the collection route; `@Get(":id")` and `@Get("spend")`
      // address a single thing and are pinned by their own 404 tests.
      const hasBareGet = controller.routes.some((route) => route.verb === "Get" && route.bare);
      if (!hasBareGet) continue;
      if (registered.has(controller.path) || controller.path in NOT_A_TENANT_LIST) continue;
      unscoped.add(controller.path);
    }

    expect(
      [...unscoped],
      `These controllers list rows and no test proves the list is scoped to one org: ${[...unscoped].join(", ")}. ` +
        "Add an entry to LIST_ENDPOINTS in this file (a seed that creates one row and names every branch's URL), " +
        "or, if the endpoint returns nothing tenant-owned, say so in NOT_A_TENANT_LIST with a reason.",
    ).toEqual([]);
  });
});

/**
 * The broader property: org isolation does not depend on a developer
 * remembering `@UseGuards(ActiveOrgGuard)` on each new controller. `@OrgId()`
 * already throws loudly when used on an unguarded route (see org-id.decorator.ts)
 * — but only on a route actually exercised, and only if it reads orgId through
 * that decorator at all. A controller that reads orgId some other way, or a
 * write-only controller nobody wrote a request against yet, is caught by
 * nothing at runtime. This is the fail-closed backstop: every route in every
 * controller must be ActiveOrgGuard-protected, explicitly anonymous (no
 * session, so no organization to be active in — `health`, for instance), or
 * carry `@NotOrgScoped("reason")` (`invitations`, for instance — a pre-org
 * state where the concept does not apply). A route with none of the three
 * fails here, by name, rather than by however it happens to misbehave in
 * production.
 */
describe("every org-scoped controller route is protected by the guard", () => {
  it("finds routes to guard — a scan that matches nothing proves nothing below it", () => {
    const { controllers } = parseAllControllers();
    const routeCount = controllers.reduce((total, c) => total + c.routes.length, 0);
    expect(routeCount).toBeGreaterThanOrEqual(10);
  });

  it("guards, excuses anonymously, or excuses by name — every route, no fourth option", () => {
    const { controllers } = parseAllControllers();
    const unprotected: string[] = [];

    for (const controller of controllers) {
      for (const route of controller.routes) {
        const anonymous = controller.classAnonymous || route.anonymous;
        const guarded = controller.classGuarded || route.guarded;
        if (anonymous || guarded || controller.notOrgScopedReason !== null) continue;
        unprotected.push(`${controller.path} ${route.verb.toUpperCase()} ${route.methodName}()`);
      }
    }

    expect(
      unprotected,
      "These routes are reachable by an authenticated caller with no proof that they are " +
        "scoped to an organization: nothing binds them to ActiveOrgGuard, and nothing says " +
        `they legitimately run outside org scope: ${unprotected.join(", ")}. ` +
        "Add `@UseGuards(ActiveOrgGuard)` (class-level, unless only one route needs it), or " +
        "`@AllowAnonymous()` if the route genuinely runs with no session, or " +
        '`@NotOrgScoped("reason")` on the controller if the organization concept does not ' +
        "apply here — see org/not-org-scoped.decorator.ts.",
    ).toEqual([]);
  });
});
