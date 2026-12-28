import { guardedFetch } from "guarded-fetch";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LINKEDIN_API_VERSION,
  LINKEDIN_REQUEST_TIMEOUT_MS,
  linkedinPublisher,
} from "./linkedin.js";
import {
  PermanentPublishError,
  type PublisherOptions,
  TransientPublishError,
  UnknownOutcomePublishError,
} from "./types.js";

vi.mock("guarded-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("guarded-fetch")>()),
  guardedFetch: vi.fn(),
}));

const transport = vi.mocked(guardedFetch);
const application = { clientId: "fixture-client", clientSecret: "private-client-secret" };
const page = {
  accessToken: "private-access-token",
  authorUrn: "urn:li:organization:432",
  memberUrn: "urn:li:person:admin",
};
const document = {
  title: "Quarterly report",
  bytes: new TextEncoder().encode("%PDF-1.7\nSynthetic fixture\n%%EOF"),
};
const input = { text: "Results", title: "Different post title" };
const options: PublisherOptions = { linkedin: application, linkedinDocument: document };
const uploadUrl =
  "https://www.linkedin.com/dms-uploads/ABC123/ads-uploadedDocument/0?ca=vector_ads&ut=signed-upload-token";
const id = "urn:li:document:abc_Z-123";
const available = { status: "AVAILABLE", id, owner: page.authorUrn };
const postUrl = "https://api.linkedin.com/rest/posts";
const body = (value: unknown) => new Response(JSON.stringify(value));
function proof() {
  for (const value of [
    {
      active: true,
      client_id: application.clientId,
      auth_type: "3L",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      scope: "openid,profile,rw_organization_admin,w_organization_social",
    },
    { sub: "admin" },
    {
      organization: page.authorUrn,
      impersonator: page.memberUrn,
      action: { organizationContentAuthorizationAction: { actionType: "ORGANIC_SHARE_CREATE" } },
      status: { "com.linkedin.organization.Approved": {} },
    },
    { results: { "432": { id: 432, localizedName: "Studio" } } },
  ])
    transport.mockResolvedValueOnce(body(value));
}
function init(changes = {}) {
  proof();
  transport.mockResolvedValueOnce(
    body({
      value: {
        document: id,
        uploadUrl,
        uploadUrlExpiresAt: Date.now() + 60_000,
        ...changes,
      },
    }),
  );
}
function upload(...statuses: unknown[]) {
  init();
  transport.mockResolvedValueOnce(new Response(null, { status: 201 }));
  for (const status of statuses) transport.mockResolvedValueOnce(body(status));
}
function publish(changes: PublisherOptions = {}) {
  return linkedinPublisher.publish(page, input, { ...options, ...changes });
}
function noPost() {
  expect(transport.mock.calls.map(([url]) => url)).not.toContain(postUrl);
}

