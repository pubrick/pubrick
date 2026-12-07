import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { submitSignup } from "./signup";

test("a studio prepares and reviews a native carousel, then a Reel, for one Instagram account", async ({
  page,
}) => {
  test.setTimeout(150_000);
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
  } finally {
    await pool.end();
  }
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
