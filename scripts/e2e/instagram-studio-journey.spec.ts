import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "@playwright/test";
import { submitSignup } from "./signup";

const requireWeb = createRequire(resolve("apps/web/package.json"));
const { unzipSync }: { unzipSync: (bytes: Uint8Array) => Record<string, Uint8Array> } =
  requireWeb("fflate");

test("a creator exports a three-clip Reel and a separate mixed-media Story sequence", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const dir = await mkdtemp(join(tmpdir(), "pubrick-studio-journey-"));
  const run = randomUUID().slice(0, 8);
  try {
    const clips = ["red", "green", "blue"].map((color) => {
      const path = join(dir, `${color}.mp4`);
      execFileSync("ffmpeg", [
        "-v",
        "error",
        "-f",
        "lavfi",
        "-i",
        `color=c=${color}:s=240x320:r=24:d=3`,
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        path,
      ]);
      return path;
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/en/signup");
    await page.getByLabel("Name", { exact: true }).fill("Clay studio");
    await page.getByLabel("Email", { exact: true }).fill(`video-studio-${run}@browser.example`);
    await page.getByLabel("Password", { exact: true }).fill("Disposable-video-studio-123!");
    await submitSignup(page);
    await page.getByLabel("Organization name").fill(`Studio films ${run}`);
    await page.getByRole("button", { name: "Create organization", exact: true }).click();
    await page.getByLabel("New brand name").fill("The clay studio");
    await page.getByRole("button", { name: "Create brand", exact: true }).click();
    await page.getByRole("link", { name: "Add a channel", exact: true }).click();
    await page.getByLabel("Platform", { exact: true }).selectOption("instagram");
    await page.getByLabel("Channel name", { exact: true }).fill("Studio journal");
    await page.getByRole("button", { name: "Add channel", exact: true }).click();
    await expect(page.getByText("Studio journal", { exact: false }).first()).toBeVisible();
    await page.goto("/en/content/new");
    await page.getByLabel("Brand", { exact: true }).selectOption({ label: "The clay studio" });
    await page.getByRole("checkbox", { name: /Studio journal/ }).check();
    await page.getByLabel("Title", { exact: true }).fill("Three studio moments");
    await page.getByLabel("Body", { exact: true }).fill("Center the clay.\nPull up the walls.");
    await page.getByRole("button", { name: "Create post", exact: true }).click();
    const studio = page.getByRole("region", { name: "Reels and Stories" });
    const button = (name: string) => studio.getByRole("button", { name, exact: true });
    const text = studio.getByLabel("On-screen text");
    const media = studio.getByLabel("Photo or clip", { exact: true });
    const upload = studio.getByLabel("Upload a photo or clip");
    async function save() {
      const saving = page.waitForResponse(
        (r) => r.request().method() === "PUT" && r.url().includes("/instagram-studio/"),
      );
      await button("Save").click();
      expect((await saving).ok()).toBe(true);
    }
    async function download() {
      const downloading = page.waitForEvent("download");
      await button("Download ZIP").click();
      const path = await (await downloading).path();
      if (!path) throw new Error("Missing ZIP");
      return unzipSync(await readFile(path));
    }
    await button("Reel").click();
    for (const [index, path] of clips.entries()) {
      await button(`Shot ${index + 1}`).click();
      await upload.setInputFiles(path);
      await expect(media).not.toHaveValue("");
      await studio.getByLabel("Duration (seconds)").selectOption("1");
    }
    await text.fill("Pull the walls evenly.");
    await studio.getByLabel("Shot direction").fill("Stay close to the rim.");
    await save();
    await page.reload();
    await button("Reel").click();
    await button("Shot 3").click();
    await expect(text).toHaveValue("Pull the walls evenly.");
    const reel = await download();
    const video = reel["reel.mp4"];
    if (!video) throw new Error("Missing Reel");
    await writeFile(join(dir, "export.mp4"), video);
    const dimensions = execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height",
        "-of",
        "csv=p=0",
        join(dir, "export.mp4"),
      ],
      { encoding: "utf8" },
    ).trim();
    expect(dimensions).toBe("720,1280");
    expect(new TextDecoder().decode(reel["captions.srt"])).toContain("Pull the walls evenly.");
    expect(Object.keys(reel)).toContain("cover.jpg");
    await button("Stories").click();
    await button("Shot 1").click();
    await upload.setInputFiles("docs/examples/instagram-carousel/tea-bowl.jpg");
    await expect(media).not.toHaveValue("");
    await button("Shot 2").click();
    await media.selectOption({ label: "green.mp4" });
    await button("Shot 3").click();
    await media.selectOption({ label: "tea-bowl.jpg" });
    await save();
    const stories = await download();
    expect(Object.keys(stories)).toEqual(
      expect.arrayContaining(["01.jpg", "02.mp4", "03.jpg", "caption.txt"]),
    );
    await button("Reel").click();
    await button("Shot 3").click();
    await expect(text).toHaveValue("Pull the walls evenly.");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
