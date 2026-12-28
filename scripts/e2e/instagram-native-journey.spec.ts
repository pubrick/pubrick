import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { submitSignup } from "./signup";

async function createStudio(page: Page, withObservation = false, pending = false) {
  const database = process.env.DATABASE_URL;
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: sandbox identity from the owned browser runner.
  const disposable = process.env.PUBRICK_E2E_DISPOSABLE;
  if (
    !database ||
    new URL(database).hostname !== "127.0.0.1" ||
    new URL(database).pathname !== "/pubrick_browser" ||
    !disposable?.startsWith("pubrick-browser-")
  )
    throw new Error("Owned Instagram browser stack required");
  // The dynamic upload handler rejects this before Nest authentication; the generic proxy returns 401.
  const unmarked = await page.request.post(
    `/api/content/${randomUUID()}/adaptations/${randomUUID()}/instagram/reel`,
    { data: {} },
  );
  expect(unmarked.status()).toBe(415);
  expect(await unmarked.text()).toBe("");
  const suffix = randomUUID().slice(0, 8);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/signup");
  await page.getByLabel("Name", { exact: true }).fill("Clay studio editor");
  await page.getByLabel("Email", { exact: true }).fill(`studio-${suffix}@browser.example`);
  await page.getByLabel("Password", { exact: true }).fill("Disposable-Studio-review-123!");
  await submitSignup(page);
  await page.getByLabel("Organization name").fill(`Clay studio ${suffix}`);
  await page.getByRole("button", { name: "Create organization", exact: true }).click();
  await page.getByLabel("New brand name").fill("Clay notebook");
  const created = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/brands",
  );
  await page.getByRole("button", { name: "Create brand", exact: true }).click();
  const brand: { id: string } = await (await created).json();
  const requireDb = createRequire(resolve("packages/db/package.json"));
  const { Pool } = requireDb("pg") as {
    Pool: new (
      options: object,
    ) => { query: (s: string, args: unknown[]) => Promise<unknown>; end: () => Promise<void> };
  };
  const pool = new Pool({ connectionString: database, max: 1, connectionTimeoutMillis: 2000 });
  const native = randomUUID();
  try {
    // The provider connection is synthetic. Preparation and review use real saved files.
    await pool.query(
      `insert into channels (id,org_id,brand_id,platform,name,connection_target,connection_account,connection_application_id,connection_generation)
      select $1,org_id,id,'instagram_native','Studio Instagram','instagram:123','claystudio','123456',1 from brands where id=$2`,
      [native, brand.id],
    );
    if (withObservation) {
      // Local, completed receipts. The account has no token and cannot publish or refresh.
      const photo = {
        version: 1,
        platform: "instagram_native",
        text: "Studio firing",
        image: {
          mediaId: randomUUID(),
          sha256: "a".repeat(64),
          mimeType: "image/jpeg",
          width: 1080,
          height: 1350,
          byteSize: 500,
        },
      };
      for (const [mediaId, views, input] of [
        ["981", 38, photo],
        [
          "983",
          64,
          {
            ...photo,
            image: undefined,
            instagramPublication: {
              format: "carousel",
              revision: 1,
              assets: [photo.image, { ...photo.image, mediaId: randomUUID() }],
            },
          },
        ],
        [
          "985",
          96,
          {
            ...photo,
            image: undefined,
            instagramPublication: {
              format: "reel",
              revision: 1,
              assets: [{ ...photo.image, mimeType: "video/mp4", width: 720, height: 1280 }],
            },
          },
        ],
      ] as const) {
        await pool.query(
          `with item as (
           insert into content_items(org_id,brand_id,title,body,status)
           select org_id,brand_id,'Glaze test','A copper glaze on porcelain.','published' from channels where id=$1
           returning id,org_id,brand_id
         ), adaptation as (
           insert into adaptations(org_id,channel_id,content_item_id,status)
           select org_id,$1,id,'published' from item returning id,org_id,content_item_id
         ), receipt as (
           insert into publications(org_id,channel_id,adaptation_id,status,external_id)
           select org_id,$1,id,'published',$3 from adaptation returning id,org_id,adaptation_id
         ), stage as (
           insert into meta_publication_stages(org_id,brand_id,content_item_id,channel_id,adaptation_id,
             platform,target,attempt,credential_generation,input_hash,frozen_input,phase,container_id,
             final_publication_id,external_id,preparation_deadline)
           select r.org_id,i.brand_id,i.id,$1,r.adaptation_id,'instagram_native','instagram:123',1,1,
             repeat('d',64),$2,'published','982',r.id,$3,now()+interval '1 hour' from item i cross join receipt r
         )
         insert into publication_metrics(org_id,publication_id,status,views,likes,shares)
         select org_id,id,'available',$4,0,2 from receipt`,
          [native, input, mediaId, views],
        );
      }
      // A previously collected comment remains readable even with the connection offline.
      await pool.query(
        `with thread as (
          insert into inbox_conversations(org_id,brand_id,publication_id,title,instagram_media_id,
            instagram_target,instagram_generation,collection_revision,activity_revision,collected_at)
          select org_id,$2,id,'Glaze test',external_id,'instagram:123',1,1,1,now()
          from publications where channel_id=$1 and external_id='983'
          returning id,org_id,brand_id
        ), activity as (
          insert into inbox_activities(org_id,brand_id,conversation_id)
          select org_id,brand_id,id from thread
        )
        insert into inbox_messages(org_id,brand_id,conversation_id,instagram_comment_id,
          instagram_username,first_collection_revision,body,published_at)
        select org_id,brand_id,id,'987','ceramics',1,'What temperature did you fire this at?',now() from thread`,
        [native, brand.id],
      );
      if (pending) {
        await pool.query(
          `with target as (
            update inbox_conversations set resolved_revision=1, read_revision=1 where brand_id=$1
            returning id,brand_id,org_id
          ), older as (
            insert into inbox_messages(org_id,brand_id,conversation_id,instagram_comment_id,
              instagram_username,first_collection_revision,body,published_at)
            select org_id,brand_id,id,'986','porcelain',1,'Is this glaze food safe?',now()-interval '1 day' from target
            returning *
          )
          insert into inbox_instagram_actions(org_id,brand_id,conversation_id,message_id,actor_id,
            operation_key,generation,sender_label,comment_id,message_revision,message_fingerprint,
            target_body,action,body,status,finished_at)
          select org_id,brand_id,conversation_id,id,'synthetic',gen_random_uuid(),1,'claystudio',
            instagram_comment_id,revision,repeat('c',64),body,'reply','This piece is decorative only.','unknown',now()
          from older`,
          [brand.id],
        );
      }
    }
  } finally {
    await pool.end();
  }
  return { brandId: brand.id, native };
}

