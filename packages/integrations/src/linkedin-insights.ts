import { guardedFetch, readBodyAsJson } from "guarded-fetch";
import { z } from "zod";
import {
  LINKEDIN_API_VERSION,
  LINKEDIN_REQUEST_TIMEOUT_MS,
  linkedinPublisher,
} from "./linkedin.js";
import type { PublisherOptions } from "./types.js";

const count = z
  .number()
  .int()
  .nullish()
  .transform((value) =>
    value !== null && value !== undefined && value >= 0 && value <= 2147483647 ? value : null,
  );
const statistics = z.object({
  elements: z
    .array(
      z.object({
        organizationalEntity: z.string(),
        share: z.string().optional(),
        ugcPost: z.string().optional(),
        totalShareStatistics: z.object({
          impressionCount: count,
          likeCount: count,
          commentCount: count,
          shareCount: count,
        }),
      }),
    )
    .max(1),
});

/** Only the exact Page/post pair may supply lifetime organic counters. No Page-wide fallback. */
export async function readLinkedinPageStatistics(
  credentials: unknown,
  target: string,
  postUrn: string,
  options: Pick<PublisherOptions, "linkedin">,
) {
  const grant = linkedinPublisher.credentialsSchema.safeParse(credentials);
  if (
    !grant.success ||
    grant.data.authorUrn !== target ||
    !grant.data.memberUrn ||
    !/^urn:li:organization:[1-9][0-9]{0,30}$/.test(target) ||
    !/^urn:li:(share|ugcPost):[1-9][0-9]{0,30}$/.test(postUrn) ||
    !options.linkedin
  )
    return null;
  const proof = await linkedinPublisher.verify(grant.data, options);
  if (!proof.ok) {
    if (proof.indeterminate) throw new Error("LinkedIn verification unavailable");
    return null;
  }
  if (proof.target !== target) return null;
  const ugc = postUrn.startsWith("urn:li:ugcPost:");
  const resource = `https://api.linkedin.com/rest/organizationalEntityShareStatistics?q=organizationalEntity&organizationalEntity=${encodeURIComponent(target)}&${ugc ? "ugcPosts" : "shares"}=List(${encodeURIComponent(postUrn)})`;
  const deadlineAt = Date.now() + LINKEDIN_REQUEST_TIMEOUT_MS;
  const response = await guardedFetch(resource, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${grant.data.accessToken}`,
      "LinkedIn-Version": LINKEDIN_API_VERSION,
      "X-Restli-Protocol-Version": "2.0.0",
      Accept: "application/json",
    },
    httpsOnly: true,
    allowedHosts: ["api.linkedin.com"],
    followRedirects: false,
    timeoutMs: LINKEDIN_REQUEST_TIMEOUT_MS,
    opaqueErrors: true,
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => undefined);
    if ([401, 403, 404].includes(response.status)) return null;
    throw new Error("LinkedIn statistics unavailable");
  }
  const parsed = statistics.safeParse(
    await readBodyAsJson(response, { maxResponseBytes: 64_000, deadlineAt, opaqueErrors: true }),
  );
  if (!parsed.success) throw new Error("Invalid LinkedIn statistics");
  const [entry] = parsed.data.elements;
  if (!entry) return null;
  if (
    entry.organizationalEntity !== target ||
    (ugc ? entry.ugcPost : entry.share) !== postUrn ||
    (ugc ? entry.share : entry.ugcPost) !== undefined
  )
    throw new Error("Unmatched LinkedIn statistics");
  const values = entry.totalShareStatistics;
  // LinkedIn can report negative net organic likes after sponsored unlikes.
  // Leave unsupported counts unknown, while keeping independent counters.
  const counters = {
    views: null,
    impressions: values.impressionCount,
    likes: values.likeCount,
    comments: values.commentCount,
    shares: values.shareCount,
  };
  return Object.values(counters).some((value) => value !== null) ? counters : null;
}
