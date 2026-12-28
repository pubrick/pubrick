import { clientReviewVerdictSchema } from "@pubrick/shared";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@/test/render";
import ReviewPage from "./page";
import ClientReviewPage from "./review-client";

const preview = {
  status: "pending",
  expiresAt: "2026-09-25T12:00:00.000Z",
  preview: {
    title: "Draft title",
    body: "Private draft body",
    channels: [{ name: "News", platform: "telegram", body: "Telegram version" }],
    coverUrl: null,
    videoUrl: null,
  },
  comment: null,
  reviewedAt: null,
};

function jsonResponse(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

beforeEach(() => vi.stubGlobal("fetch", vi.fn()));
afterEach(() => vi.unstubAllGlobals());

describe("guest client review", () => {
  it("labels an untitled post for the guest using its saved first line", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        ...preview,
        preview: { ...preview.preview, title: null, body: "Our first workshop\nBook your place." },
      }),
    );
    render(<ClientReviewPage token="capability-token" />);
    expect(await screen.findByRole("heading", { name: "Our first workshop" })).toBeVisible();
  });

  it("shows an attached video with explicit playback controls", async () => {
    vi.mocked(fetch).mockResolvedValue(
      jsonResponse(200, {
        ...preview,
        preview: { ...preview.preview, videoUrl: "/api/client-review/capability-token/video" },
      }),
    );
    render(<ClientReviewPage token="capability-token" />);
    const video = await screen.findByLabelText("Selected video for this draft");
    expect(video).toHaveAttribute("controls");
    expect(video).toHaveAttribute("preload", "none");
    expect(video).toHaveAttribute("src", "/api/client-review/capability-token/video");
  });
  it("renders only the private saved preview and records a guest decision without credentials", async () => {
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockImplementation(async (input) => {
      if (String(input).endsWith("/verdict"))
        return jsonResponse(200, {
          status: "changes_requested",
          comment: "Correct the date",
          reviewedAt: "2026-09-23T12:00:00.000Z",
        });
      return jsonResponse(200, preview);
    });
    render(<ClientReviewPage token="capability-token" />);
    expect(await screen.findByText("Private draft body")).toBeInTheDocument();
    expect(screen.getByText("Telegram version")).toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Request changes" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Tell the team what needs to change.");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await user.type(screen.getByRole("textbox", { name: /Comment/ }), "Correct the date");
    await user.click(screen.getByRole("button", { name: "Request changes" }));
    expect(await screen.findByText("Changes requested")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/client-review/capability-token",
      expect.objectContaining({
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/client-review/capability-token/verdict",
      expect.objectContaining({
        method: "POST",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        body: JSON.stringify({ verdict: "changes_requested", comment: "Correct the date" }),
      }),
    );
  });

  it("does not render draft text from a closed capability", async () => {
    vi.mocked(fetch).mockResolvedValue(jsonResponse(410, { error: "closed" }));
    render(<ClientReviewPage token="expired" />);
    await waitFor(() => expect(screen.getByText("This review link is closed")).toBeInTheDocument());
    expect(screen.queryByText("Private draft body")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Approve draft" })).not.toBeInTheDocument();
  });
});