test("a studio prepares and reviews a native carousel, then a Reel, for one Instagram account", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await createStudio(page);
  await page.goto("/en/content/new");
  await page.getByLabel("Brand", { exact: true }).selectOption({ label: "Clay notebook" });
  await page.getByRole("checkbox", { name: /Studio Instagram/ }).check();
  await page.getByLabel("Title", { exact: true }).fill("A tea bowl");
  await page.getByLabel("Body", { exact: true }).fill("A potter centers the clay.");
  await page.getByRole("button", { name: "Create post", exact: true }).click();
  await page.getByRole("button", { name: "Edit carousel" }).click();
  await page.getByLabel("Instagram caption", { exact: true }).fill("The studio carousel");
  await page.getByRole("button", { name: "Save carousel", exact: true }).click();
  const targets = page.getByLabel("Instagram account", { exact: true });
  if (!(await targets.first().inputValue())) await targets.first().selectOption({ index: 1 });
  const button = page.getByRole("button", { name: "Prepare for approval", exact: true });
  await button.first().click();
  const carousel = page.getByRole("region", { name: /Carousel for .* · 2 slides/ });
  await expect(carousel).toBeVisible();
  await expect(carousel.getByText("The studio carousel")).toBeVisible();
  await expect(carousel.getByRole("img")).toHaveCount(2);
  for (const image of await carousel.getByRole("img").all()) {
    expect(
      await image.evaluate(async (el: HTMLImageElement) => {
        await el.decode();
        return [el.naturalWidth, el.naturalHeight];
      }),
    ).toEqual([1080, 1350]);
  }
  await page.getByLabel("Slide text", { exact: true }).fill("A finished bowl");
  await page.getByRole("button", { name: "Save carousel", exact: true }).click();
  await expect(carousel.getByRole("alert")).toBeVisible();
  const studio = page.getByRole("region", { name: "Reels and Stories" });
  await studio.getByRole("button", { name: "Reel", exact: true }).click();
  for (const n of [1, 2]) {
    await studio.getByRole("button", { name: `Shot ${n}`, exact: true }).click();
    if (n === 1)
      await studio
        .getByLabel("Upload a photo or clip")
        .setInputFiles("docs/examples/instagram-carousel/tea-bowl.jpg");
    else
      await studio
        .getByLabel("Photo or clip", { exact: true })
        .selectOption({ label: "tea-bowl.jpg" });
    await expect(studio.getByLabel("Photo or clip", { exact: true })).not.toHaveValue("");
  }
  await studio.getByRole("button", { name: "Save", exact: true }).click();
  const destination = studio.getByLabel("Instagram account", { exact: true });
  if (!(await destination.inputValue())) await destination.selectOption({ index: 1 });
  await studio.getByRole("button", { name: "Prepare for approval", exact: true }).click();
  const reel = page.getByRole("region", { name: /Reel for / });
  await expect(reel).toBeVisible({ timeout: 60_000 });
  await page.reload();
  await expect(reel).toBeVisible();
  await expect
    .poll(() =>
      reel.locator("video").evaluate((v: HTMLVideoElement) => [v.videoWidth, v.videoHeight]),
    )
    .toEqual([720, 1280]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // This account has no real credential. Stopping at review keeps this journey offline.
});

