import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { submitSignup } from "./signup";

// Read the archive with the same workspace dependency used for other web packages.
const requireWeb = createRequire(resolve("apps/web/package.json"));
const { unzipSync }: { unzipSync: (bytes: Uint8Array) => Record<string, Uint8Array> } =
  requireWeb("fflate");

test("a ceramics studio can edit, reopen and export an illustrated Instagram carousel", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/en/signup");
  await page.getByLabel("Name", { exact: true }).fill("Studio editor");
  await page.getByLabel("Email", { exact: true }).fill("studio-carousel@browser.example");
  await page.getByLabel("Password", { exact: true }).fill("Disposable-carousel-password-123!");
  await submitSignup(page);
  await page.getByLabel("Organization name").fill("Ceramics studio");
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
  await page.reload();
  await edit.click();
  await expect(page.getByLabel("Instagram caption")).toHaveValue(caption);
  const expected = [
    "A closer look at a tea bowl",
    "It dates to the early 17th century.",
    "Earthenware with a black Raku glaze.",
  ];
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
