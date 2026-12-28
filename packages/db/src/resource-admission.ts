import { RUN_ADMISSION_LOCK_NAMESPACE } from "@pubrick/shared";
import { eq, sql } from "drizzle-orm";
import type { BillingTransaction } from "./billing-entitlement.js";
import { authorizeBillingGrowth, type BillingGrowthIdentity } from "./billing-growth.js";
import type { createDb } from "./client.js";
import { MediaStorageUsageError, readTenantMediaStorageUsage } from "./media-storage-usage.js";
import { organization } from "./schema/auth.js";
import { brands, channels } from "./schema/content.js";
import { linkedinDocumentDeliveries } from "./schema/linkedin-documents.js";
import { mediaAssets } from "./schema/media.js";

type Database = ReturnType<typeof createDb>["db"];
export type TenantResourceQuotaMode =
  | {
      mode: "self-hosted";
      authorizeActor?: (tx: BillingTransaction, orgId: string) => Promise<boolean>;
    }
  | {
      mode: "hosted";
      identity: BillingGrowthIdentity;
      authorizeActor?: (tx: BillingTransaction, orgId: string) => Promise<boolean>;
    };
export type TenantResourceGrowth =
  | { resource: "brands" | "channels"; additional: 1 }
  | { resource: "mediaBytes"; additional: number };
export class ResourceAdmissionError extends Error {
  constructor(
    readonly code:
      | "target_unavailable"
      | "invalid_growth"
      | "growth_mismatch"
      | "authority_revoked"
      | "storage_reconciliation_required",
    readonly resource: TenantResourceGrowth["resource"],
  ) {
    super(code);
    this.name = "ResourceAdmissionError";
  }
}
function validateGrowth(input: TenantResourceGrowth): void {
  if (
    !["brands", "channels", "mediaBytes"].includes(input.resource) ||
    !Number.isSafeInteger(input.additional) ||
    input.additional <= 0 ||
    ((input.resource === "brands" || input.resource === "channels") && input.additional !== 1)
  )
    throw new ResourceAdmissionError("invalid_growth", input.resource);
}
/** Native integer decoding preserves totals beyond JS's exact-number range long enough to reject them. */
function exactUsage(value: string | undefined, resource: TenantResourceGrowth["resource"]): number {
  try {
    if (typeof value !== "string") throw new Error("Missing aggregate");
    const total = BigInt(value);
    if (total < 0n || total > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("Unsafe aggregate");
    return Number(total);
  } catch {
    throw new ResourceAdmissionError("invalid_growth", resource);
  }
}
async function resourceUsage(
  orgId: string,
  tx: BillingTransaction,
  resource: TenantResourceGrowth["resource"],
): Promise<number> {
  switch (resource) {
    case "brands": {
      const [row] = await tx
        .select({ occupied: sql<string>`count(*)::text` })
        .from(brands)
        .where(eq(brands.orgId, orgId));
      return exactUsage(row?.occupied, resource);
    }
    case "channels": {
      const [row] = await tx
        .select({ occupied: sql<string>`count(*)::text` })
        .from(channels)
        .where(eq(channels.orgId, orgId));
      return exactUsage(row?.occupied, resource);
    }
    case "mediaBytes": {
      // Every asset: uploads, generated illustrations, covers and crops; no brand/kind filter.
      const [row] = await tx
        .select({
          occupied: sql<string>`(coalesce(sum(${mediaAssets.byteSize}),0) + (select coalesce(sum(octet_length(${linkedinDocumentDeliveries.pdf})),0) from ${linkedinDocumentDeliveries} where ${linkedinDocumentDeliveries.orgId}=${orgId}))::text`,
        })
        .from(mediaAssets)
        .where(eq(mediaAssets.orgId, orgId));
      return exactUsage(row?.occupied, resource);
    }
  }
}

/**
 * Only for callers already holding RUN_ADMISSION advisory and tenant KEY SHARE or
 * stronger compatible lock. Never acquire an advisory after taking tenant/child rows.
 * Callback must insert exactly the declared DB resource, and do NO external I/O.
 */
export async function withTenantResourceAdmissionWithHeldLocks<T>(
  orgId: string,
  tx: BillingTransaction,
  mode: TenantResourceQuotaMode,
  input: TenantResourceGrowth,
  insert: (tx: BillingTransaction) => Promise<T>,
): Promise<T> {
  validateGrowth(input);
  // API callers supply trusted actor revalidation; worker callers deliberately omit it
  // for durable system-owned jobs, never deriving actor identity from job payloads.
  if (mode.authorizeActor && !(await mode.authorizeActor(tx, orgId)))
    throw new ResourceAdmissionError("authority_revoked", input.resource);
  if (mode.mode === "self-hosted") return insert(tx);
  let occupied: number;
  let growthBaseline: number;
  try {
    if (input.resource === "mediaBytes") {
      const usage = await readTenantMediaStorageUsage(orgId, tx);
      occupied = usage.bytes;
      growthBaseline = usage.liveBytes;
    } else {
      occupied = await resourceUsage(orgId, tx, input.resource);
      growthBaseline = occupied;
    }
  } catch (error) {
    if (error instanceof MediaStorageUsageError)
      throw new ResourceAdmissionError(
        error.code === "storage_reconciliation_required" ? error.code : "invalid_growth",
        input.resource,
      );
    throw error;
  }
  if (!Number.isSafeInteger(occupied + input.additional))
    throw new ResourceAdmissionError("invalid_growth", input.resource);
  await authorizeBillingGrowth(orgId, tx, mode.identity, {
    resource: input.resource,
    occupied,
    additional: input.additional,
  });
  // Billing row acquisition may wait long enough for a session to expire.
  if (mode.authorizeActor && !(await mode.authorizeActor(tx, orgId)))
    throw new ResourceAdmissionError("authority_revoked", input.resource);
  const result = await insert(tx);
  const actual = await resourceUsage(orgId, tx, input.resource);
  if (actual !== growthBaseline + input.additional)
    throw new ResourceAdmissionError("growth_mismatch", input.resource);
  return result;
}

/** Shared advisory FIRST -> tenant KEY SHARE -> authoritative counts -> billing row -> insertion. */
export async function withTenantResourceAdmission<T>(
  orgId: string,
  db: Database,
  mode: TenantResourceQuotaMode,
  input: TenantResourceGrowth,
  insert: (tx: BillingTransaction) => Promise<T>,
): Promise<T> {
  validateGrowth(input);
  return db.transaction(async (tx) => {
    if (mode.mode === "self-hosted" && !mode.authorizeActor) return insert(tx);
    await tx.execute(
      sql`select pg_advisory_xact_lock(${RUN_ADMISSION_LOCK_NAMESPACE},hashtext(${orgId}))`,
    );
    const [tenant] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, orgId))
      .for("key share");
    if (!tenant) throw new ResourceAdmissionError("target_unavailable", input.resource);
    return withTenantResourceAdmissionWithHeldLocks(orgId, tx, mode, input, insert);
  });
}
