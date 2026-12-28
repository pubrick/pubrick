import { schema } from "@pubrick/db";
import { and, eq } from "drizzle-orm";
import { conflict, notFound } from "../api-error";
import type { db } from "../db";

const { contentItems } = schema;
export type ProjectTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function lockProjectParents(tx: ProjectTransaction, orgId: string, contentItemId: string) {
  // Parent deletes can reach the media branch of their cascade before
  // content. Admit the write before locking children in either branch.
  const [organization] = await tx
    .select({ id: schema.organization.id })
    .from(schema.organization)
    .where(eq(schema.organization.id, orgId))
    .for("key share");
  if (!organization) throw notFound("content_not_found", "Content item not found");
  const [brand] = await tx
    .select({ id: schema.brands.id })
    .from(schema.brands)
    .innerJoin(
      contentItems,
      and(eq(contentItems.orgId, orgId), eq(contentItems.brandId, schema.brands.id)),
    )
    .where(and(eq(schema.brands.orgId, orgId), eq(contentItems.id, contentItemId)))
    .for("key share", { of: schema.brands });
  if (!brand) throw notFound("content_not_found", "Content item not found");
  return brand.id;
}

export async function lockProjectItem(
  tx: ProjectTransaction,
  orgId: string,
  contentItemId: string,
  beforeItem?: (brandId: string) => Promise<void>,
) {
  const brandId = await lockProjectParents(tx, orgId, contentItemId);
  await beforeItem?.(brandId);
  // This row exists before a project is created and serializes first saves.
  const [item] = await tx
    .select({ brandId: contentItems.brandId, status: contentItems.status })
    .from(contentItems)
    .where(and(eq(contentItems.orgId, orgId), eq(contentItems.id, contentItemId)))
    .for("no key update");
  if (!item) throw notFound("content_not_found", "Content item not found");
  if (item.status === "archived")
    throw conflict("content_archived", "Restore this archived content before changing it");
  return item;
}