beforeEach(() => {
  transport.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("LinkedIn Page PDF delivery", () => {
  it("uses the reviewed title, verified owner and available document with a fresh proof and a final claim check", async () => {
    vi.useFakeTimers();
    upload(
      { ...available, status: "WAITING_UPLOAD" },
      { ...available, status: "PROCESSING" },
      { ...available, status: "PROCESSING" },
      available,
    );
    proof();
    transport.mockResolvedValueOnce(
      new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:21" } }),
    );
    const checks: number[] = [];
    const result = publish({
      beforeLinkedInCreate: async () => {
        checks.push(transport.mock.calls.length);
      },
    });
    const assertion = expect(result).resolves.toMatchObject({ externalId: "urn:li:share:21" });
    await vi.advanceTimersByTimeAsync(6_999);
    expect(transport).toHaveBeenCalledTimes(9);
    await vi.advanceTimersByTimeAsync(1);
    await assertion;
    expect(transport).toHaveBeenCalledTimes(15);
    expect(checks).toEqual([5, 14]);
    const authorization = `Bearer ${page.accessToken}`;
    const headers = expect.objectContaining({
      Authorization: authorization,
      "LinkedIn-Version": LINKEDIN_API_VERSION,
      "X-Restli-Protocol-Version": "2.0.0",
    });
    expect(transport).toHaveBeenNthCalledWith(
      5,
      "https://api.linkedin.com/rest/documents?action=initializeUpload",
      expect.objectContaining({
        method: "POST",
        headers,
        body: JSON.stringify({ initializeUploadRequest: { owner: page.authorUrn } }),
      }),
    );
    expect(transport).toHaveBeenNthCalledWith(
      6,
      uploadUrl,
      expect.objectContaining({
        method: "PUT",
        body: document.bytes,
        httpsOnly: true,
        followRedirects: false,
        allowedHosts: ["www.linkedin.com"],
        opaqueErrors: true,
        timeoutMs: LINKEDIN_REQUEST_TIMEOUT_MS,
        headers: expect.objectContaining({
          Authorization: authorization,
          "Content-Type": "application/pdf",
        }),
      }),
    );
    expect(JSON.stringify(transport.mock.calls[5]?.[1])).not.toContain(application.clientSecret);
    for (const index of [7, 8, 9, 10])
      expect(transport).toHaveBeenNthCalledWith(
        index,
        `https://api.linkedin.com/rest/documents/${encodeURIComponent(id)}`,
        expect.objectContaining({ method: "GET", headers }),
      );
    const [url, create] = transport.mock.calls[14] ?? [];
    expect(url).toBe(postUrl);
    expect(JSON.parse(String(create?.body))).toMatchObject({
      author: page.authorUrn,
      commentary: input.text,
      content: { media: { id, title: document.title } },
      lifecycleState: "PUBLISHED",
    });
    expect(transport.mock.calls.filter(([url]) => url === postUrl)).toHaveLength(1);
  });

  it("refuses a personal destination or mixed attachments before requests", async () => {
    await expect(
      linkedinPublisher.publish(
        { authorUrn: page.memberUrn, accessToken: page.accessToken },
        input,
        options,
      ),
    ).rejects.toBeInstanceOf(PermanentPublishError);
    await expect(
      linkedinPublisher.publish(
        page,
        { ...input, image: { bytes: Uint8Array.of(1), mimeType: "image/jpeg" } },
        options,
      ),
    ).rejects.toBeInstanceOf(PermanentPublishError);
    expect(transport).not.toHaveBeenCalled();
  });
  it.each([
    { title: " " },
    { title: "x".repeat(59) },
    { title: "a\0b" },
    { bytes: new Uint8Array(0) },
    { bytes: Uint8Array.of(1, 2, 3, 4, 5) },
  ])("never downgrades invalid document %j to plain text", async (changes) => {
    await expect(publish({ linkedinDocument: { ...document, ...changes } })).rejects.toBeInstanceOf(
      PermanentPublishError,
    );
    expect(transport).not.toHaveBeenCalled();
  });
  it.each([
    { uploadUrl: uploadUrl.replace("https:", "http:") },
    { uploadUrl: uploadUrl.replace("www.linkedin.com", "www.linkedin.com.attacker.invalid") },
    { uploadUrl: uploadUrl.replace("www.linkedin.com", "www.linkedin.com:8080") },
    { uploadUrl: uploadUrl.replace("www.linkedin.com", "evil@www.linkedin.com") },
    { uploadUrl: uploadUrl.replace("www.linkedin.com", "api.linkedin.com") },
    { uploadUrl: uploadUrl.replace("dms-uploads", "oauth") },
    { uploadUrl: uploadUrl.replace("ABC123", "%2fother") },
    { uploadUrl: uploadUrl.replace("ABC123", "../dms-uploads/ABC123") },
    { uploadUrl: `${uploadUrl}#fragment` },
    { uploadUrlExpiresAt: 1 },
    { document: "urn:li:image:x" },
    { document: `urn:li:document:${page.accessToken}` },
  ])("rejects unsafe upload initialization %j without forwarding a token", async (changes) => {
    init(changes);
    const error = await publish().catch((error: unknown) => error);
    expect(error).toBeInstanceOf(PermanentPublishError);
    expect(String(error)).not.toContain("signed-upload-token");
    expect(String(error)).not.toContain(page.accessToken);
    expect(transport).toHaveBeenCalledTimes(5);
    noPost();
  });
  it.each([301, 307, 403, 429, 503, 200])(
    "requires an explicit 201 upload result and never follows HTTP %i",
    async (status) => {
      init();
      transport.mockResolvedValueOnce(
        new Response("signed-upload-token", {
          status,
          headers: { location: "https://other.invalid" },
        }),
      );
      await expect(publish()).rejects.toThrow(/LinkedIn/);
      expect(transport).toHaveBeenCalledTimes(6);
      noPost();
    },
  );
  it.each([
    { status: "PROCESSING_FAILED" },
    { id: "urn:li:document:other" },
    { owner: page.memberUrn },
    { owner: undefined },
    { status: "UNRECOGNIZED" },
  ])("requires matching identity, owner and readiness %j", async (changes) => {
    upload({ ...available, ...changes });
    await expect(publish()).rejects.toBeInstanceOf(PermanentPublishError);
    expect(transport).toHaveBeenCalledTimes(7);
    noPost();
  });
  it("stops polling an unready document at the fixed pre-create budget", async () => {
    vi.useFakeTimers();
    upload(...Array(4).fill({ ...available, status: "PROCESSING" }));
    const assertion = expect(publish()).rejects.toBeInstanceOf(TransientPublishError);
    await vi.advanceTimersByTimeAsync(7_000);
    await assertion;
    expect(transport).toHaveBeenCalledTimes(10);
    noPost();
  });
  it("never transfers the reviewed bytes after losing the claim", async () => {
    init();
    const beforeLinkedInCreate = vi.fn().mockRejectedValue(new Error("lost claim"));
    await expect(publish({ beforeLinkedInCreate })).rejects.toThrow("lost claim");
    expect(transport).toHaveBeenCalledTimes(5);
    noPost();
  });
  it("does not leak a signed upload URL even if the transfer fails", async () => {
    init();
    transport.mockRejectedValueOnce(new Error(uploadUrl));
    const error = await publish().catch((error: unknown) => error);
    expect(error).toBeInstanceOf(TransientPublishError);
    expect(String(error)).not.toContain("signed-upload-token");
    noPost();
  });
  it("keeps the original PDF bytes during preflight", async () => {
    upload(available);
    proof();
    transport.mockResolvedValueOnce(
      new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:21" } }),
    );
    const copy = { ...document, bytes: document.bytes.slice() };
    const result = publish({ linkedinDocument: copy });
    copy.bytes.fill(0);
    await result;
    expect(transport.mock.calls[5]?.[1]?.body).toEqual(document.bytes);
  });
  it("never sends bytes if the upload expired during admission", async () => {
    vi.useFakeTimers();
    init();
    await expect(
      publish({
        beforeLinkedInCreate: async () => {
          vi.advanceTimersByTime(60_001);
        },
      }),
    ).rejects.toThrow();
    expect(transport).toHaveBeenCalledTimes(5);
    noPost();
  });
  it("rechecks the actual permission after processing", async () => {
    upload(available);
    transport.mockResolvedValueOnce(body({ active: false }));
    await expect(publish()).rejects.toBeInstanceOf(PermanentPublishError);
    expect(transport).toHaveBeenCalledTimes(8);
    noPost();
  });
  it("honors loss of the final delivery claim", async () => {
    upload(available);
    proof();
    const beforeLinkedInCreate = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("lost claim"));
    await expect(publish({ beforeLinkedInCreate })).rejects.toThrow("lost claim");
    noPost();
  });
  it("classifies a lost post receipt as unknown after one create", async () => {
    upload(available);
    proof();
    transport.mockRejectedValueOnce(new Error("lost response"));
    await expect(publish()).rejects.toBeInstanceOf(UnknownOutcomePublishError);
    expect(transport.mock.calls.filter(([url]) => url === postUrl)).toHaveLength(1);
  });
});
