"use client";

import { type InboxMessageDto, type InboxTopicResult, inboxTopicSchema } from "@pubrick/shared";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { Button } from "./ui/button";
import { Modal } from "./ui/modal";
import { Textarea } from "./ui/textarea";

type Props = {
  brandId: string;
  path: string;
  message: InboxMessageDto;
  busy: boolean;
  onNavigate: (href: string) => boolean;
};

// Never truncate a long question into a misleading title. Ask for a rewrite
// when the text looks like contact details, a mention or a link.
function suggestedTitle(body: string) {
  const text = body.trim().replace(/\s+/gu, " ");
  return text.length > 500 ||
    /@|:\/\/|www\.|\p{L}[\p{L}\d-]*\.\p{L}{2,}|(?:\d[ ()+.-]*){7}/iu.test(text)
    ? ""
    : text;
}

export function InboxTopicAction({ brandId, path, message, busy, onNavigate }: Props) {
  const locale = useLocale();
  const t = useTranslations("Inbox");
  const te = useTranslations("Errors");
  const topics = useTranslations("Topics");
  const [title, setTitle] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A fresh Inbox read supersedes this local confirmation even if the body did not change.
  const [confirmation, setConfirmation] = useState<{
    message: InboxMessageDto;
    result: InboxTopicResult;
  } | null>(null);
  const saved = confirmation?.message === message ? confirmation.result : null;
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (saved) link.current?.focus();
  }, [saved]);
  const topicId = message.topicId ?? saved?.topicId;
  if (topicId) {
    const href = `/${locale}/brands/${brandId}/topics?focusId=${topicId}`;
    return (
      <div className="mt-2 flex flex-wrap items-center gap-x-3 text-sm">
        {saved && (
          <span role="status" className="text-fg-secondary">
            {t(saved.created ? "topicSaved" : "topicExists")}
          </span>
        )}
        <Link
          ref={link}
          href={href}
          className="inline-flex min-h-11 items-center underline"
          onClick={(event) => {
            if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !onNavigate(href))
              event.preventDefault();
          }}
        >
          {t("topicOpen")}
        </Link>
      </div>
    );
  }
  if (message.bodyTruncated) return null;
  const input = inboxTopicSchema.safeParse({
    messageId: message.id,
    expectedMessageRevision: message.revision,
    expectedMessageFingerprint: message.reviewFingerprint,
    title,
  });
  async function save() {
    if (!input.success || saving || busy) return;
    setSaving(true);
    setError(null);
    try {
      const result = await api<InboxTopicResult>(`${path}/topic`, {
        method: "POST",
        body: JSON.stringify(input.data),
      });
      setConfirmation({ message, result });
      setTitle(null);
    } catch (cause) {
      setError(errorMessage(cause, t("topicRetry"), te));
    } finally {
      setSaving(false);
    }
  }
  function close() {
    if (!saving) setTitle(null);
  }
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy || saving}
        onClick={() => {
          setError(null);
          setTitle(suggestedTitle(message.body));
        }}
      >
        {t("topicAction")}
      </Button>
      <Modal
        open={title !== null}
        onClose={close}
        title={t("topicHeading")}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="secondary" disabled={saving} onClick={close}>
              {t("cancel")}
            </Button>
            <Button disabled={!input.success || saving || busy} onClick={() => void save()}>
              {t("topicSave")}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <blockquote className="max-h-28 overflow-y-auto whitespace-pre-wrap break-words border-l-2 border-border-strong pl-3 text-sm text-fg-secondary">
            {message.body}
          </blockquote>
          <Textarea
            label={topics("name")}
            rows={3}
            showCount
            maxLength={500}
            placeholder={t("topicCustom")}
            value={title ?? ""}
            onChange={(event) => setTitle(event.target.value)}
            disabled={saving}
          />
          <p className="text-sm text-fg-secondary">{t("topicHint")}</p>
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
        </div>
      </Modal>
    </>
  );
}
