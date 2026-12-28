"use client";
import type { LinkedinDocument } from "@pubrick/shared";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { ApiError, api, errorMessage } from "@/lib/api";

export function LinkedInPublishing({
  document,
  path,
  canPublish,
  busy,
  onBusy,
  onQueued,
  onChanged,
}: {
  document: LinkedinDocument;
  path: string;
  canPublish: boolean;
  busy: boolean;
  onBusy: (active: boolean) => void;
  onQueued: (id: string) => void;
  onChanged: () => void;
}) {
  const t = useTranslations("LinkedInDocument");
  const errors = useTranslations("Errors");
  const locale = useLocale();
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sending = useRef(false);
  if (document.deliveryItemId)
    return (
      <Link
        className="text-accent underline"
        href={`/${locale}/content/${document.deliveryItemId}`}
      >
        {t("track")}
      </Link>
    );
  if (!canPublish || !document.pageName || !document.pageUrn) return null;
  if (!document.caption.trim()) return <p>{t("needsCaption")}</p>;
  async function send() {
    if (busy || sending.current) return;
    sending.current = true;
    onBusy(true);
    setError(null);
    try {
      const queued = await api<{ deliveryItemId: string }>(`${path}/publish`, {
        method: "POST",
        body: JSON.stringify({ expectedRevision: document.revision }),
      });
      onQueued(queued.deliveryItemId);
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "linkedin_document_changed") onChanged();
      setError(errorMessage(cause, t("failed"), errors));
    } finally {
      sending.current = false;
      setConfirm(false);
      onBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <Button disabled={busy} onClick={() => setConfirm(true)}>
        {t("publish")}
      </Button>
      {error && (
        <p className="text-danger" role="alert">
          {error}
        </p>
      )}
      <Modal
        open={confirm}
        onClose={() => {
          if (!sending.current) setConfirm(false);
        }}
        title={t("publish")}
        footer={
          <>
            <Button variant="secondary" disabled={busy} onClick={() => setConfirm(false)}>
              {t("cancel")}
            </Button>
            <Button disabled={busy} onClick={() => void send()}>
              {busy ? t("exporting") : t("confirm")}
            </Button>
          </>
        }
      >
        <div className="space-y-3 break-words">
          <p>
            {t("publicPost", {
              page: document.pageName,
              id: document.pageUrn.split(":").at(-1) ?? "",
            })}
          </p>
          <p className="font-semibold">
            {document.documentTitle} · PDF · {document.slides.length} {t("pages")} · v
            {document.revision}
          </p>
          <p className="whitespace-pre-wrap">{document.caption}</p>
        </div>
      </Modal>
    </div>
  );
}