test("one Instagram week keeps two approvals when an editor replaces the requested slide", async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  const { brandId, native } = await createStudio(page);
  const manual = await page.request.post("/api/channels", {
    data: { brandId, name: "Story handoff", platform: "instagram" },
  });
  expect(manual.ok()).toBe(true);
  const manualId = (await manual.json()).id;
  const upload = await page.request.post(`/api/media?brandId=${brandId}`, {
    multipart: {
      file: (await import("node:fs")).createReadStream(
        "docs/examples/instagram-carousel/tea-bowl.jpg",
      ),
    },
  });
  expect(upload.ok()).toBe(true);
  const mediaId = (await upload.json()).id;
  async function post(title: string, channel: string) {
    const response = await page.request.post("/api/content", {
      data: { brandId, title, body: "The studio process.", channelIds: [channel] },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).id as string;
  }
  const reel = await post("Wheel demo", native);
  const story = await post("Kiln notes", manualId);
  const carousel = await post("Glaze colours", native);
  for (const [id, format] of [
    [reel, "reel"],
    [story, "stories"],
  ] as const) {
    const saved = await page.request.put(`/api/content/${id}/instagram-studio/${format}`, {
      data: {
        expectedRevision: 0,
        caption: "At the studio",
        shots: ["Shaping", "Glazing"].map((text) => ({
          id: randomUUID(),
          text,
          direction: "Private production note",
          durationSeconds: 2,
          mediaId,
        })),
      },
    });
    expect(saved.ok()).toBe(true);
  }
  await page.goto(`/en/content/${reel}`);
  const studio = page.getByRole("region", { name: "Reels and Stories" });
  await studio.getByRole("button", { name: "Reel", exact: true }).click();
  await studio.getByRole("button", { name: "Prepare for approval", exact: true }).click();
  await expect(page.getByRole("region", { name: /Reel for / })).toBeVisible({ timeout: 60_000 });
  async function prepareCarousel(revised: boolean) {
    await page.goto(`/en/content/${carousel}`);
    await page.getByRole("button", { name: "Edit carousel" }).click();
    await page.getByRole("button", { name: "Slide 2 of 2" }).click();
    await page.getByLabel("Slide text", { exact: true }).fill(revised ? "Cobalt blue" : "Midnight");
    await page.getByRole("button", { name: "Save carousel", exact: true }).click();
    const prepared = page.waitForResponse(
      (r) => r.request().method() === "POST" && r.url().endsWith("/instagram/carousel"),
    );
    await page.getByRole("button", { name: "Prepare for approval", exact: true }).first().click();
    expect((await prepared).ok()).toBe(true);
    await expect(page.getByRole("region", { name: /Carousel for .* · 2 slides/ })).toBeVisible();
  }
  await prepareCarousel(false);
  await page.goto("/en/content");
  for (const title of ["Wheel demo", "Kiln notes", "Glaze colours"]) {
    await page.getByRole("checkbox", { name: `Select ${title}`, exact: true }).check();
  }
  await page.getByRole("button", { name: "Review week", exact: true }).click();
  await page.getByLabel("Include Stories · Kiln notes").check();
  await page.getByRole("button", { name: "Create week link", exact: true }).click();
  const link = await page.getByTestId("client-review-link").innerText({ timeout: 60_000 });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const guest = await context.newPage();
    await guest.goto(link);
    const visit = (title: string) =>
      guest
        .getByRole("navigation", { name: /Review week/i })
        .getByRole("button", { name: new RegExp(title) })
        .click();
    for (const title of ["Wheel demo", "Kiln notes"]) {
      await visit(title);
      if (title === "Wheel demo") {
        await expect
          .poll(() => guest.locator("video").evaluate((v: HTMLVideoElement) => v.videoWidth))
          .toBe(720);
      } else {
        await expect(guest.getByRole("button", { name: "Frame 2" })).toBeVisible();
        await expect(guest.getByText("Story caption", { exact: true })).toBeVisible();
        await expect(guest.getByText("Manual post text", { exact: true })).toBeVisible();
        await expect(guest.getByText("Private production note")).toHaveCount(0);
      }
      await guest.getByRole("button", { name: /^Approve/ }).click();
      await expect(guest.getByText("Approval recorded", { exact: true })).toBeVisible();
    }
    await visit("Glaze colours");
    await guest.getByRole("button", { name: "Slide 2", exact: true }).click();
    await guest.getByLabel("Comment (optional when approving)").fill("Please name the blue glaze.");
    await guest.getByRole("button", { name: "Request changes", exact: true }).click();
    await expect(guest.getByText(/Slide 2.*Please name the blue glaze/s).last()).toBeVisible();
    expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await prepareCarousel(true);
    await page.getByRole("button", { name: "Update in week" }).click();
    await expect(page.getByRole("button", { name: "Update in week" })).toHaveCount(0);
    await guest.reload();
    await visit("Glaze colours");
    await expect(guest.getByRole("button", { name: "Request changes" })).toBeVisible();
    for (const title of ["Wheel demo", "Kiln notes"]) {
      await visit(title);
      await expect(guest.getByText("Approval recorded", { exact: true })).toBeVisible();
    }
  } finally {
    await context.close();
  }
});

