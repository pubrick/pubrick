import { instagramCarouselSaveSchema } from "@pubrick/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "@/lib/api";
import {
  buildCarouselZip,
  CarouselTextOverflowError,
  renderCarouselSlide,
} from "@/lib/instagram-carousel-export";
import { act, fireEvent, render, screen, waitFor } from "@/test/render";
import { InstagramCarousel, LinkedInDocumentCard } from "./instagram-carousel";

const first = { id: "00000000-0000-4000-8000-000000000001", text: "Thrown by hand", mediaId: null };
const second = { id: "00000000-0000-4000-8000-000000000002", text: "Two glazes", mediaId: null };
const photo = { id: "00000000-0000-4000-8000-000000000003", kind: "image", name: "Kiln.jpg" };
const input = { contentId: "post", brandId: "brand", title: "Ceramics", body: "Two glazes" };
const url = "/api/content/post/instagram-carousel";
const record = { revision: 3, caption: "From our studio.", slides: [first, second] };

vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: vi.fn(),
  apiBlob: vi.fn(async () => new Blob(["jpeg"])),
}));
vi.mock("@/lib/instagram-carousel-export", () => ({
  CarouselTextOverflowError: class CarouselTextOverflowError extends Error {},
  buildCarouselZip: vi.fn(),
  renderCarouselSlide: vi.fn(),
}));
vi.mock("@/lib/instagram-carousel-seed", () => ({
  seedInstagramCarousel: () => ({ caption: "Source caption", slides: [first, second] }),
}));

