import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { submitSignup } from "./signup";

// Read the archive with the same workspace dependency used for other web packages.
const requireWeb = createRequire(resolve("apps/web/package.json"));
const { unzipSync }: { unzipSync: (bytes: Uint8Array) => Record<string, Uint8Array> } =
  requireWeb("fflate");

async function createSource(page: Page, format: "carousel" | "pdf" | "series") {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/signup");
  await page.getByLabel("Name", { exact: true }).fill("Studio editor");
  await page.getByLabel("Email", { exact: true }).fill(`studio-${format}@browser.example`);
  await page.getByLabel("Password", { exact: true }).fill("Disposable-carousel-password-123!");
  await submitSignup(page);
  await page.getByLabel("Organization name").fill(`Ceramics studio ${format}`);
  await page.getByRole("button", { name: "Create organization", exact: true }).click();
  await page.getByLabel("New brand name").fill("Studio notes");
  await page.getByRole("button", { name: "Create brand", exact: true }).click();
  await page.getByRole("link", { name: "Add a channel", exact: true }).click();
  await page.getByLabel("Platform", { exact: true }).selectOption("instagram");
  await page.getByLabel("Channel name", { exact: true }).fill("Museum notebook");
  await page.getByRole("button", { name: "Add channel", exact: true }).click();
  await expect(page.getByText("Museum notebook", { exact: false }).first()).toBeVisible();
  await page.goto("/en/content/new");
  await page.getByLabel("Brand", { exact: true }).selectOption({ label: "Studio notes" });
  await page.getByRole("checkbox", { name: /Museum notebook/ }).check();
  await page.getByLabel("Title", { exact: true }).fill("A closer look at a tea bowl");
  const body =
    "The bowl is made of earthenware with a black Raku glaze.\nIt dates to the early 17th century.";
  await page.getByLabel("Body", { exact: true }).fill(body);
  await page.getByRole("button", { name: "Create post", exact: true }).click();
  return { body };
}

test("one saved post becomes four editable formats without changing the source", async ({
  page,
}) => {
  const { body } = await createSource(page, "series");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Plan series").press("Enter");
  const panel = page.getByRole("region", { name: "One post, four formats" });
  await expect(panel.getByRole("checkbox", { name: "Instagram carousel" })).toBeFocused();
  const pdf = panel.getByRole("checkbox", { name: "LinkedIn PDF" });
  await pdf.press("Space");
  await expect(panel.getByLabel("Document title")).toHaveCount(0);
  await pdf.press("Space");
  const text = "A Raku tea bowl";
  const caption = "Studio notes on the black glaze.";
  await panel.getByLabel("Slide text").fill(text);
  await panel
    .getByLabel("Upload a photo")
    .setInputFiles("docs/examples/instagram-carousel/tea-bowl.jpg");
  await expect(panel.getByLabel("Slide photo")).not.toHaveValue("");
  const photo = await panel.getByLabel("Slide photo").inputValue();
  await panel.getByLabel("Shared caption").fill(caption);
  await expect(panel.getByLabel("Document title")).toHaveValue("A closer look at a tea bowl");
  expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await button("Create formats").press("Enter");
  await expect(panel.getByRole("status")).toContainText("Nothing has been published");
  await expect(panel.getByRole("heading")).toBeFocused();
  await page.reload();
  await button("Plan series").click();
  await expect(panel.getByText(/All formats are saved/)).toBeVisible();
  await button("Close").click();
  await button("Edit carousel").click();
  await expect(page.getByLabel("Slide text")).toHaveValue(text);
  await expect(page.getByLabel("Slide photo")).toHaveValue(photo);
  await page.getByLabel("Slide text").fill("Carousel only");
  await button("Save carousel").click();
  await expect(page.getByText("Saved", { exact: true }).last()).toBeVisible();
  await page.reload();
  await button("Edit LinkedIn PDF").click();
  await expect(page.getByLabel("Slide text")).toHaveValue(text);
  await expect(page.getByLabel("LinkedIn post text")).toHaveValue(caption);
  const studio = page.getByRole("region", { name: "Reels and Stories" });
  for (const name of ["Reel", "Stories"]) {
    await studio.getByRole("button", { name, exact: true }).click();
    await expect(studio.getByLabel("On-screen text")).toHaveValue(text);
    await expect(studio.getByLabel("Photo or clip", { exact: true })).toHaveValue(photo);
    await expect(studio.getByLabel("Instagram caption")).toHaveValue(caption);
  }
  await expect(page.getByLabel("Body", { exact: true })).toHaveValue(body);
});