it("renders saved inline images and captions after their article paragraphs", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      jsonResponse(200, {
        ...preview,
        preview: {
          ...preview.preview,
          body: "First paragraph.\n\nSecond paragraph.",
          images: [
            {
              id: "slot-id",
              afterParagraph: 0,
              alt: "Illustration description",
              caption: "Client-visible caption",
              alignment: "center",
            },
          ],
        },
      }),
    ),
  );
  render(<ClientReviewPage token="capability-token" />);
  const image = await screen.findByRole("img", { name: "Illustration description" });
  expect(image).toHaveAttribute("src", "/api/client-review/capability-token/images/slot-id");
  expect(screen.getByText("Client-visible caption")).toBeInTheDocument();
  expect(
    screen.getByText("First paragraph.").compareDocumentPosition(image) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    image.compareDocumentPosition(screen.getByText("Second paragraph.")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("keeps decisions separate, skips stale drafts and names the exact carousel slide in the comment", async () => {
  const mock = vi.mocked(fetch);
  const channel = { name: "Pottery", platform: "instagram_native", body: "Caption" };
  const route = "/api/client-review";
  mock.mockImplementation(async (url, init) => {
    switch (url) {
      case `${route}/group/week`:
        return jsonResponse(200, {
          expiresAt: preview.expiresAt,
          items: [
            { day: "2026-09-21", token: "one" },
            { day: "2026-09-22", token: null },
            { day: "2026-09-23", token: "two" },
            { day: "2026-09-24", token: null, closed: true },
          ],
        });
      case `${route}/one`:
        return jsonResponse(200, {
          ...preview,
          status: "approved",
          comment: "Looks good",
          preview: {
            ...preview.preview,
            title: "First",
            channels: [
              {
                ...channel,
                instagram: {
                  format: "reel",
                  assets: [{ url: `${route}/one/instagram/0/0`, mimeType: "video/mp4" }],
                },
              },
            ],
          },
        });
      case `${route}/two`:
        return jsonResponse(200, {
          ...preview,
          preview: {
            ...preview.preview,
            title: "Second",
            channels: [
              {
                ...channel,
                instagram: {
                  format: "carousel",
                  assets: [0, 1].map((i) => ({
                    url: `${route}/two/instagram/0/${i}`,
                    mimeType: "image/jpeg",
                  })),
                },
              },
            ],
          },
        });
      case `${route}/two/verdict`:
        return jsonResponse(200, {
          status: "changes_requested",
          comment: JSON.parse(String(init?.body)).comment,
          reviewedAt: "2026-09-22T13:00:00Z",
        });
      default:
        return jsonResponse(404, {});
    }
  });
  const user = userEvent.setup();
  render(
    await ReviewPage({
      params: Promise.resolve({ token: "group" }),
      searchParams: Promise.resolve({ week: "1" }),
    }),
  );
  const first = await screen.findByRole("button", { name: /First/ });
  await user.click(first);
  expect(screen.getByText("Looks good")).toBeVisible();
  expect(screen.getByLabelText("Reel")).toHaveAttribute("src", `${route}/one/instagram/0/0`);
  expect(screen.queryByRole("button", { name: "Approve draft" })).toBeNull();
  expect(screen.getByText("Awaiting update")).toBeVisible();
  expect(screen.getByText("Review closed")).toBeVisible();
  await user.click(screen.getByRole("button", { name: /Second/ }));
  await user.click(screen.getByRole("button", { name: "Slide 2" }));
  expect(screen.getByRole("img", { name: "Slide 2" })).toHaveAttribute(
    "src",
    `${route}/two/instagram/0/1`,
  );
  await user.click(screen.getByRole("button", { name: "Request changes" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Tell the team what needs to change.");
  await user.type(screen.getByRole("textbox"), "Fix the date");
  await user.click(screen.getByRole("button", { name: "Request changes" }));
  expect(await screen.findByText("Slide 2 · Pottery Fix the date")).toBeVisible();
  await user.click(first);
  expect(screen.getByText("Looks good")).toBeVisible();
  expect(mock).toHaveBeenCalledTimes(4);
  for (const [, init] of mock.mock.calls)
    expect(init).toMatchObject({
      credentials: "omit",
      cache: "no-store",
      referrerPolicy: "no-referrer",
    });
  const [url, init] = mock.mock.calls[3] ?? [];
  expect(url).toBe(`${route}/two/verdict`);
  expect(init?.method).toBe("POST");
  const body = JSON.parse(String(init?.body));
  expect(body).toEqual({
    verdict: "changes_requested",
    comment: "Slide 2 · Pottery\nFix the date",
  });
  expect(clientReviewVerdictSchema.parse(body)).toEqual(body);
});

it("shows mixed Story frames with their private URLs and controls", async () => {
  const path = "/api/client-review/stories/instagram/0/";
  vi.mocked(fetch).mockResolvedValue(
    jsonResponse(200, {
      ...preview,
      preview: {
        ...preview.preview,
        channels: [
          {
            name: "Studio",
            platform: "instagram",
            body: "Story captions",
            instagram: {
              format: "stories",
              assets: [
                { url: `${path}0`, mimeType: "image/jpeg" },
                { url: `${path}1`, mimeType: "video/mp4" },
              ],
            },
          },
        ],
      },
    }),
  );
  render(<ClientReviewPage token="stories" />);
  expect(await screen.findByRole("img", { name: "Frame 1" })).toHaveAttribute("src", `${path}0`);
  const video = screen.getByLabelText("Frame 2");
  expect(video).toHaveAttribute("controls");
  expect(video).toHaveAttribute("src", `${path}1`);
});

it("reviews a specific LinkedIn PDF, waits for all pages and labels the page in feedback", async () => {
  const user = userEvent.setup();
  const mock = vi
    .mocked(fetch)
    .mockResolvedValueOnce(
      jsonResponse(200, {
        ...preview,
        preview: {
          ...preview.preview,
          channels: [],
          linkedinDocument: {
            revision: 2,
            pageName: "Workshop",
            pageId: "42",
            slides: [
              { text: "Start", hasImage: true },
              { text: "Finish", hasImage: false },
            ],
          },
        },
      }),
    )
    .mockResolvedValueOnce(
      jsonResponse(200, {
        status: "changes_requested",
        comment: "Page 2 · LinkedIn\nShorten",
        reviewedAt: preview.expiresAt,
      }),
    );
  render(<ClientReviewPage token="private" />);
  expect(await screen.findByText(/Workshop \(#42\)/)).toBeVisible();
  expect(screen.queryByText("Channel previews")).toBeNull();
  const approve = screen.getByRole("button", { name: "Approve PDF" });
  expect(approve).toBeDisabled();
  const first = screen.getByRole("img", { name: "Page 1 · Start" });
  expect(first).toHaveAttribute("src", "/api/client-review/private/linkedin/0");
  expect(first).toHaveAttribute("referrerpolicy", "no-referrer");
  fireEvent.load(first);
  const second = screen.getByRole("img", { name: "Page 2 · Finish" });
  fireEvent.error(second);
  expect(screen.getByRole("alert")).toBeVisible();
  expect(approve).toBeDisabled();
  fireEvent.load(second);
  expect(approve).toBeEnabled();
  await user.click(screen.getByRole("button", { name: "Page 2" }));
  await user.type(screen.getByRole("textbox"), "Shorten");
  await user.click(screen.getByRole("button", { name: "Request changes" }));
  const body = JSON.parse(String(mock.mock.calls.at(-1)?.[1]?.body));
  expect(clientReviewVerdictSchema.parse(body)).toEqual(body);
  expect(body).toEqual({
    verdict: "changes_requested",
    comment: "Page 2 · LinkedIn\nShorten",
  });
});
