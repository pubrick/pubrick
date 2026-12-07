import { instagramStudioSaveSchema } from "@pubrick/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, apiBlob } from "@/lib/api";
import { fireEvent, render, screen, waitFor } from "@/test/render";
import { InstagramStudio } from "./instagram-studio";

const props = { brandId: "brand", contentId: "post", title: "Studio day", body: "Two glazes." };
const path = "/api/content/post/instagram-studio/";
const photo = { id: "53000000-0000-4000-8000-000000000003", kind: "image", name: "Glaze.jpg" };
const video = { id: "53000000-0000-4000-8000-000000000004", kind: "video", name: "Throwing.mp4" };
const a = {
  id: "53000000-0000-4000-8000-000000000001",
  text: "First shot",
  direction: "",
  mediaId: video.id,
  durationSeconds: 5,
};
const b = {
  ...a,
  id: "53000000-0000-4000-8000-000000000002",
  text: "Second shot",
  mediaId: photo.id,
};
const project = { revision: 3, caption: "Two glazes.", shots: [a, b] };
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  api: vi.fn(),
  apiBlob: vi.fn(),
}));
vi.mock("@/lib/instagram-studio-seed", () => ({
  seedInstagramStudio: () => ({ caption: "From the source", shots: [{ ...a, mediaId: null }] }),
}));

beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(apiBlob).mockReset();
});
function serve(record: typeof project | null = project) {
  vi.mocked(api).mockImplementation(async (route, init) => {
    if (route === "/api/media?brandId=brand") return [video, photo] as never;
    if (route === `/api/media/${video.id}`) return video as never;
    if (route === `/api/media/${photo.id}`) return photo as never;
    if (route.startsWith(path) && init?.method === "PUT")
      return { ...JSON.parse(String(init.body)), revision: 4 } as never;
    if (route.startsWith(path)) return record as never;
    throw new Error(route);
  });
}
async function open(format = "Reel") {
  render(<InstagramStudio {...props} />);
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: format }));
  return screen.findByLabelText("On-screen text");
}
describe("Instagram Studio", () => {
  it("creates a Reel from the source, selects owned media and persists a shot list", async () => {
    serve(null);
    const text = await open();
    fireEvent.change(text, { target: { value: "Wheel-thrown" } });
    fireEvent.change(screen.getByLabelText("Shot direction"), {
      target: { value: "Frame the potter’s hands" },
    });
    fireEvent.change(screen.getByLabelText("Duration (seconds)"), { target: { value: "7" } });
    fireEvent.change(await screen.findByLabelText("Photo or clip"), {
      target: { value: video.id },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add shot" }));
    fireEvent.change(screen.getByLabelText("On-screen text"), {
      target: { value: "Glaze detail" },
    });
    fireEvent.change(screen.getByLabelText("Photo or clip"), { target: { value: photo.id } });
    fireEvent.click(screen.getByRole("button", { name: "Move earlier" }));
    expect(screen.getByLabelText("On-screen text")).toHaveValue("Glaze detail");
    fireEvent.change(screen.getByLabelText("Instagram caption"), {
      target: { value: "Clay notes" },
    });
    expect(screen.getByRole("button", { name: "Download ZIP" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");
    const save = vi.mocked(api).mock.calls.find(([, init]) => init?.method === "PUT");
    expect(save?.[0]).toBe(`${path}reel`);
    const payload = JSON.parse(String(save?.[1]?.body));
    expect(instagramStudioSaveSchema.parse(payload)).toEqual(payload);
    expect(payload).toEqual({
      expectedRevision: 0,
      caption: "Clay notes",
      shots: [
        {
          id: expect.any(String),
          text: "Glaze detail",
          direction: "",
          mediaId: photo.id,
          durationSeconds: 3,
        },
        { ...a, text: "Wheel-thrown", direction: "Frame the potter’s hands", durationSeconds: 7 },
      ],
    });
  });

  it("keeps local edits on conflict and when switching formats", async () => {
    serve();
    const text = await open("Stories");
    fireEvent.change(text, { target: { value: "Local copy" } });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: "Reel" }));
    expect(confirm).toHaveBeenCalledOnce();
    expect(text).toHaveValue("Local copy");
    vi.mocked(api).mockRejectedValueOnce(
      new ApiError(409, "Server changed", false, "instagram_studio_changed"),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const reload = await screen.findByRole("button", {
      name: "Replace my edits with the saved version",
    });
    expect(text).toHaveValue("Local copy");
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.click(reload);
    await waitFor(() => expect(text).toHaveValue(a.text));
  });

  it("downloads only a saved Stories revision and uploads a new clip without changing its sibling", async () => {
    serve();
    vi.mocked(apiBlob).mockResolvedValue(new Blob(["zip"]));
    const create = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:file");
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await open("Stories");
    expect(await screen.findByLabelText(video.name)).toHaveAttribute(
      "src",
      `/api/media/${video.id}/file`,
    );
    fireEvent.click(screen.getByRole("button", { name: "Shot 2" }));
    expect(await screen.findByAltText(photo.name)).toHaveAttribute(
      "src",
      `/api/media/${photo.id}/file`,
    );
    expect(
      screen.getByText(
        "A photo Story exports as a still JPEG. Its duration is recorded in the shot list.",
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Shot 1" }));
    await screen.findByLabelText(video.name);
    expect(
      screen.queryByText(
        "A photo Story exports as a still JPEG. Its duration is recorded in the shot list.",
      ),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Download ZIP" }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(apiBlob).toHaveBeenCalledWith(`${path}stories/export`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision: 3 }),
      signal: expect.any(AbortSignal),
    });
    expect(create).toHaveBeenCalledOnce();
    const uploaded = { ...video, id: "53000000-0000-4000-8000-000000000005", name: "Kiln.mp4" };
    vi.mocked(api).mockResolvedValueOnce(uploaded);
    fireEvent.change(screen.getByLabelText("Upload a photo or clip"), {
      target: { files: [new File(["clip"], uploaded.name, { type: "video/mp4" })] },
    });
    await waitFor(() => expect(screen.getByLabelText("Photo or clip")).toHaveValue(uploaded.id));
    expect(screen.getByRole("button", { name: "Download ZIP" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");
    const save = vi.mocked(api).mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(String(save?.[1]?.body)).shots).toEqual([{ ...a, mediaId: uploaded.id }, b]);
  });
  it("cancels the active export when leaving the editor", async () => {
    serve();
    vi.mocked(apiBlob).mockImplementation(
      (_url, init) =>
        new Promise<Blob>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    const view = render(<InstagramStudio {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Reel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Download ZIP" }));
    const signal = vi.mocked(apiBlob).mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    view.unmount();
    expect(signal?.aborted).toBe(true);
  });

  it("names the shot with excessive line breaks before rendering and allows a correction", async () => {
    serve({ ...project, shots: [a, { ...b, text: Array(24).fill("a").join("\n") }] });
    await open();
    expect(
      await screen.findByText(
        "Shot 2 has too much on-screen text. Shorten it or remove line breaks.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Download ZIP" })).toBeDisabled();
    expect(apiBlob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Shot 2" }));
    fireEvent.change(screen.getByLabelText("On-screen text"), {
      target: { value: "Three glazes" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Saved");
    expect(screen.getByRole("button", { name: "Download ZIP" })).toBeEnabled();
  });

  it("selects the exact shot rejected by the renderer for wrapped text", async () => {
    serve();
    const failure = new ApiError(
      422,
      "Layout overflow",
      false,
      "instagram_studio_text_overflow",
      undefined,
      2,
    );
    vi.mocked(apiBlob).mockRejectedValue(failure);
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Download ZIP" }));
    expect(
      await screen.findByText(
        "Shot 2 has too much on-screen text. Shorten it or remove line breaks.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("On-screen text")).toHaveValue(b.text);
  });
});
