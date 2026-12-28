import {
  inboxCollectSchema,
  type PublicationResultsPage,
  publicationResultsPageSchema,
  publicationResultsQuerySchema,
  refusalBody,
} from "@pubrick/shared";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { routerMock } from "@/test/next-navigation.stub";
import { act, render, screen, waitFor, within } from "@/test/render";
import en from "../../../../../../messages/en.json";
import es from "../../../../../../messages/es.json";
import { PublicationResults } from "./publication-results";

const brandId = "7c5d37a7-fde5-4118-a5a1-2272a3e88e4a";
const channelId = "15e678e4-dbd6-4166-996b-9cf9b0cdbf1d";
const rowId = "40a21268-4c10-4ad9-b05d-519c11231322";
const emptySummary = {
  publishedCount: 0,
  assertedCount: 0,
  measuredCount: 0,
  staleCount: 0,
  totals: { views: null, likes: null, comments: null, shares: null },
  observedCounts: { views: 0, likes: 0, comments: 0, shares: 0 },
};
function fixture(title = "Actual reviewed post"): PublicationResultsPage {
  const summary = {
    ...emptySummary,
    publishedCount: 130,
    measuredCount: 1,
    totals: { ...emptySummary.totals, views: 0 },
    observedCounts: { ...emptySummary.observedCounts, views: 1 },
  };
  return publicationResultsPageSchema.parse({
    from: "2026-09-01T00:00:00.000Z",
    to: "2026-10-01T00:00:00.000Z",
    summary,
    previous: {
      from: "2026-08-02T00:00:00.000Z",
      to: "2026-09-01T00:00:00.000Z",
      summary: { ...emptySummary, publishedCount: 3 },
    },
    channels: [
      {
        id: channelId,
        name: "Studio",
        platform: "vk",
        archived: false,
        canCollectMetrics: true,
        summary,
      },
    ],
    rows: [
      {
        id: rowId,
        contentItemId: rowId,
        title,
        channelId,
        channelName: "Studio",
        platform: "vk",
        archived: false,
        assertedAt: null,
        externalUrl: "https://vk.com/wall-123_9",
        recordedAt: "2026-09-15T00:00:00.000Z",
        canRefresh: true,
        metrics: {
          status: "available",
          stale: false,
          checkedAt: "2026-09-20T00:00:00.000Z",
          views: 0,
          likes: null,
          comments: null,
          shares: null,
        },
      },
    ],
    nextCursor: "next-page",
  });
}
function response(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
function install(handler?: (url: string, init?: RequestInit) => Promise<Response> | Response) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input, init) => {
      const url = String(input);
      if (url.startsWith("/api/channels?"))
        return response([{ id: channelId, name: "Studio", platform: "vk" }]);
      return handler ? handler(url, init) : response(fixture());
    }),
  );
}
describe("complete publication cohorts", () => {
  beforeEach(() => {
    install();
  });
  it("shows full-cohort totals, coverage, prior comparison and a known zero independently of one loaded row", async () => {
    render(<PublicationResults brandId={brandId} days={30} canManage onComments={vi.fn()} />);
    expect(await screen.findByText("Actual reviewed post")).toBeVisible();
    const table = within(screen.getByRole("table", { name: en.Results.comparison }));
    expect(table.getByText("130")).toBeVisible();
    expect(table.getByText("3")).toBeVisible();
    expect(table.getByText("Observed for 1 posts")).toBeVisible();
    expect(screen.getByText("Views:").parentElement).toHaveTextContent("Views: 0");
    expect(screen.getByText("Likes:").parentElement).toHaveTextContent("Likes: —");
    const call = vi.mocked(fetch).mock.calls.find(([url]) => String(url).includes("/results?"));
    if (!call) throw new Error("Missing result request");
    const query = Object.fromEntries(
      new URL(String(call[0]), "https://pubrick.example").searchParams,
    );
    expect(query).toEqual({ from: expect.any(String), to: expect.any(String), limit: "30" });
    expect(publicationResultsQuerySchema.parse(query)).toEqual({ ...query, limit: 30 });
  });
  it("reports LinkedIn impressions separately from views and keeps the channel setup actionable", async () => {
    const page = fixture("Page document");
    const channel = page.channels[0];
    const row = page.rows[0];
    if (!row || !channel) throw new Error("Missing channel");
    Object.assign(channel, { platform: "linkedin", linkedinPage: true, canCollectMetrics: false });
    Object.assign(row, {
      platform: "linkedin",
      linkedinPage: true,
      canRefresh: false,
      insightsAccess: "reconnect",
    });
    Object.assign(row.metrics, { impressions: 42, views: null });
    Object.assign(page.summary.totals, { impressions: 42, views: null });
    Object.assign(page.summary.observedCounts, { impressions: 1, views: 0 });
    install(() => response(page));
    render(
      <PublicationResults
        brandId={brandId}
        days={30}
        canManage
        canReconnect
        onComments={vi.fn()}
      />,
    );
    expect(await screen.findByText("Page document")).toBeVisible();
    const table = within(screen.getByRole("table"));
    expect(table.getByText("Impressions")).toBeVisible();
    expect(table.getByText("42")).toBeVisible();
    expect(screen.getByText("Impressions:").parentElement).toHaveTextContent("Impressions: 42");
    expect(screen.queryByText("Views:")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: en.Results.linkedin.reconnect })).toHaveAttribute(
      "href",
      `/en/brands/${brandId}#channels`,
    );
    expect(screen.getByText(en.Results.linkedin.scope)).toBeVisible();
    expect(screen.queryByText(en.Results.instagram.access)).not.toBeInTheDocument();
  });

  it("loads another page using the same period and preserves whole-cohort totals", async () => {
    install((url) =>
      url.includes("cursor=")
        ? response({
            ...fixture("Older post"),
            rows: [{ ...fixture("Older post").rows[0], id: channelId }],
            nextCursor: null,
          })
        : response(fixture()),
    );
    render(<PublicationResults brandId={brandId} days={30} canManage onComments={vi.fn()} />);
    await screen.findByText("Actual reviewed post");
    await userEvent.setup().click(screen.getByRole("button", { name: en.Results.more }));
    expect(await screen.findByText("Older post")).toBeVisible();
    expect(screen.getByText("Actual reviewed post")).toBeVisible();
    expect(screen.queryByRole("button", { name: en.Results.more })).toBeNull();
    const calls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/results?"));
    const first = new URL(String(calls[0]?.[0]), "https://pubrick.example").searchParams;
    const next = new URL(String(calls[1]?.[0]), "https://pubrick.example").searchParams;
    expect(next.get("from")).toBe(first.get("from"));
    expect(next.get("to")).toBe(first.get("to"));
    expect(next.get("cursor")).toBe("next-page");
    expect(within(screen.getByRole("table")).getByText("130")).toBeVisible();
  });
  it("refuses a late pagination response after channel filter ABA", async () => {
    let release!: (value: Response) => void;
    install((url) =>
      url.includes("cursor=")
        ? new Promise((resolve) => {
            release = resolve;
          })
        : response(fixture(url.includes("channelId=") ? "Filtered post" : "Current post")),
    );
    render(<PublicationResults brandId={brandId} days={30} canManage onComments={vi.fn()} />);
    await screen.findByText("Current post");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: en.Results.more }));
    await user.selectOptions(screen.getByLabelText(en.Results.channel), channelId);
    await screen.findByText("Filtered post");
    await user.selectOptions(screen.getByLabelText(en.Results.channel), "");
    await screen.findByText("Current post");
    await act(async () => {
      release(
        response({
          ...fixture("Stale old-page post"),
          rows: [{ ...fixture().rows[0], id: channelId, title: "Stale old-page post" }],
        }),
      );
    });
    expect(screen.queryByText("Stale old-page post")).toBeNull();
    expect(screen.getByText("Current post")).toBeVisible();
    expect(screen.getByRole("button", { name: en.Results.more })).toBeEnabled();
  });
  it("disables whole-cohort CSV above the documented bound and never calls export", async () => {
    install(() =>
      response({ ...fixture(), summary: { ...fixture().summary, publishedCount: 10001 } }),
    );
    render(<PublicationResults brandId={brandId} days={30} canManage onComments={vi.fn()} />);
    await screen.findByText("Actual reviewed post");
    expect(screen.getByRole("button", { name: en.Results.export })).toBeDisabled();
    expect(screen.getByText(/export at most 10000 publications/)).toBeVisible();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes("results.csv"))).toBe(
      false,
    );
  });
  it.each(["load", "more", "export", "refresh", "channels"])(
    "localizes the real %s refusal without provider prose",
    async (site) => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (input) => {
          const url = String(input);
          const failed =
            site === "channels"
              ? url.startsWith("/api/channels?")
              : site === "load"
                ? url.includes("/results?")
                : site === "more"
                  ? url.includes("cursor=")
                  : site === "export"
                    ? url.includes("results.csv")
                    : url.endsWith("/refresh");
          if (failed)
            return new Response(
              JSON.stringify(
                refusalBody(400, "invalid_request", "Do not show this English provider prose"),
              ),
              { status: 400 },
            );
          return url.startsWith("/api/channels?")
            ? response([{ id: channelId, name: "Studio", platform: "vk" }])
            : response(fixture());
        }),
      );
      render(<PublicationResults brandId={brandId} days={30} canManage onComments={vi.fn()} />, {
        locale: "es",
      });
      if (!["load", "channels"].includes(site)) {
        await screen.findByText("Actual reviewed post");
        const label =
          site === "more"
            ? es.Results.more
            : site === "export"
              ? es.Results.export
              : es.Analytics.refresh;
        await userEvent.setup().click(screen.getByRole("button", { name: label }));
      }
      expect(await screen.findByRole("alert")).toHaveTextContent(es.Errors.invalid_request);
      expect(screen.queryByText("Do not show this English provider prose")).toBeNull();
      await waitFor(() =>
        expect(screen.getByRole("button", { name: es.Analytics.retry })).toBeEnabled(),
      );
    },
  );
});