test("an editor compares Instagram results on a phone and reuses a saved source", async ({
  page,
}, testInfo) => {
  const { brandId } = await createStudio(page, true);
  await page.goto(`/en/brands/${brandId}/analytics`);
  const formats = page.getByRole("region", { name: "Instagram by format" });
  await expect(formats.getByText("38", { exact: true })).toHaveCount(2);
  await expect(formats.getByText("96", { exact: true })).toHaveCount(2);
  await expect(formats.getByText("1 of 1 post", { exact: true })).toHaveCount(3);
  await formats.evaluate((element) =>
    element.scrollIntoView({ block: "center", behavior: "instant" }),
  );
  const screenshot = testInfo.outputPath("instagram-results.png");
  await formats.screenshot({ path: screenshot });
  await testInfo.attach("Instagram results on mobile", {
    path: screenshot,
    contentType: "image/png",
  });
  await formats.getByText("Likes", { exact: true }).click();
  await expect(formats.getByText("0", { exact: true })).toHaveCount(6);
  await formats.getByText("Comments", { exact: true }).click();
  await expect(formats.getByText("—", { exact: true })).toHaveCount(6);
  await formats.getByRole("button", { name: "Copy report" }).click();
  await expect(
    formats.getByText("Report copied").or(formats.getByLabel("Copy this report manually")),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Connect Instagram Insights in Channels" }),
  ).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.getByRole("link", { name: "New brief from source" }).first().click();
  await expect(page.getByTestId("reuse-source-preview")).toHaveText("A copper glaze on porcelain.");
});