beforeEach(() => {
  vi.mocked(api).mockReset();
  vi.mocked(renderCarouselSlide)
    .mockReset()
    .mockResolvedValue(new Blob(["jpeg"], { type: "image/jpeg" }));
  vi.mocked(buildCarouselZip)
    .mockReset()
    .mockResolvedValue(new Blob(["zip"]));
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL() {
        return "blob:preview";
      }
      static revokeObjectURL() {}
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  render(<InstagramCarousel {...input} />);
  expect(api).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Edit carousel" }));
  return screen.findByLabelText("Slide text");
}

describe("Instagram carousel editor", () => {
  it("seeds an unsaved carousel, keeps each slide with its photo when reordered, then saves once", async () => {
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === "/api/media?brandId=brand")
        return [photo, { ...photo, id: "video", kind: "video", name: "clip.mp4" }] as never;
      if (path === url && init?.method === "PUT")
        return { ...JSON.parse(String(init.body)), revision: 1 } as never;
      if (path === url) return null as never;
      throw new Error(String(path));
    });
    const text = await open();
    fireEvent.change(text, { target: { value: "Wheel-thrown" } });
    fireEvent.change(await screen.findByLabelText("Slide photo"), { target: { value: photo.id } });
    expect(screen.queryByRole("option", { name: "clip.mp4" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Move later" }));
    expect(text).toHaveValue("Wheel-thrown");
    fireEvent.click(screen.getByRole("button", { name: "Save carousel" }));
    await screen.findByText("Saved");
    const save = vi.mocked(api).mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(save).toHaveLength(1);
    expect(save[0]?.[0]).toBe(url);
    const payload = JSON.parse(String(save[0]?.[1]?.body));
    expect(instagramCarouselSaveSchema.parse(payload)).toEqual(payload);
    expect(payload).toEqual({
      expectedRevision: 0,
      caption: "Source caption",
      slides: [second, { ...first, text: "Wheel-thrown", mediaId: photo.id }],
    });
  });

  it("uploads a brand photo to the active slide without changing the saved master", async () => {
    const edited = {
      revision: 4,
      slides: [{ ...first, mediaId: photo.id }, second],
      caption: record.caption,
    };
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path === url) return (init?.method === "PUT" ? edited : record) as never;
      if (init?.method === "POST") return photo as never;
      return [] as never;
    });
    await open();
    const file = new File(["photo"], "Kiln.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Upload a photo"), { target: { files: [file] } });
    await waitFor(() => expect(screen.getByLabelText("Slide photo")).toHaveValue(photo.id));
    const uploads = vi.mocked(api).mock.calls.filter(([, init]) => init?.method === "POST");
    expect(uploads.map(([path]) => path)).toEqual(["/api/media?brandId=brand"]);
    const uploadBody = uploads[0]?.[1]?.body;
    expect(uploadBody instanceof FormData && uploadBody.get("file")).toEqual(file);
    fireEvent.click(screen.getByRole("button", { name: "Save carousel" }));
    await screen.findByText("Saved");
    const save = vi.mocked(api).mock.calls.find(([, init]) => init?.method === "PUT");
    expect(JSON.parse(String(save?.[1]?.body))).toEqual({
      expectedRevision: 3,
      caption: record.caption,
      slides: edited.slides,
    });
  });

  it("keeps local edits on conflict and only replaces them on explicit reload", async () => {
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path !== url) return [] as never;
      if (init?.method === "PUT")
        throw new ApiError(409, "Server changed", false, "instagram_carousel_changed");
      return record as never;
    });
    const text = await open();
    fireEvent.change(text, { target: { value: "Local copy" } });
    fireEvent.click(screen.getByRole("button", { name: "Save carousel" }));
    const reload = await screen.findByRole("button", {
      name: "Replace my edits with the saved version",
    });
    expect(text).toHaveValue("Local copy");
    expect(screen.getByRole("button", { name: "Save carousel" })).toBeDisabled();
    fireEvent.click(reload);
    await waitFor(() => expect(text).toHaveValue(first.text));
  });

  it("exports the ordered final images and exact caption; a blank slide prevents export until filled or removed", async () => {
    vi.mocked(api).mockImplementation(async (path) => (path === url ? record : []) as never);
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Add slide" }));
    expect(screen.getByRole("button", { name: "Download ZIP" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Remove slide" }));
    fireEvent.click(screen.getByRole("button", { name: "Download ZIP" }));
    await waitFor(() => expect(download).toHaveBeenCalledOnce());
    expect(renderCarouselSlide).toHaveBeenCalledWith(first, 1, 2);
    expect(renderCarouselSlide).toHaveBeenCalledWith(second, 2, 2);
    expect(buildCarouselZip).toHaveBeenCalledWith(
      [expect.any(Blob), expect.any(Blob)],
      record.caption,
    );
  });

  it("selects the overflowing slide and explains how to fix the text", async () => {
    vi.mocked(api).mockImplementation(async (path) => (path === url ? record : []) as never);
    vi.mocked(renderCarouselSlide).mockImplementation(async (slide) => {
      if (slide.text === second.text) throw new CarouselTextOverflowError();
      return new Blob(["jpeg"]);
    });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Download ZIP" }));
    expect(
      await screen.findByText(
        "Slide 2 has too much text for its layout. Shorten it or remove line breaks.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Slide text")).toHaveValue(second.text);
    expect(buildCarouselZip).not.toHaveBeenCalled();
  });

  it("protects edits on same-tab internal links, while allowing new tabs and saved navigation", async () => {
    vi.mocked(api).mockImplementation(async (path, init) => {
      if (path !== url) return [] as never;
      if (init?.method === "PUT")
        return { ...record, ...JSON.parse(String(init.body)), revision: 4 } as never;
      return record as never;
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const navigate = vi.fn();
    render(
      <>
        <a
          href="/en/calendar"
          onClick={(e) => {
            e.preventDefault();
            navigate();
          }}
        >
          Calendar
        </a>
        <InstagramCarousel {...input} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit carousel" }));
    fireEvent.change(await screen.findByLabelText("Slide text"), {
      target: { value: "Edited cover" },
    });
    const link = screen.getByRole("link", { name: "Calendar" });
    fireEvent.click(link, { ctrlKey: true });
    expect(confirm).not.toHaveBeenCalled();
    navigate.mockClear();
    fireEvent.click(link);
    expect(confirm).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
    confirm.mockReturnValueOnce(true);
    fireEvent.click(link);
    expect(navigate).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Save carousel" }));
    await screen.findByText("Saved");
    confirm.mockClear();
    fireEvent.click(link);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("does not export a previous post after navigation during rendering", async () => {
    vi.mocked(api).mockImplementation(async (path) => (path === url ? record : []) as never);
    let resolve!: (value: Blob) => void;
    vi.mocked(renderCarouselSlide).mockImplementation(
      () =>
        new Promise<Blob>((done) => {
          resolve = done;
        }),
    );
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const view = render(<InstagramCarousel {...input} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit carousel" }));
    fireEvent.click(await screen.findByRole("button", { name: "Download ZIP" }));
    await waitFor(() => expect(renderCarouselSlide).toHaveBeenCalled());
    view.rerender(<InstagramCarousel {...input} contentId="new-post" />);
    await act(async () => resolve(new Blob(["jpeg"])));
    expect(download).not.toHaveBeenCalled();
    expect(buildCarouselZip).not.toHaveBeenCalled();
  });
});

describe("LinkedIn document handoff", () => {
  const urn = "urn:li:organization:42";
  const pdf = {
    ...record,
    reviewed: true,
    pageUrn: urn,
    pageName: "Museum",
    documentTitle: "A closer look",
  };
  const path = "/api/content/post/linkedin-document";
  it("confirms the exact Page and revision before queueing a single delivery", async () => {
    const send = vi.fn();
    vi.mocked(api).mockImplementation(async (route, init) => {
      if (route === path) return pdf as never;
      if (route === `${path}/publish`) {
        send(init?.method, JSON.parse(String(init?.body)));
        return { deliveryItemId: "queued" } as never;
      }
      return [
        {
          id: "1",
          platform: "linkedin",
          connectionTarget: urn,
          connection: { account: "Museum", state: "connected" },
        },
      ] as never;
    });
    render(<LinkedInDocumentCard {...input} linkedin={{ canApprove: true }} />);
    fireEvent.click(screen.getByText("Edit LinkedIn PDF"));
    const open = await screen.findByRole("button", { name: "Publish to LinkedIn" });
    fireEvent.click(open);
    expect(screen.getByText(/public post for Museum .*42/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(open);
    fireEvent.click(screen.getByRole("button", { name: "Publish now" }));
    expect(await screen.findByRole("link", { name: "View delivery status" })).toHaveAttribute(
      "href",
      "/en/content/queued",
    );
    expect(send).toHaveBeenCalledExactlyOnceWith("POST", { expectedRevision: 3 });
    expect(screen.queryByRole("button", { name: "Publish to LinkedIn" })).toBeNull();
  });
  it("rechecks the reviewed revision before copying and blocks stale downloads", async () => {
    vi.mocked(api).mockImplementation(async (route) => {
      if (route === path) return pdf as never;
      if (route === "/api/channels?brandId=brand")
        return ["Old name", "Museum"].map((account, index) => ({
          id: String(2 - index),
          platform: "linkedin",
          connectionTarget: urn,
          connection: { account, state: "connected" },
        })) as never;
      if (route === `${path}/export`)
        throw new ApiError(409, "Server changed", false, "linkedin_document_changed");
      return [] as never;
    });
    render(<LinkedInDocumentCard {...input} linkedin={{ canApprove: false }} />);
    fireEvent.click(screen.getByText("Edit LinkedIn PDF"));
    expect(await screen.findByLabelText("Company Page")).toHaveValue(urn);
    expect(screen.queryByText(/Old name/)).toBeNull();
    expect(screen.getByText(/Museum.*42/)).toBeVisible();
    expect(screen.queryByText("Approve PDF")).toBeNull();
    fireEvent.click(screen.getByText("Copy post text"));
    expect(await screen.findByText(/The LinkedIn version has changed/)).toBeVisible();
    expect(screen.getByText("Download PDF")).toBeDisabled();
    expect(screen.queryByText("Copy post text")).toBeNull();
  });
  it("keeps a disconnected destination visible instead of switching to a personal profile", async () => {
    vi.mocked(api).mockImplementation(async (route) => (route === path ? pdf : []) as never);
    render(<LinkedInDocumentCard {...input} linkedin={{ canApprove: true }} />);
    fireEvent.click(screen.getByText("Edit LinkedIn PDF"));
    expect(await screen.findByLabelText("Company Page")).toHaveValue(urn);
    expect(screen.getByText(/This Page is unavailable/)).toBeVisible();
    expect(screen.getByText("Download PDF")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Company Page"), { target: { value: "" } });
    expect(screen.getByText("Save PDF version")).toBeEnabled();
    expect(screen.getByText("Download PDF")).toBeDisabled();
  });
});
