import { linkedinAuthorizationStartedSchema } from "@pubrick/shared";

/** Validate the only permitted provider redirect before changing browser location. */
export function openLinkedInAuthorization(value: unknown) {
  const result = linkedinAuthorizationStartedSchema.parse(value);
  window.location.assign(result.authorizationUrl);
}

export type PageCandidate = {
  id: string;
  platform: string;
  connectionTarget?: string | null;
  connection?: { state?: string; account: string | null } | null;
};

// Match pageIdentity's UUID ordering when multiple channels authorize one Page.
export function connectedPages(channels: PageCandidate[]) {
  const pages = new Map<string, string>();
  for (const ch of [...channels].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const urn = ch.connectionTarget;
    if (
      ch.platform === "linkedin" &&
      urn?.startsWith("urn:li:organization:") &&
      ch.connection?.account &&
      ch.connection.state === "connected" &&
      !pages.has(urn)
    ) {
      pages.set(urn, ch.connection.account);
    }
  }
  return Array.from(pages, ([urn, name]) => ({ urn, name }));
}
