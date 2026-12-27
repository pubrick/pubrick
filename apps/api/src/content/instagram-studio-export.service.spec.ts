import { randomUUID } from "node:crypto";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Test } from "@nestjs/testing";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { InstagramStudioRepository } from "./instagram-studio.repository";
import { InstagramStudioExportService } from "./instagram-studio-export.service";
import { exportInstagramStudio, InstagramStudioTextOverflowError } from "./instagram-studio-render";

vi.mock("./instagram-studio-render", () => ({
  exportInstagramStudio: vi.fn(),
  InstagramStudioRenderBusyError: class extends Error {},
  InstagramStudioTextOverflowError: class extends Error {
    constructor(readonly shotNumber: number) {
      super();
    }
  },
}));
const mediaId = randomUUID();
const project = {
  brandId: randomUUID(),
  caption: "",
  shots: [{ kind: "image", mediaId, bytes: 12, text: "Clay", direction: "", durationSeconds: 1 }],
};
let service: InstagramStudioExportService;
let sourceDirectory: string;
const initial = process.env.MEDIA_STORAGE_DIR;
const download = vi.fn(() => {
  throw new Error("Download must never start");
});
const actor = vi.fn(async () => {});
beforeEach(async () => {
  vi.resetAllMocks();
  sourceDirectory = await mkdtemp(path.join(tmpdir(), "pubrick-studio-export-test-"));
  process.env.MEDIA_STORAGE_DIR = sourceDirectory;
  await writeFile(
    path.join(sourceDirectory, `${mediaId}.jpg`),
    Buffer.from([255, 216, 255, 1, 1, 1, 1, 1, 1, 1, 1, 1]),
  );
  const module = await Test.createTestingModule({
    providers: [
      InstagramStudioExportService,
      {
        provide: InstagramStudioRepository,
        useValue: { exportSnapshot: vi.fn(async () => project), requireCurrentActor: actor },
      },
    ],
  }).compile();
  service = module.get(InstagramStudioExportService);
});
afterEach(async () => {
  await rm(sourceDirectory, { recursive: true, force: true });
  if (initial === undefined) delete process.env.MEDIA_STORAGE_DIR;
  else process.env.MEDIA_STORAGE_DIR = initial;
});
it("cancels the renderer on disconnect, cleans staged files and releases the active slot", async () => {
  let markStarted!: (directory: string) => void;
  const started = new Promise<string>((resolve) => {
    markStarted = resolve;
  });
  vi.mocked(exportInstagramStudio).mockImplementationOnce(async ({ signal }, directory) => {
    markStarted(directory);
    await new Promise<void>((_, reject) =>
      signal?.addEventListener("abort", () => reject(new Error("private file path")), {
        once: true,
      }),
    );
  });
  const abort = new AbortController();
  const first = service.stream("org", "post", "reel", 1, abort.signal, download);
  const output = await started;
  expect((await stat(output)).isDirectory()).toBe(true);
  await expect(
    service.stream("org", "post", "stories", 1, abort.signal, download),
  ).rejects.toMatchObject({ status: 429 });
  abort.abort();
  await expect(first).rejects.toMatchObject({ status: 422 });
  await expect(stat(path.dirname(output))).rejects.toMatchObject({ code: "ENOENT" });
  vi.mocked(exportInstagramStudio).mockRejectedValueOnce(new Error("private path"));
  await expect(
    service.stream("org", "post", "stories", 1, new AbortController().signal, download),
  ).rejects.toMatchObject({ response: { code: "instagram_studio_export_failed" } });
  expect(download).not.toHaveBeenCalled();
});
it("rechecks authority after rendering, before releasing the archive, and cleans every file", async () => {
  let output = "";
  vi.mocked(exportInstagramStudio).mockImplementationOnce(async (_, directory) => {
    output = directory;
    await writeFile(path.join(directory, "01.jpg"), "fixture");
    await writeFile(path.join(directory, "caption.txt"), "");
  });
  actor.mockRejectedValueOnce(new Error("revoked"));
  await expect(
    service.stream("org", "post", "stories", 1, new AbortController().signal, download),
  ).rejects.toMatchObject({ status: 422 });
  expect(actor).toHaveBeenCalledWith("org");
  expect(download).not.toHaveBeenCalled();
  await expect(stat(path.dirname(output))).rejects.toMatchObject({ code: "ENOENT" });
});

it("returns the one-based shot number when on-screen text does not fit", async () => {
  vi.mocked(exportInstagramStudio).mockRejectedValueOnce(new InstagramStudioTextOverflowError(3));
  await expect(
    service.stream("org", "post", "stories", 1, new AbortController().signal, download),
  ).rejects.toMatchObject({
    status: 422,
    response: { code: "instagram_studio_text_overflow", shotNumber: 3 },
  });
  expect(download).not.toHaveBeenCalled();
});

it("passes only finished Story frames to review, excluding private directions and export sidecars", async () => {
  vi.mocked(exportInstagramStudio).mockImplementationOnce(async ({ format }, directory) => {
    if (format !== "stories") throw new Error("Wrong format");
    await writeFile(path.join(directory, "01.jpg"), "Finished portrait");
    await writeFile(path.join(directory, "caption.txt"), "");
  });
  const frames: string[] = [];
  const snapshot = await service.renderStories(
    "org",
    "post",
    1,
    new AbortController().signal,
    async (kind, bytes) => {
      frames.push(`${kind}:${bytes.toString()}`);
    },
  );
  expect(frames).toEqual(["image:Finished portrait"]);
  expect(snapshot).toEqual({ brandId: project.brandId, caption: "" });
});