async function saveCarousel(page: Page, format: "carousel" | "pdf") {
  const { body } = await createSource(page, format);
  const edit = page.getByRole("button", { name: "Edit carousel" });
  await edit.click();
  const text = page.getByLabel("Slide text", { exact: true });
  await expect(text).toHaveValue("A closer look at a tea bowl");
  await page
    .getByLabel("Upload a photo")
    .setInputFiles("docs/examples/instagram-carousel/tea-bowl.jpg");
  await expect(page.getByLabel("Slide photo")).not.toHaveValue("");
  const choose = (n: number) =>
    page.getByRole("button", { name: `Slide ${n} of 3`, exact: true }).click();
  await choose(2);
  await text.fill("Earthenware with a black Raku glaze.");
  await page.getByRole("button", { name: "Move later" }).click();
  const caption = "A detail from an early 17th-century tea bowl.";
  await page.getByLabel("Instagram caption").fill(caption);
  await page.getByRole("button", { name: "Save carousel" }).click();
  await expect(page.getByRole("button", { name: "Save carousel" })).toBeDisabled();
  await expect(page.getByText("Saved", { exact: true }).last()).toBeVisible();
  const expected = [
    "A closer look at a tea bowl",
    "It dates to the early 17th century.",
    "Earthenware with a black Raku glaze.",
  ];
  return { edit, text, choose, caption, body, expected };
}

test("a ceramics studio can edit, reopen and export an illustrated Instagram carousel", async ({
  page,
}) => {
  const { edit, text, choose, caption, body, expected } = await saveCarousel(page, "carousel");
  await page.reload();
  await edit.click();
  await expect(page.getByLabel("Instagram caption")).toHaveValue(caption);
  const previews: Buffer[] = [];
  for (const [index, title] of expected.entries()) {
    await choose(index + 1);
    await expect(text).toHaveValue(title);
    const image = page.getByRole("img", { name: `Slide ${index + 1} of 3. ${title}`, exact: true });
    await expect(image).toBeVisible();
    const bytes = await image.evaluate(async (img: HTMLImageElement) => {
      await img.decode();
      if (img.naturalWidth !== 1080 || img.naturalHeight !== 1350)
        throw new Error("Unexpected preview size");
      return Array.from(new Uint8Array(await (await fetch(img.src)).arrayBuffer()));
    });
    previews.push(Buffer.from(bytes));
  }
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download ZIP" }).click();
  const file = await (await downloading).path();
  if (!file) throw new Error("Download missing");
  const archive = unzipSync(await readFile(file));
  expect(Object.keys(archive)).toEqual(["01.jpg", "02.jpg", "03.jpg", "caption.txt"]);
  expect(new TextDecoder().decode(archive["caption.txt"])).toBe(caption);
  for (const [index, image] of previews.entries()) {
    const bytes = archive[`0${index + 1}.jpg`];
    if (!bytes) throw new Error(`Missing slide ${index + 1}`);
    expect(Buffer.from(bytes).equals(image)).toBe(true);
  }
  await expect(page.getByLabel("Body", { exact: true })).toHaveValue(body);
});

