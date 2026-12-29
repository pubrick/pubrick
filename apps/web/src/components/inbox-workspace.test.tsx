import {
  type InboxDetailDto,
  type InstagramActionDto,
  inboxReplyResolutionSchema,
  inboxReplySchema,
  instagramActionResolutionSchema,
  instagramActionSchema,
  refusalBody,
} from "@pubrick/shared";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import InboxConversationPage from "@/app/[locale]/brands/[id]/inbox/[conversationId]/page";
import { signedInOrganization, signedInSession } from "@/test/auth-client.stub";
import { navigationState } from "@/test/next-navigation.stub";
import { act, render, renderAsync, screen, waitFor, within } from "@/test/render";
import en from "../../messages/en.json";
import ru from "../../messages/ru.json";
import { InboxConversation, InboxList } from "./inbox-workspace";

function fixtureRow<T>(row: T | undefined): T {
  if (row === undefined) throw new Error("Expected populated UI fixture");
  return row;
}
const brand = "7c5d37a7-fde5-4118-a5a1-2272a3e88e4a";
const conversation = "ddc835ad-6cbf-41a1-94d1-134948608aac";
const message = "f3b28480-f9d1-4e86-b95a-201ac58582b8";
const preview = "ea2436a0-5bfa-4ad4-83ba-e39244a49258";
const receipt = "95dd99ad-9ec3-4d15-8d0b-8a49a8a9286c";
const at = "2026-10-01T12:00:00.000Z";
const detail = (): InboxDetailDto => ({
  conversation: {
    id: conversation,
    publicationId: receipt,
    postUrl: "https://t.me/pubrick_test/9",
    title: "Saved publication",
    activityRevision: 1,
    unread: true,
    resolved: false,
    lastActivityAt: at,
    collectionRevision: 1,
    collectedAt: at,
    hasOlder: false,
    latestWindowLimit: 50,
    collectionError: null,
  },
  messages: {
    rows: [
      {
        id: message,
        providerMessageId: 51,
        body: "A real short comment",
        bodyTruncated: false,
        revision: 0,
        reviewFingerprint: "a".repeat(64),
        publishedAt: at,
        editedAt: null,
      },
    ],
    nextCursor: null,
  },
  replies: [],
  accountConnected: true,
  applicationConfigured: true,
  publicationAvailable: true,
  canReply: true,
  canCollect: true,
  blockedReply: false,
});
function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}
beforeEach(() => {
  signedInSession();
});
describe("supported conversation inbox UX", () => {
  it("reviews an Inbox topic privately and retries a lost response without losing the reply", async () => {
    const current = detail();
    fixtureRow(current.messages.rows[0]).body = "Hi @studio, which clay? https://example.com/";
    const writes: unknown[] = [];
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init) => {
        if (!init?.body) return response(current);
        expect(String(url)).toBe(`/api/brands/${brand}/inbox/${conversation}/topic`);
        writes.push(JSON.parse(init.body));
        if (writes.length === 1) throw new Error("offline");
        return response({ topicId: receipt, created: false });
      }),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    await user.click(await screen.findByRole("button", { name: "Reply to this message" }));
    const reply = screen.getByRole("textbox", { name: "Your reply" });
    await user.type(reply, "In progress");
    await user.click(screen.getByRole("button", { name: "Save as topic" }));
    const title = screen.getByRole("textbox", { name: "Topic title" });
    expect(title).toHaveValue("");
    await user.type(title, "   ");
    const save = screen.getByRole("button", { name: "Save topic" });
    expect(save).toBeDisabled();
    await user.type(title, "Clay types");
    await user.click(save);
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(title).toHaveValue("   Clay types");
    await user.click(save);
    expect(await screen.findByRole("link", { name: "Open topic" })).toHaveAttribute(
      "href",
      `/en/brands/${brand}/topics?focusId=${receipt}`,
    );
    expect(screen.getByText("Already in the topic bank")).toBeVisible();
    expect(writes).toEqual(
      Array(2).fill({
        title: "Clay types",
        messageId: message,
        expectedMessageRevision: 0,
        expectedMessageFingerprint: "a".repeat(64),
      }),
    );
    expect(reply).toHaveValue("In progress");
  });
  it("forgets a locally saved Inbox topic when a reload confirms its deletion", async () => {
    const user = userEvent.setup();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init) =>
        init?.body ? response({ topicId: receipt, created: true }) : response(detail()),
      ),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    await user.click(await screen.findByRole("button", { name: "Save as topic" }));
    await user.click(screen.getByRole("button", { name: "Save topic" }));
    expect(await screen.findByRole("link", { name: "Open topic" })).toHaveFocus();
    await user.click(screen.getByRole("button", { name: en.Inbox.reload }));
    expect(await screen.findByRole("button", { name: "Save as topic" })).toBeEnabled();
    expect(screen.queryByRole("link", { name: "Open topic" })).toBeNull();
    expect(screen.queryByText("Saved to the topic bank")).toBeNull();
  });
  it("keeps the Inbox topic action off incomplete messages and links saved topics in Russian", async () => {
    const current = detail();
    const row = fixtureRow(current.messages.rows[0]);
    row.bodyTruncated = true;
    current.messages.rows.push({
      ...row,
      id: preview,
      bodyTruncated: false,
      providerMessageId: 55,
      topicId: receipt,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(current)),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />, { locale: "ru" });
    expect(await screen.findByRole("link", { name: "Открыть тему" })).toHaveAttribute(
      "href",
      `/ru/brands/${brand}/topics?focusId=${receipt}`,
    );
    expect(screen.queryByRole("button", { name: "Сохранить как тему" })).toBeNull();
  });
  it("shows bounded capability and uses server filters without local sorting", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        calls.push(String(url));
        return response({ rows: [detail().conversation], nextCursor: null });
      }),
    );
    render(<InboxList brandId={brand} />);
    expect(await screen.findByText("Saved publication")).toBeVisible();
    expect(screen.getByText(en.Inbox.scope)).toBeVisible();
    await userEvent.click(screen.getByRole("tab", { name: en.Inbox.filter.resolved }));
    await waitFor(() => expect(calls.some((url) => url.includes("filter=resolved"))).toBe(true));
    expect(screen.getByRole("link", { name: /Saved publication/ })).toHaveAttribute(
      "href",
      `/en/brands/${brand}/inbox/${conversation}?filter=resolved`,
    );
  });

  it("filters pending discussions on the server and keeps the selected platform while paging", async () => {
    const calls: string[] = [];
    const row = {
      ...detail().conversation,
      platform: "instagram_native",
      postUrl: null,
      pending: true,
      resolved: true,
      unread: false,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        calls.push(String(url));
        return response({
          rows: [row],
          nextCursor: String(url).includes("cursor=") ? null : "older+",
        });
      }),
    );
    render(<InboxList brandId={brand} />);
    const user = userEvent.setup();
    await screen.findByText("Saved publication");
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Platform" }),
      "instagram_native",
    );
    await user.click(screen.getByRole("tab", { name: "Pending" }));
    const query = "filter=pending&platform=instagram_native";
    expect(calls.at(-1)).toBe(`/api/brands/${brand}/inbox?${query}`);
    expect(
      await screen.findByRole("link", { name: /Saved publication.*Outcome pending/ }),
    ).toHaveAttribute("href", `/en/brands/${brand}/inbox/${conversation}?${query}&view=pending`);
    await user.click(screen.getByRole("button", { name: "More discussions" }));
    expect(calls.at(-1)).toBe(`/api/brands/${brand}/inbox?${query}&cursor=older%2B`);
    expect(screen.queryByText(/Connect a Telegram user account/)).toBeNull();
    expect(screen.queryByText(en.Inbox.scope)).toBeNull();
    expect(screen.getAllByText("Saved publication")).toHaveLength(1);
  });

  it("does not let a slow filter response replace the latest view", async () => {
    let finish!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) =>
        String(url).includes("filter=unread")
          ? new Promise<Response>((resolve) => {
              finish = resolve;
            })
          : response({ rows: [], nextCursor: null }),
      ),
    );
    render(<InboxList brandId={brand} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("tab", { name: "Unread" }));
    await user.click(screen.getByRole("tab", { name: "Pending" }));
    await act(async () => {
      finish(response({ rows: [detail().conversation], nextCursor: null }));
    });
    expect(screen.queryByText("Saved publication")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("tab", { name: "Open" })).toHaveAttribute("aria-selected", "true");
  });

  it("shows a read-only Instagram discussion without any Telegram reply controls", async () => {
    const current = detail();
    signedInOrganization("Inbox team", "owner");
    current.conversation.platform = "instagram_native";
    current.conversation.postUrl = null;
    current.canReply = false;
    current.accountConnected = false;
    current.canCollect = false;
    fixtureRow(current.messages.rows[0]).username = "ceramics";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(current)),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    expect(await screen.findByText("@ceramics")).toBeVisible();
    expect(screen.queryByText(en.Inbox.writeReply)).toBeNull();
    expect(screen.queryByText(en.Inbox.replyTo)).toBeNull();
    expect(screen.queryByText(en.Inbox.settings)).toBeNull();
    expect(screen.getByRole("link", { name: "Instagram settings" })).toHaveAttribute(
      "href",
      `/en/brands/${brand}#channels`,
    );
    expect(screen.getByRole("button", { name: en.Inbox.resolve })).toBeEnabled();
  });

  it("tells editors who can grant access without sending them to manager settings", async () => {
    signedInOrganization("Inbox team", "editor");
    const current = detail();
    current.conversation.platform = "instagram_native";
    current.conversation.postUrl = null;
    current.canReply = false;
    current.canCollect = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(current)),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    expect(
      await screen.findByText("Ask an owner or admin to enable Instagram comment access."),
    ).toBeVisible();
    expect(screen.queryByRole("link", { name: "Instagram settings" })).toBeNull();
  });

  it("acknowledges saved read and resolved state visibly using the viewed activity revision", async () => {
    const current = detail();
    const writes: Record<string, unknown>[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init?: RequestInit) => {
        if (init?.method === "POST") {
          const input = JSON.parse(String(init.body));
          writes.push(input);
          current.conversation.unread = false;
          if (input.action === "resolve") current.conversation.resolved = true;
          return response(current.conversation);
        }
        return response(current);
      }),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    await screen.findByText("Saved publication");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: en.Inbox.markRead }));
    await screen.findByText(en.Inbox.read);
    expect(screen.getByRole("button", { name: en.Inbox.markRead })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: en.Inbox.resolve }));
    expect(await screen.findByText(en.Inbox.resolved)).toBeVisible();
    expect(writes).toEqual([
      { action: "read", expectedActivityRevision: 1 },
      { action: "resolve", expectedActivityRevision: 1 },
    ]);
  });
  it("reviews the exact target, sender and body, then sends the complete shared-schema request", async () => {
    const writes: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init?: RequestInit) => {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          writes.push({ url: String(url), body });
          if (String(url).endsWith("/sender"))
            return response({
              id: preview,
              accountLabel: "@humanwriter",
              expiresAt: "2099-01-01T00:00:00.000Z",
            });
          return response({ id: receipt, status: "sent", externalMessageId: 991 });
        }
        return response(detail());
      }),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    await screen.findByText("Saved publication");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: en.Inbox.replyTo }));
    await user.type(screen.getByLabelText(en.Inbox.replyBody), "Reviewed answer");
    await user.click(screen.getByRole("button", { name: en.Inbox.reviewSend }));
    const dialog = await screen.findByRole("dialog", { name: en.Inbox.confirmSend });
    expect(within(dialog).getByText("Sending account: @humanwriter")).toBeVisible();
    expect(within(dialog).getByText("A real short comment")).toBeVisible();
    expect(writes.map((w) => w.url)).toEqual([`/api/brands/${brand}/inbox/sender`]);
    await user.click(within(dialog).getByRole("button", { name: en.Inbox.send }));
    await waitFor(() => expect(writes).toHaveLength(2));
    const sent = fixtureRow(writes[1]).body;
    expect(sent).toEqual({
      operationKey: expect.any(String),
      senderPreviewId: preview,
      messageId: message,
      expectedMessageRevision: 0,
      expectedMessageFingerprint: "a".repeat(64),
      body: "Reviewed answer",
    });
    expect(inboxReplySchema.parse(sent)).toEqual(sent);
    await waitFor(() => expect(screen.getByLabelText(en.Inbox.replyBody)).toHaveValue(""));
  });
  it("preserves unsent text on reload, refuses a changed message and confirms before leaving", async () => {
    let current = detail();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(current)),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    await screen.findByText("Saved publication");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: en.Inbox.replyTo }));
    await user.type(screen.getByLabelText(en.Inbox.replyBody), "Do not lose this");
    current = {
      ...current,
      messages: {
        rows: [{ ...fixtureRow(current.messages.rows[0]), revision: 1, body: "Changed comment" }],
        nextCursor: null,
      },
    };
    await user.click(screen.getByRole("button", { name: en.Inbox.reload }));
    expect(await screen.findByText(en.Inbox.reviewSelection)).toBeVisible();
    expect(screen.getByLabelText(en.Inbox.replyBody)).toHaveValue("Do not lose this");
    expect(screen.getByRole("button", { name: en.Inbox.reviewSend })).toBeDisabled();
    await user.click(screen.getByRole("link", { name: en.Inbox.backInbox }));
    expect(screen.getByRole("dialog", { name: en.Inbox.unsavedTitle })).toBeVisible();
    await user.click(screen.getByRole("button", { name: en.Inbox.keepWriting }));
    expect(screen.getByLabelText(en.Inbox.replyBody)).toHaveValue("Do not lose this");
  });
  it("does not carry selected messages or outgoing text into a different brand route", async () => {
    signedInOrganization("Inbox team", "editor");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(detail())),
    );
    const { rerender } = await renderAsync(
      <InboxConversationPage
        params={Promise.resolve({ id: brand, conversationId: conversation })}
      />,
    );
    await screen.findByText("Saved publication");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: en.Inbox.replyTo }));
    await user.type(screen.getByLabelText(en.Inbox.replyBody), "Brand-scoped text");
    const next = Promise.resolve({
      id: "58d92ee4-39f7-44cb-a69d-ec5e81c15e63",
      conversationId: conversation,
    });
    await act(async () => {
      rerender(<InboxConversationPage params={next} />);
      await next;
    });
    await screen.findByText("Saved publication");
    expect(screen.getByLabelText(en.Inbox.replyBody)).toHaveValue("");
    expect(screen.getByRole("button", { name: en.Inbox.reviewSend })).toBeDisabled();
  });
  it("keeps a known unsent reply and requires fresh sender review before a new operation", async () => {
    const sent: Record<string, unknown>[] = [];
    let previews = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init?: RequestInit) => {
        if (init?.method !== "POST") return response(detail());
        if (String(url).endsWith("/sender")) {
          previews++;
          return response({
            id: previews === 1 ? preview : "479e6e53-c2b8-4f9e-a4cd-563dc8932fd3",
            accountLabel: "@humanwriter",
            expiresAt: "2099-01-01T00:00:00.000Z",
          });
        }
        sent.push(JSON.parse(String(init.body)));
        return response({ id: receipt, status: sent.length === 1 ? "failed" : "sent" });
      }),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    await screen.findByText("Saved publication");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: en.Inbox.replyTo }));
    await user.type(screen.getByLabelText(en.Inbox.replyBody), "Keep this reviewed answer");
    await user.click(screen.getByRole("button", { name: en.Inbox.reviewSend }));
    await user.click(
      within(await screen.findByRole("dialog", { name: en.Inbox.confirmSend })).getByRole(
        "button",
        { name: en.Inbox.send },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: en.Inbox.confirmSend })).not.toBeInTheDocument(),
    );
    expect(screen.getByLabelText(en.Inbox.replyBody)).toHaveValue("Keep this reviewed answer");
    await user.click(screen.getByRole("button", { name: en.Inbox.reviewSend }));
    expect(previews).toBe(2);
    expect(sent).toHaveLength(1);
    await user.click(
      within(await screen.findByRole("dialog", { name: en.Inbox.confirmSend })).getByRole(
        "button",
        { name: en.Inbox.send },
      ),
    );
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(fixtureRow(sent[1]).operationKey).not.toBe(fixtureRow(sent[0]).operationKey);
    expect(fixtureRow(sent[1]).senderPreviewId).not.toBe(fixtureRow(sent[0]).senderPreviewId);
    expect(fixtureRow(sent[1]).body).toBe(fixtureRow(sent[0]).body);
    await waitFor(() => expect(screen.getByLabelText(en.Inbox.replyBody)).toHaveValue(""));
  });
  it("blocks unknown resend and requires inspected-provider acknowledgement with exact receipt", async () => {
    const current = detail();
    current.blockedReply = true;
    current.replies = [
      {
        id: receipt,
        messageId: message,
        body: "Original uncertain reply",
        status: "unknown",
        senderLabel: "@humanwriter",
        targetMessageBody: "Original target text",
        targetProviderMessageId: 51,
        externalMessageId: null,
        externalUrl: null,
        createdAt: at,
        finishedAt: at,
        canResolve: true,
        providerReceipts: [],
        receiptContradiction: false,
      },
    ];
    const writes: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url, init?: RequestInit) => {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body));
          writes.push({ url: String(url), body });
          if (String(url).endsWith("/sender"))
            return response({
              id: preview,
              accountLabel: "@humanwriter",
              expiresAt: "2099-01-01T00:00:00.000Z",
            });
          return response({ status: "confirmed_not_sent" });
        }
        return response(current);
      }),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    await screen.findByText("Saved publication");
    const jump = screen.getByRole("link", { name: "Go to pending reply" });
    const receipts = screen.getByRole("region", { name: en.Inbox.receipts });
    expect(jump).toHaveAttribute("href", "#reply-receipts");
    expect(receipts).toHaveAttribute("id", "reply-receipts");
    expect(receipts).toHaveTextContent("Original uncertain reply");
    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: en.Inbox.reviewSend })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: en.Inbox.settle }));
    const dialog = await screen.findByRole("dialog", { name: en.Inbox.settle });
    const no = within(dialog).getByRole("button", { name: en.Inbox.notSent });
    expect(no).toBeDisabled();
    await user.click(within(dialog).getByRole("checkbox", { name: en.Inbox.inspectedProvider }));
    await user.click(no);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toEqual({
      url: `/api/brands/${brand}/inbox/${conversation}/replies/${receipt}/resolve`,
      body: {
        senderPreviewId: preview,
        expectedStatus: "unknown",
        outcome: "not_sent",
        inspectedProvider: true,
      },
    });
    expect(inboxReplyResolutionSchema.parse(fixtureRow(writes[1]).body)).toEqual(
      fixtureRow(writes[1]).body,
    );
  });
  it("shows contradictory late acceptance and one link per recorded provider URL", async () => {
    const current = detail();
    current.replies = [
      {
        id: receipt,
        messageId: message,
        body: "Reviewed reply",
        status: "confirmed_not_sent",
        senderLabel: "@humanwriter",
        targetMessageBody: "A real short comment",
        targetProviderMessageId: 51,
        externalMessageId: 991,
        externalUrl: "https://t.me/discussion_test/991",
        createdAt: at,
        finishedAt: at,
        canResolve: false,
        receiptContradiction: true,
        providerReceipts: [
          { messageId: 991, url: "https://t.me/discussion_test/991", receivedAt: at },
        ],
      },
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => response(current)),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    await screen.findByText("Saved publication");
    expect(screen.getByRole("alert")).toHaveTextContent(en.Inbox.receiptContradiction);
    expect(screen.getAllByRole("link", { name: en.Inbox.inspectReply })).toHaveLength(1);
    expect(screen.getByRole("link", { name: en.Inbox.inspectReply })).toHaveAttribute(
      "href",
      "https://t.me/discussion_test/991",
    );
  });
  it("translates a real coded stale-sender refusal in Russian and preserves the reply", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url, init?: RequestInit) =>
        init?.method === "POST"
          ? response(refusalBody(409, "inbox_snapshot_changed", "Sender changed before send"), 409)
          : response(detail()),
      ),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />, { locale: "ru" });
    await screen.findByText("Saved publication");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: ru.Inbox.replyTo }));
    await user.type(screen.getByLabelText(ru.Inbox.replyBody), "Human draft");
    await user.click(screen.getByRole("button", { name: ru.Inbox.reviewSend }));
    expect(await screen.findByRole("alert")).toHaveTextContent(ru.Errors.inbox_snapshot_changed);
    expect(screen.getByLabelText(ru.Inbox.replyBody)).toHaveValue("Human draft");
  });
});

