import { clientReviewWeekCreateSchema, clientReviewWeekRefreshSchema } from "@pubrick/shared";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@/test/render";
import { ClientReviewLink } from "./client-review-link";

const { mockApi, mockApiVoid, mockSession, mockOrganization } = vi.hoisted(() => ({
  mockApi: vi.fn(),
  mockApiVoid: vi.fn(),
  mockSession: vi.fn(),
  mockOrganization: vi.fn(),
}));

vi.mock("@/lib/api", async (original) => {
  const actual = await original<typeof import("@/lib/api")>();
  return { ...actual, api: mockApi, apiVoid: mockApiVoid };
});
vi.mock("@/lib/auth-client", () => ({
  authClient: { useSession: mockSession, useActiveOrganization: mockOrganization },
}));

const none = { status: "none", expiresAt: null, reviewedAt: null, comment: null };

beforeEach(() => {
  mockApi.mockReset();
  mockApiVoid.mockReset();
  mockSession.mockReturnValue({ data: { user: { id: "u1" } } });
  mockOrganization.mockReturnValue({
    data: { members: [{ userId: "u1", role: "owner" }] },
  });
  mockApi.mockResolvedValue(none);
});

describe("client review link control", () => {
  it("shows a capability only once to an owner and removes it on revoke", async () => {
    mockApi.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === "POST"
        ? { status: "pending", token: "secret-capability", expiresAt: "2026-09-25T12:00:00Z" }
        : none,
    );
    mockApiVoid.mockResolvedValue(undefined);
    render(<ClientReviewLink itemId="c1" revision="v1" canCreate />);
    await screen.findByText("No client review requested");
    await userEvent.setup().click(screen.getByRole("button", { name: "Create review link" }));
    expect(screen.getByTestId("client-review-link")).toHaveTextContent(
      "/en/review/secret-capability",
    );
    expect(mockApi).toHaveBeenCalledWith("/api/content/c1/client-review-link", {
      method: "POST",
      body: "{}",
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "Revoke link" }));
    await waitFor(() => expect(screen.queryByTestId("client-review-link")).not.toBeInTheDocument());
    expect(mockApiVoid).toHaveBeenCalledWith("/api/content/c1/client-review-link", {
      method: "DELETE",
    });
  });

  it("shows the decision to a member but no link management controls", async () => {
    mockOrganization.mockReturnValue({
      data: { members: [{ userId: "u1", role: "member" }] },
    });
    mockApi.mockResolvedValue({
      status: "changes_requested",
      expiresAt: "2026-09-25T12:00:00Z",
      reviewedAt: "2026-09-23T12:00:00Z",
      comment: "Correct the date",
    });
    render(<ClientReviewLink itemId="c1" revision="v1" canCreate />);
    expect(await screen.findByText("Client requested changes")).toBeInTheDocument();
    expect(screen.getByText("Correct the date")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create a new link" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Revoke link" })).not.toBeInTheDocument();
    mockApi.mockResolvedValue({
      status: "approved",
      expiresAt: "2026-09-25T12:00:00Z",
      reviewedAt: "2026-09-23T12:01:00Z",
      comment: null,
    });
    await userEvent.setup().click(screen.getByRole("button", { name: "Refresh client response" }));
    expect(await screen.findByText("Client approved this exact draft")).toBeInTheDocument();
  });

  it("does not offer a new link for a post already leaving the queue", async () => {
    render(<ClientReviewLink itemId="c1" revision="v1" canCreate={false} />);
    expect(await screen.findByText("No client review requested")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create review link" })).not.toBeInTheDocument();
  });
});