test("a studio adapts an approved Instagram carousel into an independently approved LinkedIn PDF", async ({
  page,
  browser,
}) => {
  const { caption, body, expected, edit } = await saveCarousel(page, "pdf");
  const content = `/api/content/${new URL(page.url()).pathname.split("/").at(-1)}`;
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const read = async (suffix: string) => {
    const response = await page.request.get(content + suffix);
    expect(response.ok(), `GET ${suffix} returned ${response.status()}`).toBe(true);
    return response.json();
  };
  // A manual Instagram destination stops at the handoff. No external account is connected.
  await button("Approve and prepare").click();
  await expect(button("Ready for manual publishing")).toBeDisabled();
  const approved = { status: "approved", body, adaptations: [{ status: "manual_ready" }] };
  expect(await read("")).toMatchObject(approved);
  const instagram = await read("/instagram-carousel");
  expect(instagram).toMatchObject({
    caption,
    slides: expected.map((text, index) => ({
      text,
      mediaId: index === 0 ? expect.any(String) : null,
    })),
  });

  await page.reload();
  const title = page.getByLabel("Document title", { exact: true });
  const post = page.getByLabel("LinkedIn post text", { exact: true });
  const documentTitle = "How curators read a tea bowl";
  const linkedinText = "Three details for museum educators to explore with visitors.";
  await button("Edit LinkedIn PDF").click();
  await expect(post).toHaveValue(caption);
  await title.fill(documentTitle);
  await post.fill(linkedinText);
  await button("Save PDF version").click();
  await expect(button("Approve PDF")).toBeEnabled();
  const variant = {
    documentTitle,
    caption: linkedinText,
    pageUrn: null,
    slides: instagram.slides.map(({ text, mediaId }: { text: string; mediaId: string | null }) => ({
      text,
      mediaId,
    })),
  };
  expect(await read("/linkedin-document")).toMatchObject({ ...variant, reviewed: false });
  await expect(button("Download PDF").and(page.locator(":enabled"))).toHaveCount(0);
  await button("Create PDF review link").click();
  const link = await page.getByTestId("client-review-link").innerText();
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const guest = await context.newPage();
    await guest.goto(link);
    const target = guest
      .getByRole("navigation", { name: /Review week/i })
      .getByRole("button", { name: /LinkedIn PDF/ });
    await target.click();
    await expect(guest.getByText(linkedinText, { exact: true })).toBeVisible();
    await guest.getByRole("button", { name: "Page 2", exact: true }).click();
    const approve = guest.getByRole("button", { name: "Approve PDF", exact: true });
    await expect(approve).toBeEnabled();
    await approve.focus();
    await guest.keyboard.press("Enter");
    await expect(guest.getByText("Approval recorded", { exact: true })).toBeVisible();
    expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await context.close();
  }
  expect(await read("/linkedin-document")).toMatchObject({ reviewed: false });
  const review = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === `${content}/linkedin-document/review`,
  );
  await button("Approve PDF").click();
  expect((await review).ok()).toBe(true);
  await expect(button("Download PDF")).toBeDisabled();
  await button("Refresh client response").click();
  await expect(button("Download PDF")).toBeEnabled();
  expect(await read("/linkedin-document")).toMatchObject({ ...variant, reviewed: true });

  await page.reload();
  await button("Edit LinkedIn PDF").click();
  await expect(title).toHaveValue(documentTitle);
  await expect(post).toHaveValue(linkedinText);
  await expect(page.getByText("Client approved this PDF version", { exact: true })).toBeVisible();
  const downloading = page.waitForEvent("download");
  await button("Download PDF").click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
  const pdf = (await readFile(await download.path())).toString("latin1");
  expect(pdf.startsWith("%PDF-")).toBe(true);
  // jsPDF leaves its page tree uncompressed, even when it compresses image streams.
  expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(expected.length);
  expect(pdf).toContain(`/Count ${expected.length}`);
  expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);

  expect(await read("")).toMatchObject(approved);
  expect(await read("/instagram-carousel")).toEqual(instagram);
  await page.reload();
  await edit.click();
  await expect(page.getByLabel("Instagram caption", { exact: true })).toHaveValue(caption);
});