test("mobile Inbox turns an Instagram question into a reviewed topic without posting", async ({
  page,
}, testInfo) => {
  const { brandId } = await createStudio(page, true);
  await page.goto(`/en/brands/${brandId}/analytics`);
  await page.getByRole("link", { name: "Open comments" }).click();
  await expect(page.getByText("@ceramics")).toBeVisible();
  const open = page.getByRole("button", { name: "Save as topic" });
  await open.click();
  const title = page.getByRole("textbox", { name: "Topic title" });
  await expect(title).toHaveValue("What temperature did you fire this at?");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.press("Enter");
  const idea = "How firing temperature changes a copper glaze";
  await title.fill(idea);
  await title.blur();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const screenshot = testInfo.outputPath("inbox-topic.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("Review an Instagram topic on mobile", {
    path: screenshot,
    contentType: "image/png",
  });
  await page.getByRole("button", { name: "Save topic" }).click();
  await expect(page.getByText("Saved to the topic bank")).toBeVisible();
  await page.reload();
  await expect(open).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Mark comments as read" })).toBeEnabled();
  await page.getByRole("link", { name: "Open topic" }).click();
  await expect(page).toHaveURL(new RegExp(`/en/brands/${brandId}/topics[?]focusId=[a-f0-9-]+$`));
  const row = page.locator('[id^="topic-"]').filter({ has: page.getByText(idea, { exact: true }) });
  await expect(row).toBeInViewport();
  await expect(row.getByText("Idea", { exact: true })).toBeVisible();
  await expect(row.getByRole("button", { name: "Approve" })).toBeEnabled();
  await expect(page.getByText(/@ceramics|What temperature did you fire/)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("a mobile editor resolves saved Instagram comments in the unified Inbox", async ({
  page,
}, testInfo) => {
  const { brandId } = await createStudio(page, true);
  await page.goto(`/en/brands/${brandId}/analytics`);
  await page.getByRole("link", { name: "Open comments" }).click();
  await expect(page.getByText("@ceramics")).toBeVisible();
  await expect(page.getByText("What temperature did you fire this at?")).toBeVisible();
  await expect(page.getByRole("button", { name: "Reply to this message" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Your reply" })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const screenshot = testInfo.outputPath("instagram-inbox.png");
  await page.screenshot({ path: screenshot, fullPage: true });
  await testInfo.attach("Instagram comments on mobile", {
    path: screenshot,
    contentType: "image/png",
  });
  const markRead = page.getByRole("button", { name: "Mark comments as read" });
  await markRead.click();
  await expect(markRead).toBeDisabled();
  await page.getByRole("button", { name: "Resolve collected discussion" }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeEnabled();
  await page.reload();
  await page.getByRole("link", { name: "Back to inbox" }).click();
  await page.getByRole("tab", { name: "Resolved" }).click();
  await page.getByRole("link", { name: /Glaze test.*Instagram/ }).click();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByRole("button", { name: "Resolve collected discussion" })).toBeEnabled();
});

test("mobile Instagram Inbox reviews one public reply, hides a comment and restores it", async ({
  page,
}, testInfo) => {
  const { brandId } = await createStudio(page, true);
  await page.goto(`/en/brands/${brandId}/analytics`);
  await page.getByRole("link", { name: "Open comments" }).click();
  await expect(page.getByText("@ceramics")).toBeVisible();
  const endpoint = new URL(page.url()).pathname.replace(/^\/en\//, "/api/");
  const saved = await page.request.get(endpoint);
  expect(saved.ok()).toBe(true);
  const detail = await saved.json();
  const comment = detail.messages.rows[0];
  // Only the UI journey simulates action responses. The channel has no credentials.
  // The API suite exercises the same flow with PostgreSQL and a fake Graph transport.
  Object.assign(detail, {
    canCollect: true,
    accountConnected: true,
    applicationConfigured: true,
    instagram: {
      senderLabel: "claystudio",
      generation: 1,
      enabled: true,
      editor: true,
      canAct: true,
    },
  });
  comment.hidden = false;
  const dispatched: string[] = [];
  await page.route(`**${endpoint}`, (route) => route.fulfill({ json: detail }));
  await page.route(`**${endpoint}/instagram-actions`, (route) => {
    const input = route.request().postDataJSON();
    if (
      input.messageId !== comment.id ||
      input.expectedGeneration !== 1 ||
      input.expectedMessageRevision !== comment.revision ||
      input.expectedMessageFingerprint !== comment.reviewFingerprint
    )
      return route.fulfill({ status: 409, json: {} });
    dispatched.push(input.action);
    comment.revision++;
    comment.reviewFingerprint = String(comment.revision).repeat(64);
    comment.hidden = input.action === "hide";
    comment.instagramAction = {
      id: randomUUID(),
      messageId: comment.id,
      action: input.action,
      body: input.body ?? null,
      status: "sent",
      senderLabel: "claystudio",
      createdAt: new Date().toISOString(),
      canResolve: false,
      externalId: input.action === "reply" ? "17890000000000002" : null,
    };
    return route.fulfill({ json: comment.instagramAction });
  });
  await page.reload();
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Reply").click();
  const answer = "We fired the porcelain at 1,200 °C and let it cool overnight.";
  const body = page.getByRole("textbox", { name: /Your reply/ });
  await body.fill(answer);
  const dialog = page.getByRole("dialog");
  await button("Review sender and reply").click();
  await expect(dialog).toContainText("@claystudio");
  await expect(dialog).toContainText(comment.body);
  await expect(dialog).toContainText(answer);
  await page.keyboard.press("Escape");
  await expect(body).toHaveValue(answer);
  expect(dispatched).toEqual([]);
  await button("Review sender and reply").click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  const screenshot = testInfo.outputPath("instagram-reply.png");
  await page.screenshot({ path: screenshot });
  await testInfo.attach("Review an Instagram reply on mobile", {
    path: screenshot,
    contentType: "image/png",
  });
  await button("Send reply").click();
  await expect(page.getByText("Instagram confirmed", { exact: true })).toBeVisible();
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
  for (const choice of ["Hide", "Show"]) {
    await button(choice).click();
    await expect(dialog).toContainText(comment.body);
    await expect(dialog).toContainText("@claystudio");
    await dialog.getByRole("button", { name: choice, exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(button(choice === "Hide" ? "Show" : "Hide")).toBeEnabled();
    if (choice === "Hide") await expect(button("Reply")).toHaveCount(0);
  }
  await page.reload();
  await expect(button("Reply")).toBeEnabled();
  expect(dispatched).toEqual(["reply", "hide", "show"]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("mobile Inbox finds a pending reply on a resolved Instagram post and keeps the filters", async ({
  page,
}, testInfo) => {
  const { brandId } = await createStudio(page, true, true);
  await page.goto(`/en/brands/${brandId}/inbox`);
  const platform = page.getByRole("combobox", { name: "Platform" });
  await platform.selectOption("instagram_native");
  const pending = page.getByRole("tab", { name: "Pending" });
  await pending.click();
  const post = page.getByRole("link", { name: /Glaze test.*Outcome pending/ });
  await expect(post).toBeVisible();
  await page.reload();
  await expect(pending).toHaveAttribute("aria-selected", "true");
  await expect(platform).toHaveValue("instagram_native");
  await expect(post).toBeVisible();
  await expect(page.getByText(/Connect a Telegram user account/)).toHaveCount(0);
  const tabs = await page
    .getByRole("tab")
    .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect()));
  expect(tabs).toHaveLength(5);
  expect(new Set(tabs.map((tab) => tab.top)).size).toBe(1);
  expect(tabs.every((tab) => tab.width >= 44 && tab.height >= 44)).toBe(true);
  const screenshot = testInfo.outputPath("inbox-triage.png");
  await page.screenshot({ path: screenshot, fullPage: true });
  await testInfo.attach("Pending Instagram actions on mobile", {
    path: screenshot,
    contentType: "image/png",
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await post.click();
  await expect(page.getByText("Is this glaze food safe?")).toBeVisible();
  await expect(page.getByText("What temperature did you fire this at?")).toHaveCount(0);
  await page.getByRole("button", { name: "Review outcome" }).click();
  await page.keyboard.press("Escape");
  await page.getByRole("link", { name: "Show all comments" }).click();
  await expect(page.getByText("What temperature did you fire this at?")).toBeVisible();
  await page.getByRole("link", { name: "Back to inbox" }).click();
  await expect(pending).toHaveAttribute("aria-selected", "true");
  await expect(platform).toHaveValue("instagram_native");
  await post.click();
  await page.getByRole("button", { name: "Review outcome" }).click();
  await page.getByRole("checkbox", { name: "I checked this comment in Instagram." }).check();
  await page.getByRole("button", { name: "Not applied", exact: true }).click();
  await expect(page.getByText("No pending outcomes remain in this discussion.")).toBeVisible();
  await page.getByRole("link", { name: "Back to inbox" }).click();
  await expect(page.getByRole("button", { name: "Clear filters" })).toBeVisible();
  await expect(post).toHaveCount(0);
  await page.getByRole("tab", { name: "Resolved" }).click();
  await expect(page.getByRole("link", { name: /Glaze test.*Instagram/ })).toBeVisible();
});