describe("Instagram comment actions", () => {
  function instagram() {
    const current = detail();
    current.conversation.platform = "instagram_native";
    current.conversation.postUrl = null;
    current.accountConnected = false;
    current.canReply = false;
    const comment = fixtureRow(current.messages.rows[0]);
    comment.providerMessageId = "17891828284828292";
    comment.username = "ceramics";
    comment.hidden = false;
    const access = {
      enabled: true,
      editor: true,
      canAct: true,
      generation: 7,
      senderLabel: "studio",
    };
    current.instagram = access;
    const latest: InstagramActionDto = {
      id: receipt,
      messageId: message,
      action: "reply",
      body: "Good idea!",
      status: "sent",
      senderLabel: "studio",
      createdAt: at,
      canResolve: false,
      externalId: "12345",
    };
    const writes: { url: string; body: Record<string, unknown> }[] = [];
    function open(result = () => response(latest), locale: "en" | "ru" = "en") {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url, init?: RequestInit) => {
          if (init?.method !== "POST") return response(current);
          writes.push({ url: String(url), body: JSON.parse(String(init.body)) });
          return result();
        }),
      );
      render(<InboxConversation brandId={brand} conversationId={conversation} />, { locale });
      return userEvent.setup();
    }
    return { current, comment, access, latest, writes, open };
  }
  const endpoint = `/api/brands/${brand}/inbox/${conversation}/instagram-actions`;
  const expected = {
    operationKey: expect.any(String),
    messageId: message,
    expectedMessageRevision: 0,
    expectedMessageFingerprint: "a".repeat(64),
    expectedGeneration: 7,
  };
  it("reviews the exact account, target and trimmed public reply and shows its receipt once", async () => {
    const { open, writes } = instagram();
    const user = open();
    await screen.findByText("@ceramics");
    expect(screen.queryByText(en.Inbox.instagramReadOnly)).toBeNull();
    expect(screen.queryByText(en.Inbox.senderHint)).toBeNull();
    await user.click(screen.getByRole("button", { name: "Reply" }));
    const input = screen.getByLabelText(en.Inbox.replyBody);
    expect(input).toHaveAttribute("maxlength", "1000");
    const review = screen.getByRole("button", { name: en.Inbox.reviewSend });
    expect(review).toBeDisabled();
    await user.type(input, "  Good idea!  ");
    await user.click(review);
    const dialog = within(screen.getByRole("dialog", { name: en.Inbox.confirmSend }));
    expect(dialog.getByText(/@studio/)).toBeVisible();
    expect(dialog.getByText(/@ceramics/)).toBeVisible();
    expect(dialog.getByText("A real short comment")).toBeVisible();
    expect(dialog.getByText("Good idea!")).toBeVisible();
    expect(writes).toEqual([]);
    await user.dblClick(dialog.getByRole("button", { name: en.Inbox.send }));
    expect(await screen.findByText(en.Inbox.instagramStatus.sent)).toBeVisible();
    expect(screen.getByText("Good idea!")).toBeVisible();
    expect(screen.queryByDisplayValue("  Good idea!  ")).toBeNull();
    expect(writes).toEqual([
      { url: endpoint, body: { ...expected, action: "reply", body: "Good idea!" } },
    ]);
    const sent = fixtureRow(writes[0]).body;
    expect(instagramActionSchema.parse(sent)).toEqual(sent);
  });

  it.each(["hide", "show"] as const)("confirms %s with no reply text", async (action) => {
    const { comment, latest, open, writes } = instagram();
    comment.hidden = action === "show";
    latest.action = action;
    latest.body = null;
    const user = open();
    const name = action === "hide" ? "Hide" : "Show";
    await screen.findByText("@ceramics");
    if (comment.hidden) expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    await user.click(screen.getByRole("button", { name }));
    const dialog = within(screen.getByRole("dialog", { name: `${name} this comment?` }));
    expect(dialog.getByText(/@studio/)).toBeVisible();
    expect(dialog.getByText("A real short comment")).toBeVisible();
    expect(writes).toEqual([]);
    await user.click(dialog.getByRole("button", { name }));
    expect(await screen.findByText(en.Inbox.instagramStatus.sent)).toBeVisible();
    expect(writes).toEqual([{ url: endpoint, body: { ...expected, action } }]);
    const sent = fixtureRow(writes[0]).body;
    expect(instagramActionSchema.parse(sent)).toEqual(sent);
  });

  it("offers the inverse action only after reloading the saved visibility and revision", async () => {
    const { open, comment, latest, writes } = instagram();
    const user = open(() => {
      const hiding = comment.hidden === false;
      comment.hidden = hiding;
      comment.revision++;
      comment.instagramAction = {
        ...latest,
        id: hiding ? receipt : preview,
        action: hiding ? "hide" : "show",
        body: null,
      };
      return response(comment.instagramAction);
    });
    for (const name of ["Hide", "Show"]) {
      await user.click(await screen.findByRole("button", { name }));
      await user.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
    }
    expect(await screen.findByRole("button", { name: "Reply" })).toBeEnabled();
    expect(writes.map((item) => item.body.expectedMessageRevision)).toEqual([0, 1]);
    expect(fixtureRow(writes[1]).body.operationKey).not.toEqual(
      fixtureRow(writes[0]).body.operationKey,
    );
  });

  it("never resends after a lost response and guards the recovered draft against a duplicate", async () => {
    const { open, comment, latest, writes } = instagram();
    const user = open(() => {
      comment.instagramAction = latest;
      comment.revision++;
      throw new TypeError("response lost");
    });
    await user.click(await screen.findByRole("button", { name: "Reply" }));
    await user.type(screen.getByLabelText(en.Inbox.replyBody), "Good idea!");
    await user.click(screen.getByRole("button", { name: en.Inbox.reviewSend }));
    await user.click(screen.getByRole("button", { name: en.Inbox.send }));
    expect(await screen.findByRole("alert")).toHaveTextContent(en.Inbox.instagramError);
    expect(screen.getByRole("button", { name: en.Inbox.reviewSend })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: en.Inbox.reload }));
    expect(await screen.findByText(en.Inbox.instagramStatus.sent)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Reply" }));
    expect(screen.getByText(en.Inbox.instagramRepeat)).toBeVisible();
    expect(screen.getByRole("button", { name: en.Inbox.reviewSend })).toBeDisabled();
    expect(writes).toHaveLength(1);
  });

  it("asks before discarding a draft and never moves it onto another comment", async () => {
    const { open, current, comment, writes } = instagram();
    current.messages.rows.push({ ...comment, id: preview, body: "Other comment" });
    const user = open();
    const [first, second] = await screen.findAllByRole("button", { name: "Reply" });
    await user.click(fixtureRow(first));
    await user.type(screen.getByLabelText(en.Inbox.replyBody), "Keep this");
    expect(second).toBeDisabled();
    await user.click(screen.getByRole("button", { name: en.Inbox.instagramDiscard }));
    const dialog = within(screen.getByRole("dialog"));
    await user.click(dialog.getByRole("button", { name: en.Inbox.keepWriting }));
    expect(screen.getByLabelText(en.Inbox.replyBody)).toHaveValue("Keep this");
    expect(writes).toHaveLength(0);
  });

  it("keeps a coded Instagram access denial on HTTP 403", async () => {
    const { open } = instagram();
    const user = open(
      () => response(refusalBody(403, "inbox_instagram_access", "Access denied"), 403),
      "ru",
    );
    const name = ru.Inbox.instagramAction.hide;
    await user.click(await screen.findByRole("button", { name }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name }));
    expect(await screen.findByRole("alert")).toHaveTextContent(ru.Errors.inbox_instagram_access);
  });

  it("shows a late reply ID even when a person marked the reply absent", async () => {
    const { open, comment, latest } = instagram();
    comment.instagramAction = { ...latest, status: "confirmed_not_sent" };
    const user = open();
    expect(await screen.findByText(en.Inbox.instagramStatus.confirmed_not_sent)).toBeVisible();
    expect(screen.getByText(/12345/)).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent(en.Inbox.instagramContradiction);
    await user.click(screen.getByRole("button", { name: "Reply" }));
    await user.type(screen.getByLabelText(en.Inbox.replyBody), "Good idea!");
    expect(screen.getByRole("button", { name: en.Inbox.reviewSend })).toBeDisabled();
  });

  it("requires a fresh collection when visibility is missing and blocks shortened targets", async () => {
    const { comment, current, open } = instagram();
    current.messages.rows.push({ ...comment, id: preview, bodyTruncated: true });
    comment.hidden = null;
    open();
    expect(await screen.findByText(en.Inbox.instagramCollectVisibility)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hide" })).toBeNull();
  });

  it("opens only pending Instagram comments, retains the return view and handles an empty refresh", async () => {
    const { current, comment, latest } = instagram();
    navigationState.searchParams = new URLSearchParams(
      "filter=pending&platform=instagram_native&view=pending&returnTo=https://example.com",
    );
    comment.instagramAction = { ...latest, status: "unknown", canResolve: true, externalId: null };
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        calls.push(String(url));
        return response(current);
      }),
    );
    render(<InboxConversation brandId={brand} conversationId={conversation} />);
    await screen.findByText("@ceramics");
    expect(calls).toEqual([`/api/brands/${brand}/inbox/${conversation}?view=pending`]);
    expect(screen.getByRole("link", { name: "Back to inbox" })).toHaveAttribute(
      "href",
      `/en/brands/${brand}/inbox?filter=pending&platform=instagram_native`,
    );
    expect(screen.queryByRole("button", { name: en.Inbox.resolve })).toBeNull();
    expect(screen.getByRole("button", { name: "Review outcome" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Save as topic" })).toBeNull();
    current.messages.rows = [];
    await userEvent.click(screen.getByRole("button", { name: en.Inbox.reload }));
    expect(await screen.findByText("No pending outcomes remain in this discussion.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Show all comments" })).toHaveAttribute(
      "href",
      `/en/brands/${brand}/inbox/${conversation}?filter=pending&platform=instagram_native`,
    );
  });
  it("isolates pending pagination when the full discussion opens before the page returns", async () => {
    const { current, comment, latest } = instagram();
    navigationState.searchParams = new URLSearchParams("view=pending");
    const pending = {
      ...comment,
      instagramAction: { ...latest, status: "unknown", canResolve: true, externalId: null },
    };
    current.messages.nextCursor = "full-2";
    let finish!: (value: Response) => void;
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url) => {
        calls.push(String(url));
        if (String(url).includes("cursor=pending-2"))
          return new Promise<Response>((resolve) => {
            finish = resolve;
          });
        if (String(url).includes("cursor=full-2")) return response({ rows: [], nextCursor: null });
        return response(
          String(url).includes("view=pending")
            ? { ...current, messages: { rows: [pending], nextCursor: "pending-2" } }
            : current,
        );
      }),
    );
    const discussion = () => <InboxConversation brandId={brand} conversationId={conversation} />;
    const { rerender } = render(discussion());
    const more = () => screen.findByRole("button", { name: en.Inbox.moreMessages });
    await userEvent.click(await more());
    expect(calls.at(-1)).toContain("/messages?view=pending&cursor=pending-2");
    navigationState.searchParams = new URLSearchParams();
    rerender(discussion());
    await screen.findByRole("button", { name: "Reply" });
    await act(async () => {
      finish(
        response({ rows: [{ ...pending, id: preview, body: "Delayed page" }], nextCursor: null }),
      );
    });
    expect(screen.queryByText("Delayed page")).toBeNull();
    await userEvent.click(await more());
    expect(calls.at(-1)).toContain("/messages?cursor=full-2");
  });

  it("keeps a disconnected receipt available and requires inspection before recording an outcome", async () => {
    const { access, latest, comment, open, writes } = instagram();
    access.canAct = access.enabled = false;
    comment.instagramAction = { ...latest, status: "unknown", canResolve: true, externalId: null };
    const user = open(() =>
      response({ ...latest, status: "confirmed_not_sent", externalId: null }),
    );
    expect(await screen.findByText(en.Inbox.instagramReadOnly)).toBeVisible();
    expect(screen.getByText(en.Inbox.instagramStatus.unknown)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Review outcome" }));
    const dialog = within(screen.getByRole("dialog"));
    expect(dialog.getByText(/@studio/)).toBeVisible();
    expect(dialog.getByText("Good idea!")).toBeVisible();
    const no = dialog.getByRole("button", { name: "Not applied" });
    expect(no).toBeDisabled();
    expect(dialog.getByRole("button", { name: "Applied" })).toBeDisabled();
    await user.click(
      dialog.getByRole("checkbox", { name: "I checked this comment in Instagram." }),
    );
    await user.click(no);
    expect(await screen.findByText(en.Inbox.instagramStatus.confirmed_not_sent)).toBeVisible();
    expect(writes).toEqual([
      {
        url: `${endpoint}/${receipt}/resolve`,
        body: { outcome: "not_sent", inspectedProvider: true },
      },
    ]);
    const sent = fixtureRow(writes[0]).body;
    expect(instagramActionResolutionSchema.parse(sent)).toEqual(sent);
  });

  it("blocks new writes on an uncertain target and hides recovery from non-editors", async () => {
    const { access, latest, comment, open } = instagram();
    comment.instagramAction = { ...latest, status: "unknown", canResolve: true, externalId: null };
    const user = open();
    expect(await screen.findByText(en.Inbox.instagramStatus.unknown)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Reply" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Hide" })).toBeNull();
    access.canAct = access.editor = false;
    await user.click(screen.getByRole("button", { name: en.Inbox.reload }));
    await screen.findByText(en.Inbox.instagramReadOnly);
    expect(screen.queryByRole("button", { name: "Review outcome" })).toBeNull();
  });

  it("keeps drafts through a changed generation and asks before leaving", async () => {
    const { access, open } = instagram();
    const user = open();
    await screen.findByText("@ceramics");
    await user.click(screen.getByRole("button", { name: "Reply" }));
    await user.type(screen.getByLabelText(en.Inbox.replyBody), "Keep this");
    access.generation++;
    await user.click(screen.getByRole("button", { name: en.Inbox.reload }));
    expect(await screen.findByText(en.Inbox.reviewSelection)).toBeVisible();
    expect(screen.getByRole("button", { name: en.Inbox.reviewSend })).toBeDisabled();
    await user.click(screen.getByRole("link", { name: en.Inbox.backInbox }));
    await user.click(screen.getByRole("button", { name: en.Inbox.keepWriting }));
    expect(screen.getByLabelText(en.Inbox.replyBody)).toHaveValue("Keep this");
  });

  it.each(["inbox_instagram_pending", "inbox_instagram_disabled"] as const)(
    "localizes %s, keeps the draft and prevents an immediate repeat",
    async (code) => {
      const { open, writes } = instagram();
      const user = open(() => response(refusalBody(409, code, "Refused"), 409), "ru");
      await screen.findByText("@ceramics");
      await user.click(screen.getByRole("button", { name: ru.Inbox.instagramAction.reply }));
      await user.type(screen.getByLabelText(ru.Inbox.replyBody), "Keep this");
      await user.click(screen.getByRole("button", { name: ru.Inbox.reviewSend }));
      await user.click(screen.getByRole("button", { name: ru.Inbox.send }));
      expect(await screen.findByRole("alert")).toHaveTextContent(ru.Errors[code]);
      expect(screen.getByLabelText(ru.Inbox.replyBody)).toHaveValue("Keep this");
      expect(screen.getByRole("button", { name: ru.Inbox.reviewSend })).toBeDisabled();
      expect(writes).toHaveLength(1);
    },
  );
});
