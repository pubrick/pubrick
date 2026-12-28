import { LINKEDIN_PAGE_SCOPES, linkedinOrganizationIdSchema } from "@pubrick/shared";
import {
  GuardedFetchErrorCode,
  guardedFetch,
  isGuardedFetchError,
  readBodyAsJson,
  readBodyAsText,
} from "guarded-fetch";
import { z } from "zod";
import { documentStatusSchema, reviewedPdf, uploadSchema } from "./linkedin-document.js";
import {
  AcceptedPublicationError,
  PermanentPublishError,
  PlatformRejectionError,
  type Publisher,
  type PublisherOptions,
  type PublishResult,
  TransientPublishError,
  UnknownOutcomePublishError,
  type VerifyResult,
} from "./types.js";

export const LINKEDIN_REQUEST_TIMEOUT_MS = 30_000;
export const LINKEDIN_API_VERSION = "202609";
const MAX_RESPONSE_BYTES = 256_000;
const MAX_TEXT_LENGTH = 3000;
const API_ORIGIN = "https://api.linkedin.com";
const INTROSPECT_URL = "https://www.linkedin.com/oauth/v2/introspectToken";
const USERINFO_URL = `${API_ORIGIN}/v2/userinfo`;
const POSTS_URL = `${API_ORIGIN}/rest/posts`;
const PERSON_URN = /^urn:li:person:[A-Za-z0-9_-]{1,200}$/;
const ORGANIZATION_URN = /^urn:li:organization:([1-9][0-9]{0,30})$/;
const POST_URN = /^urn:li:(?:share|ugcPost):[1-9]\d{0,30}$/;
const credentialsSchema = z
  .object({
    accessToken: z
      .string()
      .min(1)
      .max(8192)
      .regex(/^[\x21-\x7e]+$/),
    authorUrn: z.union([z.string().regex(PERSON_URN), z.string().regex(ORGANIZATION_URN)]),
    memberUrn: z.string().regex(PERSON_URN).optional(),
    // OAuth lifecycle metadata remains scalar in the encrypted credential bag.
    // Neither field is proof of a current grant: only the provider's inspector is.
    scopes: z.string().max(2048).optional(),
    expiresAt: z.string().max(100).optional(),
  })
  .refine((value) => ORGANIZATION_URN.test(value.authorUrn) === (value.memberUrn !== undefined), {
    message: "Only a LinkedIn Page needs a separately bound member",
  });
type LinkedInCredentials = z.infer<typeof credentialsSchema>;
const applicationSchema = z.object({
  clientId: z.string().min(1).max(200),
  clientSecret: z
    .string()
    .min(1)
    .max(8192)
    .refine((value) => value.trim().length > 0),
});
type LinkedInApplication = z.infer<typeof applicationSchema>;
const introspectionSchema = z.object({
  active: z.boolean(),
  client_id: z.string().min(1).optional(),
  status: z.enum(["active", "revoked", "expired"]).optional(),
  auth_type: z.enum(["3L", "2L", "Enterprise_User"]).optional(),
  expires_at: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  scope: z.string().optional(),
});
const identitySchema = z.object({
  sub: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
  name: z.string().min(1).max(300).optional(),
});
const rejectionSchema = z.object({
  status: z.number().int().min(400).max(599),
  serviceErrorCode: z.number().int(),
  message: z.string().min(1),
});
type Phase = "preflight" | "publish";
type Proof = { expiresAt: number; account: string };

function credentialsAndApplication(
  credentials: LinkedInCredentials,
  options?: PublisherOptions,
): { credentials: LinkedInCredentials; application: LinkedInApplication } {
  const parsed = credentialsSchema.safeParse(credentials);
  if (!parsed.success)
    throw new PermanentPublishError("LinkedIn requires a valid token and a bound author");
  const application = applicationSchema.safeParse(options?.linkedin);
  if (!application.success)
    throw new PermanentPublishError(
      "LinkedIn verification requires the server application's client ID and secret",
    );
  if (options?.baseUrl && options.baseUrl !== API_ORIGIN && options.baseUrl !== `${API_ORIGIN}/`)
    throw new PermanentPublishError("LinkedIn API requests must use the official endpoint");
  return { credentials: parsed.data, application: application.data };
}

