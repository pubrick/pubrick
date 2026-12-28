import { clientReviewWeekCreateSchema } from "@pubrick/shared";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { api, apiPage } from "@/lib/api";
import { signedInOrganization, signedInSession } from "@/test/auth-client.stub";
import { fireEvent, render, screen, waitFor } from "@/test/render";
import en from "../../../../messages/en.json";
import ContentQueuePage from "./page";

vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  api: vi.fn(),
  apiPage: vi.fn(),
}));
vi.mock("./batch-review", () => ({
  BatchReview: ({
    open,
    itemIds,
    brandId,
  }: {
    open: boolean;
    itemIds: string[];
    brandId: string;
  }) =>
    open ? (
      <div data-testid="explicit-selection">
        {brandId}:{itemIds.join(",")}
      </div>
    ) : null,
}));
const one = "00000000-0000-4000-8000-000000000001";
const documentId = "00000000-0000-4000-8000-000000000003";
const two = "00000000-0000-4000-8000-000000000002";
function item(id: string, brandId = one) {
  return {
    id,
    brandId,
    title: id,
    status: "draft",
    origin: "human",
    bodyIsAiVerbatim: false,
    qualityScore: null,
    adaptations: [
      {
        id: `delivery-${id}`,
        channelId: `channel-${brandId}`,
        status: "pending",
        deliveryOutcome: "pending",
        origin: "human",
        scheduledAt: null,
        externalUrl: null,
        lastError: null,
        failureReason: null,
        lateBySeconds: null,
        attemptCount: 0,
      },
    ],
  };
}
const mockApi = vi.mocked(api);
const mockPage = vi.mocked(apiPage);
beforeEach(() => {
  signedInSession();
  signedInOrganization("Studio", "editor");
  mockApi.mockReset();
  mockPage.mockReset();
  mockApi.mockImplementation(async (path: string) =>
    path === "/api/channels"
      ? [
          { id: `channel-${one}`, brandId: one, name: "One", platform: "telegram" },
          { id: `channel-${two}`, brandId: two, name: "Two", platform: "telegram" },
        ]
      : path.startsWith("/api/brands/")
        ? { name: "Named brand" }
        : [],
  );
  mockPage.mockResolvedValue({
    rows: [item("First"), item("Second"), item("Other brand", two)],
    nextCursor: "unloaded",
  });
});
describe("loaded one-brand batch selection", () => {
  it("shows the first brand, disables incompatible brands with an explanation and never selects unloaded rows", async () => {
    const user = userEvent.setup();
    render(<ContentQueuePage />);
    const first = await screen.findByRole("checkbox", { name: "Select First" });
    await user.click(first);
    expect(await screen.findByText("Brand: Named brand")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Select Other brand" })).toBeDisabled();
    expect(screen.getByText(en.BatchReview.otherBrand)).toBeVisible();
    await user.click(screen.getByRole("checkbox", { name: "Select Second" }));
    expect(mockPage).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: en.BatchReview.review }));
    expect(screen.getByTestId("explicit-selection")).toHaveTextContent(`${one}:First,Second`);
  });
  it("clears selection on filter changes and uses 44px checkbox labels", async () => {
    const user = userEvent.setup();
    render(<ContentQueuePage />);
    const first = await screen.findByRole("checkbox", { name: "Select First" });
    expect(first.closest("label")).toHaveClass("min-h-11");
    await user.click(first);
    await screen.findByText("Brand: Named brand");
    await user.click(screen.getByRole("tab", { name: en.Assignment.filterMine }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: en.BatchReview.review })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("checkbox", { name: "Select First" })).not.toBeChecked();
  });
  it("does not expose approval selection to an author", async () => {
    signedInOrganization("Studio", "author");
    render(<ContentQueuePage />);
    await screen.findByRole("link", { name: "First" });
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});

