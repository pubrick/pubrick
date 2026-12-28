"use client";

import {
  type ClientReviewCreated as CreatedLink,
  isOrganizationManager,
  type ClientReviewStatus as LinkStatus,
} from "@pubrick/shared";
import { DateTime } from "luxon";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { api, apiVoid, errorMessage } from "@/lib/api";
import { authClient } from "@/lib/auth-client";
import { ReviewUrl } from "../review-url";

const LINK_STATUSES: readonly LinkStatus["status"][] = [
  "none",
  "pending",
  "approved",
  "changes_requested",
  "expired",
  "revoked",
  "stale",
];

export function ClientReviewLink({
  itemId,
  revision,
  canCreate,
  editsPending = false,
  linkedinDocument = false,
  onBlocked,
}: {
  itemId: string;
  revision: string;
  canCreate: boolean;
  editsPending?: boolean;
  linkedinDocument?: boolean;
  onBlocked?: (blocked: boolean) => void;
}) {
  const t = useTranslations("ClientReviewLink");
  const tw = useTranslations("InstagramWeek");
  const te = useTranslations("Errors");
  const locale = useLocale();
  const { data: session } = authClient.useSession();
  const { data: organization } = authClient.useActiveOrganization();
  const member = organization?.members?.find(
    (entry) => entry.userId === session?.user.id || entry.user?.id === session?.user.id,
  );
  const canManage = isOrganizationManager(member?.role);
  const [status, setStatus] = useState<LinkStatus | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const query = linkedinDocument ? "?linkedinDocument=true" : "";
  const endpoint = `/api/content/${itemId}/client-review-link${query}`;

  const weekEndpoint = `/api/content/${itemId}/client-review-week`;
  const inWeek = Boolean(status?.reviewDay && status.status !== "revoked");
  const expiredWeek = inWeek && status?.expiresAt && Date.parse(status.expiresAt) <= Date.now();
  const load = useCallback(async () => {
    try {
      const result = await api<LinkStatus>(endpoint, { cache: "no-store" });
      if (!result || !LINK_STATUSES.includes(result.status))
        throw new Error("invalid review status");
      setStatus(result);
      if (result.status !== "pending") setLink(null);
      setError(null);
    } catch (err) {
      setError(errorMessage(err, t("error"), te));
    }
  }, [endpoint, t, te]);

  useEffect(() => {
    setLink(null);
    // A changed draft closes the one-time URL even when the content ID stays the same.
    void revision;
    void load();
  }, [load, revision]);

  async function create() {
    if (busy || editsPending) return;
    setBusy(true);
    setError(null);
    setLink(null);
    try {
      const day = DateTime.local().toISODate();
      const created = await api<CreatedLink>(linkedinDocument ? weekEndpoint : endpoint, {
        method: "POST",
        body: JSON.stringify(
          linkedinDocument
            ? {
                items: [
                  { itemId, day, linkedinDocument: true, linkedinRevision: Number(revision) },
                ],
              }
            : {},
        ),
      });
      setStatus({
        status: "pending",
        ...(linkedinDocument && day ? { reviewDay: day } : {}),
        expiresAt: created.expiresAt,
        reviewedAt: null,
        comment: null,
      });
      setLink(
        `${window.location.origin}/${locale}/review/${encodeURIComponent(created.token)}${linkedinDocument ? "?week=1" : ""}`,
      );
    } catch (err) {
      setError(errorMessage(err, t("error"), te));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await apiVoid(inWeek ? weekEndpoint + query : endpoint, { method: "DELETE" });
      setStatus({ status: "revoked", expiresAt: null, reviewedAt: null, comment: null });
      setLink(null);
    } catch (err) {
      setError(errorMessage(err, t("error"), te));
    } finally {
      setBusy(false);
    }
  }

  async function updateWeek() {
    if (busy || editsPending) return;
    setBusy(true);
    setError(null);
    try {
      await apiVoid(`${weekEndpoint}/refresh${query}`, {
        method: "POST",
        body: linkedinDocument ? JSON.stringify({ expectedRevision: Number(revision) }) : "{}",
      });
      await load();
    } catch (err) {
      setError(errorMessage(err, tw("error"), te));
    } finally {
      setBusy(false);
    }
  }

  const waiting = !status || !["approved", "none", "revoked"].includes(status.status);
  useEffect(() => {
    onBlocked?.(busy || waiting);
  }, [busy, waiting, onBlocked]);

  const title = linkedinDocument ? tw("pdfApproval") : t("title");
  return (
    <Card className="mb-6" aria-label={title}>
      <h2 className="text-lg font-semibold text-fg">{title}</h2>
      <p className="mt-1 text-sm text-fg-secondary">
        {linkedinDocument ? tw("pdfManagerHint") : t("hint")}
      </p>
      {canManage && canCreate && editsPending && (
        <p className="mt-3 text-sm text-fg-secondary" role="status">
          {t("saveBeforeSharing")}
        </p>
      )}
      {status ? (
        <p className="mt-3 text-sm text-fg" role="status">
          {linkedinDocument && status.status === "approved"
            ? tw("pdfApproved")
            : linkedinDocument && status.status === "stale" && !expiredWeek
              ? tw("pdfStale")
              : t(`status.${expiredWeek && status.status === "stale" ? "expired" : status.status}`)}
          {status.expiresAt && status.status === "pending" && (
            <> · {t("expires", { date: new Date(status.expiresAt).toLocaleString(locale) })}</>
          )}
        </p>
      ) : !error ? (
        <p className="mt-3 text-sm text-fg-secondary">{t("loading")}</p>
      ) : null}
      {inWeek && status?.reviewDay && (
        <Link
          className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-accent hover:underline"
          href={`/${locale}/content?week=${status.reviewDay}`}
        >
          {tw("title")} ·{" "}
          <time dateTime={status.reviewDay}>
            {new Date(status.reviewDay).toLocaleDateString(locale, {
              timeZone: "UTC",
              dateStyle: "medium",
            })}
          </time>
        </Link>
      )}
      {status?.comment && (
        <div className="mt-3 rounded-control border border-border bg-bg-sunken p-3">
          <p className="text-xs font-medium text-fg-secondary">{t("clientComment")}</p>
          <p className="mt-1 whitespace-pre-wrap break-words text-sm text-fg">{status.comment}</p>
        </div>
      )}
      {status && !["none", "revoked", "approved"].includes(status.status) && (
        <p className="mt-2 text-sm text-fg-secondary">
          {linkedinDocument && <>{tw("pdfGate")} </>}
          {expiredWeek ? tw("expired") : inWeek ? tw("gate") : t("approvalGateHint")}
        </p>
      )}
      {link && <ReviewUrl link={link} week={linkedinDocument} />}
      {error && (
        <p className="mt-3 text-sm text-danger" role="alert">
          {error}
        </p>
      )}
      {error && !status && (
        <Button className="mt-3 min-h-11" variant="secondary" onClick={() => void load()}>
          {t("retry")}
        </Button>
      )}
      {canManage && status && (canCreate || !["none", "revoked"].includes(status.status)) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {canCreate && inWeek && !expiredWeek && status.status === "stale" && (
            <Button
              className="min-h-11"
              variant="secondary"
              disabled={busy || editsPending}
              onClick={() => void updateWeek()}
            >
              {tw("update")}
            </Button>
          )}
          {canCreate && !inWeek && (
            <Button
              className="min-h-11"
              variant="secondary"
              disabled={busy || editsPending}
              onClick={() => void create()}
            >
              {status.status === "none" || status.status === "revoked"
                ? linkedinDocument
                  ? tw("pdfCreate")
                  : t("create")
                : t("replace")}
            </Button>
          )}
          {status.status !== "none" && status.status !== "revoked" && (
            <Button
              className="min-h-11"
              variant="danger"
              disabled={busy}
              onClick={() => void revoke()}
            >
              {inWeek ? tw("revoke") : t("revoke")}
            </Button>
          )}
        </div>
      )}
      {status && status.status !== "none" && status.status !== "revoked" && (
        <Button
          className="mt-3 min-h-11"
          variant="ghost"
          disabled={busy}
          onClick={() => void load()}
        >
          {t("refresh")}
        </Button>
      )}
      {status && status.status !== "none" && status.status !== "revoked" && (
        <p className="mt-3 text-xs text-fg-tertiary">{t("identityHint")}</p>
      )}
    </Card>
  );
}