const BEFORE_SEND_CODES = new Set<string>([
  GuardedFetchErrorCode.INVALID_URL,
  GuardedFetchErrorCode.PROTOCOL_NOT_ALLOWED,
  GuardedFetchErrorCode.HOST_NOT_ALLOWED,
  GuardedFetchErrorCode.HOSTNAME_UNSAFE,
]);
const CONNECT_PHASE_CODES = new Set([
  "ECONNREFUSED",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_CONNECT_TIMEOUT",
]);
function connectFailed(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current && depth < 5; depth++) {
    const code = String((current as { code?: unknown }).code ?? "");
    if (current instanceof AggregateError) return false;
    if (CONNECT_PHASE_CODES.has(code)) return true;
    // Do not let an earlier connection refusal override a current timeout/socket loss.
    if (code && code !== GuardedFetchErrorCode.NETWORK_ERROR) return false;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

async function request(
  url: string,
  phase: Phase,
  headers: Record<string, string>,
  body: string | URLSearchParams | Uint8Array<ArrayBuffer> | undefined,
  options?: PublisherOptions,
): Promise<{ response: Response; deadlineAt: number }> {
  const deadlineAt = Date.now() + LINKEDIN_REQUEST_TIMEOUT_MS;
  let response: Response;
  try {
    response = await guardedFetch(url, {
      method: body === undefined ? "GET" : body instanceof Uint8Array ? "PUT" : "POST",
      headers: { Accept: "application/json", ...headers },
      body,
      httpsOnly: true,
      allowedHosts: [new URL(url).hostname],
      followRedirects: false,
      timeoutMs: LINKEDIN_REQUEST_TIMEOUT_MS,
      opaqueErrors: true,
      ...(options?.fetchImpl ? { fetch: options.fetchImpl } : {}),
    });
  } catch (error) {
    if (isGuardedFetchError(error) && BEFORE_SEND_CODES.has(error.code))
      throw new PermanentPublishError(
        "LinkedIn could not be reached through a safe public endpoint",
      );
    if (phase === "preflight" || connectFailed(error))
      throw new TransientPublishError(
        "LinkedIn verification or connection did not complete before publishing",
      );
    throw new UnknownOutcomePublishError("LinkedIn post outcome is unknown");
  }
  if (response.status >= 300 && response.status < 400) {
    void response.body?.cancel().catch(() => undefined);
    if (phase === "preflight")
      throw new TransientPublishError(
        "LinkedIn redirected verification; publishing was not attempted",
        response.status,
      );
    throw new UnknownOutcomePublishError(
      "LinkedIn redirected the create request; inspect the destination before retrying",
      response.status,
    );
  }
  return { response, deadlineAt };
}

async function verificationBody(
  response: Response,
  deadlineAt: number,
  document = false,
): Promise<unknown> {
  if (!response.ok) {
    // Until Posts create, even an interrupted upload cannot have created a post.
    void response.body?.cancel().catch(() => undefined);
    if (document) rejectDocumentResponse(response.status);
    if (response.status >= 400 && response.status < 500 && response.status !== 429)
      throw new PermanentPublishError(
        `LinkedIn could not verify the token with this application (HTTP ${response.status})`,
        response.status,
      );
    throw new TransientPublishError(
      `LinkedIn verification is temporarily unavailable (HTTP ${response.status})`,
      response.status,
    );
  }
  try {
    return await readBodyAsJson(response, {
      maxResponseBytes: MAX_RESPONSE_BYTES,
      deadlineAt,
      opaqueErrors: true,
    });
  } catch {
    throw new TransientPublishError(
      "LinkedIn returned unusable verification data",
      response.status,
    );
  }
}

function echoesSecret(
  value: string,
  credentials: LinkedInCredentials,
  application: LinkedInApplication,
): boolean {
  return value.includes(credentials.accessToken) || value.includes(application.clientSecret);
}

// LinkedIn documents both the Rest.li union field and its type name in
// authorization responses. Accept only the organic post action and an unambiguous grant.
const organicShare = z.object({ actionType: z.literal("ORGANIC_SHARE_CREATE") });
const pagePermissionSchema = z.object({
  organization: z.string(),
  impersonator: z.string(),
  action: z.union([
    z.strictObject({ organizationContentAuthorizationAction: organicShare }),
    z.strictObject({ OrganizationContentAuthorizationAction: organicShare }),
    z.strictObject({ OrganizationContentAuthorizationActionType: organicShare }),
  ]),
  status: z.strictObject({ "com.linkedin.organization.Approved": z.object({}) }),
});
const pageLookupSchema = z.object({
  results: z.record(
    linkedinOrganizationIdSchema,
    z.object({
      id: z.union([linkedinOrganizationIdSchema, z.number().int().positive().transform(String)]),
      localizedName: z.string().trim().min(1).max(300),
    }),
  ),
});

async function pageName(
  organizationId: string,
  memberUrn: string,
  credentials: LinkedInCredentials,
  application: LinkedInApplication,
  options?: PublisherOptions,
): Promise<string> {
  const read = async (path: string) => {
    const { response, deadlineAt } = await request(
      `${API_ORIGIN}/rest/${path}`,
      "preflight",
      {
        Authorization: `Bearer ${credentials.accessToken}`,
        "LinkedIn-Version": LINKEDIN_API_VERSION,
        "X-Restli-Protocol-Version": "2.0.0",
      },
      undefined,
      options,
    );
    return verificationBody(response, deadlineAt);
  };
  // Ask for the exact permission. A role label alone cannot prove organic-post access.
  const key = `(impersonator:${encodeURIComponent(memberUrn)},organization:${encodeURIComponent(credentials.authorUrn)},action:(organizationContentAuthorizationAction:(actionType:ORGANIC_SHARE_CREATE)))`;
  const permission = pagePermissionSchema.safeParse(
    await read(`organizationAuthorizations/${key}`),
  );
  if (
    !permission.success ||
    permission.data.organization !== credentials.authorUrn ||
    permission.data.impersonator !== memberUrn
  )
    throw new PermanentPublishError("LinkedIn did not confirm permission to post as this Page");
  // The full organizations endpoint requires super-admin access. Public fields
  // from organizationsLookup also work for a Page's authorized content admins.
  const lookup = pageLookupSchema.safeParse(
    await read(`organizationsLookup?ids=List(${organizationId})`),
  );
  const page = lookup.success && lookup.data.results[organizationId];
  if (
    !page ||
    page.id !== organizationId ||
    echoesSecret(page.localizedName, credentials, application)
  )
    throw new PermanentPublishError("LinkedIn did not confirm the selected Page identity");
  return page.localizedName;
}

async function publishingProof(
  credentials: LinkedInCredentials,
  application: LinkedInApplication,
  options?: PublisherOptions,
): Promise<Proof> {
  // LinkedIn's proprietary comma scopes/expires_at/auth_type are not RFC7662's exp fields.
  // Validate provider semantics here; OAuth state/code exchange belongs to the server's OAuth library.
  const inspected = await request(
    INTROSPECT_URL,
    "preflight",
    { "Content-Type": "application/x-www-form-urlencoded" },
    new URLSearchParams({
      client_id: application.clientId,
      client_secret: application.clientSecret,
      token: credentials.accessToken,
    }),
    options,
  );
  const token = introspectionSchema.safeParse(
    await verificationBody(inspected.response, inspected.deadlineAt),
  );
  if (!token.success)
    throw new TransientPublishError("LinkedIn did not provide usable token permissions");
  if (!token.data.active || token.data.status === "expired" || token.data.status === "revoked")
    throw new PermanentPublishError(
      "LinkedIn access token is inactive, expired, or belongs to another application",
    );
  if (token.data.client_id !== undefined && token.data.client_id !== application.clientId)
    throw new PermanentPublishError("LinkedIn token belongs to another application");
  if (token.data.auth_type !== undefined && token.data.auth_type !== "3L")
    throw new PermanentPublishError("LinkedIn publishing requires a member OAuth token");
  if (
    token.data.client_id === undefined ||
    token.data.auth_type === undefined ||
    token.data.expires_at === undefined ||
    token.data.scope === undefined
  )
    throw new TransientPublishError(
      "LinkedIn did not confirm the application's member publishing grant and expiry",
    );
  if (token.data.expires_at <= Date.now() / 1000)
    throw new PermanentPublishError("LinkedIn access token has expired; reconnect the account");
  const scopes = new Set(
    token.data.scope
      .split(",")
      .map((scope) => scope.trim())
      .filter(Boolean),
  );
  const organizationId = credentials.authorUrn.match(ORGANIZATION_URN)?.[1];
  if (organizationId && !LINKEDIN_PAGE_SCOPES.every((scope) => scopes.has(scope)))
    throw new PermanentPublishError(
      "LinkedIn token does not grant Page publishing and verification access",
    );
  if (!organizationId && !scopes.has("w_member_social"))
    throw new PermanentPublishError(
      "LinkedIn token does not grant w_member_social publishing permission",
    );
  if (!scopes.has("openid") || !scopes.has("profile"))
    throw new PermanentPublishError(
      "LinkedIn needs openid and profile permissions to confirm the personal author",
    );
  const identified = await request(
    USERINFO_URL,
    "preflight",
    { Authorization: `Bearer ${credentials.accessToken}` },
    undefined,
    options,
  );
  const identity = identitySchema.safeParse(
    await verificationBody(identified.response, identified.deadlineAt),
  );
  if (!identity.success)
    throw new TransientPublishError("LinkedIn did not provide usable member identity data");
  const memberUrn = `urn:li:person:${identity.data.sub}`;
  if (memberUrn !== (credentials.memberUrn ?? credentials.authorUrn))
    throw new PermanentPublishError("LinkedIn token does not belong to the connected member");
  const account = organizationId
    ? await pageName(organizationId, memberUrn, credentials, application, options)
    : identity.data.name && !echoesSecret(identity.data.name, credentials, application)
      ? identity.data.name
      : credentials.authorUrn;
  if (token.data.expires_at <= Date.now() / 1000)
    throw new PermanentPublishError(
      "LinkedIn access token expired during verification; reconnect the account",
    );
  return {
    expiresAt: token.data.expires_at,
    account,
  };
}

function rejectDocumentResponse(status: number): never {
  const message = `LinkedIn could not prepare the PDF (HTTP ${status})`;
  if (status === 429 || status >= 500) throw new TransientPublishError(message, status);
  throw new PermanentPublishError(message, status);
}

async function prepareDocument(
  pdf: ReturnType<typeof reviewedPdf>,
  credentials: LinkedInCredentials,
  application: LinkedInApplication,
  expiresAt: number,
  options?: PublisherOptions,
) {
  const headers = {
    Authorization: `Bearer ${credentials.accessToken}`,
    "LinkedIn-Version": LINKEDIN_API_VERSION,
    "X-Restli-Protocol-Version": "2.0.0",
  };
  const documents = `${API_ORIGIN}/rest/documents`;
  const init = await request(
    `${documents}?action=initializeUpload`,
    "preflight",
    { ...headers, "Content-Type": "application/json" },
    JSON.stringify({ initializeUploadRequest: { owner: credentials.authorUrn } }),
    options,
  );
  const parsed = uploadSchema.safeParse(
    await verificationBody(init.response, init.deadlineAt, true),
  );
  if (
    !parsed.success ||
    echoesSecret(parsed.data.value.document, credentials, application) ||
    echoesSecret(parsed.data.value.uploadUrl, credentials, application)
  )
    throw new PermanentPublishError("LinkedIn did not provide a valid document upload destination");
  const { uploadUrl, uploadUrlExpiresAt, document } = parsed.data.value;
  await options?.beforeLinkedInCreate?.();
  if (Date.now() >= uploadUrlExpiresAt || Date.now() / 1000 >= expiresAt)
    throw new PermanentPublishError("LinkedIn authorization or upload expired before the transfer");

  const uploaded = await request(
    uploadUrl,
    "preflight",
    { Authorization: headers.Authorization, "Content-Type": "application/pdf" },
    pdf.bytes,
    options,
  );
  void uploaded.response.body?.cancel().catch(() => undefined);
  if (uploaded.response.status !== 201) rejectDocumentResponse(uploaded.response.status);

  // The Documents API is asynchronous. Only pending statuses advance to the
  // next read. The worker reserves four requests and seven seconds of waits.
  for (const delay of [0, 1000, 2000, 4000]) {
    if (delay) await new Promise<void>((resolve) => setTimeout(resolve, delay));
    if (Date.now() / 1000 >= expiresAt)
      throw new PermanentPublishError("LinkedIn access token expired during document processing");
    const result = await request(
      `${documents}/${encodeURIComponent(document)}`,
      "preflight",
      headers,
      undefined,
      options,
    );
    const status = documentStatusSchema.safeParse(
      await verificationBody(result.response, result.deadlineAt, true),
    );
    if (
      !status.success ||
      status.data.id !== document ||
      status.data.owner !== credentials.authorUrn
    )
      throw new PermanentPublishError("LinkedIn did not confirm the uploaded PDF and its Page");
    if (status.data.status === "PROCESSING_FAILED")
      throw new PermanentPublishError("LinkedIn could not process the uploaded PDF");
    if (status.data.status === "AVAILABLE") return { media: { id: document, title: pdf.title } };
  }
  throw new TransientPublishError("The LinkedIn PDF is still processing. No post was created.");
}

/** Escape the provider's documented little-text reserved alphabet once before JSON serialization. */
function plainCommentary(text: string): string {
  return text.replace(/[\\|{}@[\]()<>#*_~]/g, (character) => `\\${character}`);
}

function postReceipt(
  response: Response,
  credentials: LinkedInCredentials,
  application: LinkedInApplication,
): PublishResult | null {
  const id = response.headers.get("x-restli-id");
  if (!id || !POST_URN.test(id) || echoesSecret(id, credentials, application)) return null;
  return { externalId: id, externalUrl: `https://www.linkedin.com/feed/update/${id}/` };
}

async function publicationResult(
  response: Response,
  deadlineAt: number,
  credentials: LinkedInCredentials,
  application: LinkedInApplication,
): Promise<PublishResult> {
  if (response.ok) {
    const receipt = postReceipt(response, credentials, application);
    if (!receipt) {
      void response.body?.cancel().catch(() => undefined);
      throw new UnknownOutcomePublishError(
        "LinkedIn did not return a usable x-restli-id receipt; inspect the destination before retrying",
        response.status,
      );
    }
    if (response.status !== 201) {
      void response.body?.cancel().catch(() => undefined);
      throw new AcceptedPublicationError(
        "LinkedIn accepted a post without confirming creation; inspect the destination before retrying",
        receipt,
        response.status,
      );
    }
    let body: string;
    try {
      body = await readBodyAsText(response, {
        maxResponseBytes: MAX_RESPONSE_BYTES,
        deadlineAt,
        opaqueErrors: true,
      });
    } catch {
      throw new AcceptedPublicationError(
        "LinkedIn returned a post ID but publication could not be confirmed; inspect the destination before retrying",
        receipt,
        response.status,
      );
    }
    // Empty bodies with a 201 and x-restli-id are the documented Posts receipt.
    if (!body.trim()) return receipt;
    let raw: unknown;
    try {
      raw = JSON.parse(body);
    } catch {
      throw new AcceptedPublicationError(
        "LinkedIn returned a post ID with an unreadable publication response; inspect the destination before retrying",
        receipt,
        response.status,
      );
    }
    const reported = z.object({ lifecycleState: z.string() }).safeParse(raw);
    if (reported.success && reported.data.lifecycleState === "PUBLISHED") return receipt;
    const state =
      reported.success &&
      ["DRAFT", "PUBLISH_REQUESTED", "PUBLISH_FAILED"].includes(reported.data.lifecycleState)
        ? ` (${reported.data.lifecycleState})`
        : "";
    throw new AcceptedPublicationError(
      `LinkedIn accepted the post but did not confirm publication${state}; inspect the destination before retrying`,
      receipt,
      response.status,
    );
  }
  let raw: unknown;
  try {
    raw = await readBodyAsJson(response, {
      maxResponseBytes: MAX_RESPONSE_BYTES,
      deadlineAt,
      opaqueErrors: true,
    });
  } catch {
    throw new UnknownOutcomePublishError(
      "LinkedIn returned an unreadable create response",
      response.status,
    );
  }
  const refusal = rejectionSchema.safeParse(raw);
  const providerRefused = refusal.success && refusal.data.status === response.status;
  // Never return a provider message: it may echo access tokens or application secrets.
  const message = `LinkedIn refused the create request (HTTP ${response.status})`;
  if (providerRefused && response.status === 429)
    throw new TransientPublishError(message, response.status);
  if (providerRefused && response.status >= 400 && response.status < 500)
    throw new PlatformRejectionError(message, response.status);
  throw new UnknownOutcomePublishError("LinkedIn post outcome is unknown", response.status);
}

export const linkedinPublisher: Publisher<LinkedInCredentials> = {
  platform: "linkedin",
  maxTextLength: MAX_TEXT_LENGTH,
  credentialsSchema,
  credentialTarget: (credentials) => credentials.authorUrn,

  async verify(rawCredentials, options): Promise<VerifyResult> {
    try {
      const { credentials, application } = credentialsAndApplication(rawCredentials, options);
      const proof = await publishingProof(credentials, application, options);
      return { ok: true, account: proof.account, target: credentials.authorUrn };
    } catch (error) {
      if (error instanceof PermanentPublishError) return { ok: false, reason: error.message };
      if (error instanceof TransientPublishError)
        return { ok: false, reason: error.message, indeterminate: true };
      throw error;
    }
  },

  async publish(rawCredentials, input, options): Promise<PublishResult> {
    if (input.image || input.video)
      throw new PermanentPublishError("LinkedIn does not support attached images or videos here");
    if (typeof input.text !== "string" || !input.text.trim() || input.text.length > MAX_TEXT_LENGTH)
      throw new PermanentPublishError(`LinkedIn text must be 1..${MAX_TEXT_LENGTH} characters`);
    const { credentials, application } = credentialsAndApplication(rawCredentials, options);
    const commentary = plainCommentary(input.text);
    const pdf =
      options?.linkedinDocument === undefined
        ? undefined
        : reviewedPdf(options.linkedinDocument, credentials.authorUrn);
    const initial = await publishingProof(credentials, application, options);
    const content = pdf
      ? await prepareDocument(pdf, credentials, application, initial.expiresAt, options)
      : undefined;
    // A member's Page permission can change while LinkedIn processes a document.
    const proof = content ? await publishingProof(credentials, application, options) : initial;
    if (proof.expiresAt <= Date.now() / 1000)
      throw new PermanentPublishError("LinkedIn access token has expired; reconnect the account");
    await options?.beforeLinkedInCreate?.();
    if (proof.expiresAt <= Date.now() / 1000)
      throw new PermanentPublishError("LinkedIn access token has expired; reconnect the account");
    const created = await request(
      POSTS_URL,
      "publish",
      {
        Authorization: `Bearer ${credentials.accessToken}`,
        "Content-Type": "application/json",
        "LinkedIn-Version": LINKEDIN_API_VERSION,
        "X-Restli-Protocol-Version": "2.0.0",
      },
      JSON.stringify({
        author: credentials.authorUrn,
        commentary,
        ...(content && { content }),
        visibility: "PUBLIC",
        distribution: {
          feedDistribution: "MAIN_FEED",
          targetEntities: [],
          thirdPartyDistributionChannels: [],
        },
        lifecycleState: "PUBLISHED",
        isReshareDisabledByAuthor: false,
      }),
      options,
    );
    return publicationResult(created.response, created.deadlineAt, credentials, application);
  },
};