describe("Review week selection", () => {
  beforeEach(() => {
    signedInOrganization("Studio", "owner");
    mockApi.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/api/channels")
        return [
          { id: "native", name: "Studio", platform: "instagram_native", brandId: one },
          { id: "manual", name: "Art", platform: "instagram", brandId: one },
          { id: "other", name: "Other", platform: "instagram", brandId: two },
        ];
      if (path.startsWith("/api/brands/")) return { name: "Pottery" };
      if (path === `/api/content/${one}/client-review-week` && init?.method === "POST")
        return { status: "pending", token: "private-week", expiresAt: "2026-09-25T10:00:00Z" };
      return [];
    });
    const native = {
      ...item(one).adaptations[0],
      channelId: "native",
      instagramFormat: "carousel",
    };
    const manual = { ...item(two).adaptations[0], channelId: "manual" };
    mockPage.mockResolvedValue({
      rows: [
        { ...item(one), title: "Vase", adaptations: [native] },
        { ...item(two), title: "Clay", hasSavedStories: true, adaptations: [manual] },
        { ...item("Out", two), adaptations: [{ ...manual, channelId: "other" }] },
        {
          ...item(documentId),
          title: "Ready",
          status: "approved",
          linkedinReviewDocument: { revision: 2, title: "PDF tour", pageName: "Workshop" },
          reviewDay: "2026-09-22",
          reviewStories: true,
          adaptations: [{ ...manual, status: "manual_ready", deliveryOutcome: "manual_ready" }],
        },
        {
          ...item("Queued"),
          status: "approved",
          adaptations: [
            {
              ...native,
              status: "scheduled",
              deliveryOutcome: "scheduled",
              scheduledAt: "2026-09-24T11:00:00Z",
            },
          ],
        },
      ],
      nextCursor: null,
    });
  });
  it("adds a saved PDF independently of a post already delivered via Instagram", async () => {
    const user = userEvent.setup();
    render(<ContentQueuePage />);
    await user.click(await screen.findByRole("checkbox", { name: "Select Vase" }));
    await user.click(screen.getByRole("button", { name: "Review week" }));
    await user.click(screen.getByRole("checkbox", { name: /PDF tour/ }));
    await user.click(screen.getByRole("button", { name: "Create week link" }));
    const request = mockApi.mock.calls.find(([, init]) => init?.method === "POST");
    const body = JSON.parse(String(request?.[1]?.body));
    expect(clientReviewWeekCreateSchema.parse(body)).toEqual({ ...body, expiresInHours: 72 });
    expect(body.items).toEqual([
      { itemId: one, day: expect.any(String) },
      { itemId: documentId, day: expect.any(String), linkedinDocument: true, linkedinRevision: 2 },
    ]);
  });
  it("reserves selected dates and optional saved Stories, without queueing manual posts for delivery", async () => {
    const user = userEvent.setup();
    render(<ContentQueuePage />);
    await user.click(await screen.findByRole("checkbox", { name: "Select Vase" }));
    await user.click(screen.getByRole("checkbox", { name: "Select Clay" }));
    expect(screen.getByRole("checkbox", { name: "Select Out" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: en.BatchReview.review })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review week" }));
    fireEvent.change(screen.getByLabelText("Week of"), { target: { value: "2026-09-23" } });
    expect(screen.getByText("Reserved")).toBeVisible();
    expect(screen.getByText("Manual handoff")).toBeVisible();
    expect(screen.getByText("Art · Stories")).toBeVisible();
    expect(
      screen
        .getByRole("region", { name: "Review week" })
        .querySelector('time[datetime="2026-09-24T11:00:00Z"]'),
    ).toBeVisible();
    const day = screen.getByRole("combobox", { name: "Review day · Vase" });
    expect(day.querySelectorAll("option")).toHaveLength(7);
    await user.selectOptions(day, "2026-09-27");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Review day · Clay" }),
      "2026-09-22",
    );
    await user.click(screen.getByRole("checkbox", { name: "Include Stories · Clay" }));
    expect(screen.queryByRole("checkbox", { name: "Include Stories · Vase" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Create week link" }));
    expect(await screen.findByTestId("client-review-link")).toHaveTextContent(
      "/en/review/private-week?week=1",
    );
    const writes = mockApi.mock.calls.filter(([, init]) => init?.method === "POST");
    expect(writes).toHaveLength(1);
    const body = JSON.parse(String(writes[0]?.[1]?.body));
    expect(body.items).toEqual([
      { itemId: one, day: "2026-09-27" },
      { itemId: two, day: "2026-09-22", stories: true },
    ]);
    expect(clientReviewWeekCreateSchema.parse(body)).toEqual({ ...body, expiresInHours: 72 });
  });
  it("does not grant link creation to an editor who may approve native posts", async () => {
    signedInOrganization("Studio", "editor");
    const user = userEvent.setup();
    render(<ContentQueuePage />);
    await user.click(await screen.findByRole("checkbox", { name: "Select Vase" }));
    expect(screen.queryByRole("checkbox", { name: "Select Clay" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review week" }));
    expect(screen.queryByRole("button", { name: "Create week link" })).toBeNull();
  });
});