function instagramFixture() {
  const page = fixture("Wheel demo");
  const receipt = page.rows[0];
  const channel = page.channels[0];
  if (!receipt || !channel) throw new Error("Missing result fixture");
  const summary = {
    ...emptySummary,
    publishedCount: 6,
    measuredCount: 4,
    staleCount: 1,
    totals: { ...emptySummary.totals, views: 101, likes: 0 },
    observedCounts: { ...emptySummary.observedCounts, views: 2, likes: 4 },
  };
  return publicationResultsPageSchema.parse({
    ...page,
    channels: [{ ...channel, platform: "instagram_native", summary }],
    instagramFormats: [
      { format: "reel", summary },
      { format: "carousel", summary: { ...emptySummary, publishedCount: 3 } },
    ],
    rows: [
      {
        ...receipt,
        platform: "instagram_native",
        instagramFormat: "reel",
        sourceId: brandId,
        insightsAccess: "granted",
        externalUrl: null,
      },
    ],
  });
}

describe("Instagram results", () => {
  it("collects a confirmed post into Inbox once and links back to a saved conversation", async () => {
    const page = instagramFixture();
    const post = page.rows[0];
    if (!post) throw new Error("Missing receipt");
    post.instagramComments = { canCollect: true, conversationId: null };
    const writes: unknown[] = [];
    install((url, init) => {
      if (init?.method === "POST") {
        expect(url).toBe(`/api/brands/${brandId}/inbox/collect`);
        const body = JSON.parse(String(init.body));
        writes.push(body);
        expect(inboxCollectSchema.parse(body)).toEqual(body);
        return response({ id: channelId });
      }
      return response(page);
    });
    const view = render(
      <PublicationResults brandId={brandId} days={30} canManage onComments={vi.fn()} />,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Collect comments" }));
    expect(writes).toEqual([{ publicationId: post.id }]);
    const href = `/en/brands/${brandId}/inbox/${channelId}`;
    await waitFor(() => expect(routerMock.push).toHaveBeenCalledWith(href));
    post.instagramComments = { canCollect: false, conversationId: channelId };
    view.rerender(<PublicationResults brandId={brandId} days={7} canManage onComments={vi.fn()} />);
    expect(await screen.findByRole("link", { name: "Open comments" })).toHaveAttribute(
      "href",
      href,
    );
  });
  it("compares whole-period formats by the selected metric's coverage and copies only a summary", async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    install(() => response(instagramFixture()));
    render(<PublicationResults brandId={brandId} days={30} canManage onComments={vi.fn()} />);
    const section = within(await screen.findByRole("region", { name: /Instagram by format/ }));
    expect(section.getByText("50.5")).toBeVisible();
    expect(section.getByText("101")).toBeVisible();
    expect(section.getByText("2 of 6 posts")).toBeVisible();
    expect(section.getByText("0 of 3 posts")).toBeVisible();
    expect(section.getAllByText("—")).toHaveLength(2);
    expect(screen.queryByText(en.Results.metricsAvailable)).toBeNull();
    expect(screen.queryByText(/instagram_native/)).toBeNull();
    expect(screen.getByText(/Checked /).closest("time")).toHaveAttribute(
      "dateTime",
      "2026-09-20T00:00:00.000Z",
    );
    expect(screen.getByRole("link", { name: /New brief/ })).toHaveAttribute(
      "href",
      `/en/content/new?source=${brandId}`,
    );
    const views = section.getByRole("tab", { name: "Views" });
    views.focus();
    await user.keyboard("{ArrowRight}");
    expect(section.getByRole("tab", { name: "Likes" })).toHaveFocus();
    expect(section.getAllByText("0")).toHaveLength(2);
    expect(section.getByText("4 of 6 posts")).toBeVisible();
    await user.click(section.getByRole("button", { name: "Copy report" }));
    expect(await section.findByRole("status")).toHaveTextContent("Report copied");
    const report = write.mock.calls[0]?.[0];
    expect(report).toContain("UTC");
    expect(report).toContain("Reels");
    expect(report).toContain("Views 101 (2/6)");
    expect(report).toContain("Likes 0 (4/6)");
    expect(report).toContain("Shares — (0/6)");
    expect(report).not.toContain("Wheel demo");
    expect(report).not.toContain(rowId);
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(
      0,
    );
  });
  it("requests only the selected Instagram receipt and refreshes the comparison", async () => {
    let checked = false;
    const data = instagramFixture();
    install((url, init) => {
      if (init?.method === "POST") {
        checked = url === `/api/analytics/brands/${brandId}/publications/${rowId}/refresh`;
        return response(data.rows[0]?.metrics);
      }
      return response(
        checked
          ? {
              ...data,
              instagramFormats: data.instagramFormats?.map((f) =>
                f.format === "reel"
                  ? {
                      ...f,
                      summary: { ...f.summary, totals: { ...f.summary.totals, views: 222 } },
                    }
                  : f,
              ),
              rows: data.rows.map((row) => ({ ...row, canRefresh: false })),
            }
          : data,
      );
    });
    render(<PublicationResults brandId={brandId} days={30} canManage onComments={vi.fn()} />);
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: en.Analytics.refresh }));
    expect(await screen.findByText("111")).toBeVisible();
    expect(screen.queryByRole("button", { name: en.Analytics.refresh })).toBeNull();
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(
      1,
    );
  });
  it.each([true, false])(
    "restricts the channel reconnect link to managers (%s), and does not invent a reusable source",
    async (canReconnect) => {
      const data = instagramFixture();
      install(() =>
        response({
          ...data,
          channels: data.channels.map((c) => ({ ...c, canCollectMetrics: false })),
          rows: data.rows.map(({ sourceId: _sourceId, ...row }) => ({
            ...row,
            canRefresh: false,
            insightsAccess: "reconnect",
          })),
        }),
      );
      render(
        <PublicationResults
          brandId={brandId}
          days={30}
          canManage
          canReconnect={canReconnect}
          onComments={vi.fn()}
        />,
      );
      await screen.findByText("Wheel demo");
      const link = screen.queryByRole("link", { name: /Connect Instagram Insights/ });
      if (canReconnect) expect(link).toHaveAttribute("href", `/en/brands/${brandId}#channels`);
      else {
        expect(link).toBeNull();
        expect(screen.getByText(/Ask an owner or admin/)).toBeVisible();
      }
      expect(screen.queryByRole("link", { name: /New brief/ })).toBeNull();
      expect(screen.queryByRole("button", { name: en.Analytics.refresh })).toBeNull();
    },
  );
  it("offers a select-and-copy fallback and clears it after filtering", async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new Error("blocked"));
    install(() => response(instagramFixture()));
    render(
      <PublicationResults brandId={brandId} days={30} canManage={false} onComments={vi.fn()} />,
    );
    await user.click(await screen.findByRole("button", { name: "Copy report" }));
    const fallback = await screen.findByRole<HTMLTextAreaElement>("textbox", {
      name: /Copy this report/,
    });
    expect(fallback.value).toContain("Views 101 (2/6)");
    expect(fallback.readOnly).toBe(true);
    await user.selectOptions(screen.getByLabelText(en.Results.channel), channelId);
    await screen.findByText("Wheel demo");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: en.Analytics.refresh })).toBeNull();
  });
});