it("updates just the stale draft in place and explicitly revokes the whole week", async () => {
  const user = userEvent.setup();
  const status = {
    ...none,
    status: "stale",
    expiresAt: "2030-09-25T10:00:00Z",
    reviewDay: "2026-09-23",
  };
  mockApi.mockResolvedValueOnce(status).mockResolvedValue({ ...status, status: "pending" });
  const view = render(<ClientReviewLink itemId="c1" revision="v1" canCreate editsPending />);
  const update = await screen.findByRole("button", { name: "Update in week" });
  expect(update).toBeDisabled();
  expect(screen.queryByRole("button", { name: "Create a new link" })).toBeNull();
  expect(screen.getByRole("link", { name: /Review week/ })).toHaveAttribute(
    "href",
    "/en/content?week=2026-09-23",
  );
  view.rerender(<ClientReviewLink itemId="c1" revision="v1" canCreate />);
  await user.click(update);
  expect(mockApiVoid).toHaveBeenCalledWith("/api/content/c1/client-review-week/refresh", {
    method: "POST",
    body: "{}",
  });
  expect(await screen.findByText(/Waiting for client response/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Update in week" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Revoke week link" }));
  expect(mockApiVoid).toHaveBeenCalledWith("/api/content/c1/client-review-week", {
    method: "DELETE",
  });
  expect(await screen.findByText("Review link revoked")).toBeVisible();
});

it("offers only revocation when a changed week has already expired", async () => {
  mockApi.mockResolvedValue({
    ...none,
    status: "stale",
    reviewDay: "2020-04-06",
    expiresAt: "2020-04-01T10:00:00Z",
  });
  render(<ClientReviewLink itemId="c1" revision="v2" canCreate />);
  expect(await screen.findByRole("button", { name: "Revoke week link" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Update in week" })).toBeNull();
  expect(screen.getByText("Review link expired")).toBeVisible();
});

const itemId = "00000000-0000-4000-8000-000000000001";
it("creates and revokes a separate private PDF link for the saved revision", async () => {
  const user = userEvent.setup();
  mockApi
    .mockResolvedValueOnce(none)
    .mockResolvedValue({ status: "pending", token: "pdf-week", expiresAt: "2030-10-25T10:00:00Z" });
  render(<ClientReviewLink itemId={itemId} revision="3" canCreate linkedinDocument />);
  await user.click(await screen.findByRole("button", { name: "Create PDF review link" }));
  expect(mockApi).toHaveBeenCalledWith(
    `/api/content/${itemId}/client-review-link?linkedinDocument=true`,
    {
      cache: "no-store",
    },
  );
  expect(mockApi.mock.calls.at(-1)?.[0]).toBe(`/api/content/${itemId}/client-review-week`);
  const body = JSON.parse(mockApi.mock.calls.at(-1)?.[1].body);
  expect(clientReviewWeekCreateSchema.parse(body)).toEqual({ ...body, expiresInHours: 72 });
  expect(body.items).toEqual([
    { itemId, day: expect.any(String), linkedinDocument: true, linkedinRevision: 3 },
  ]);
  expect(await screen.findByTestId("client-review-link")).toHaveTextContent(
    "/en/review/pdf-week?week=1",
  );
  await user.click(screen.getByRole("button", { name: "Revoke week link" }));
  expect(mockApiVoid).toHaveBeenCalledWith(
    `/api/content/${itemId}/client-review-week?linkedinDocument=true`,
    { method: "DELETE" },
  );
});

it("refreshes only the PDF revision currently shown in the editor", async () => {
  const user = userEvent.setup();
  mockApi.mockResolvedValueOnce({
    ...none,
    status: "stale",
    reviewDay: "2027-01-04",
    expiresAt: "2030-10-25T10:00:00Z",
  });
  render(<ClientReviewLink itemId={itemId} revision="4" canCreate linkedinDocument />);
  await user.click(await screen.findByRole("button", { name: "Update in week" }));
  expect(mockApiVoid).toHaveBeenCalledWith(
    `/api/content/${itemId}/client-review-week/refresh?linkedinDocument=true`,
    { method: "POST", body: '{"expectedRevision":4}' },
  );
  expect(
    clientReviewWeekRefreshSchema.parse(JSON.parse(mockApiVoid.mock.calls[0]?.[1].body)),
  ).toEqual({ expectedRevision: 4 });
});
