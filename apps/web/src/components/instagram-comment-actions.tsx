"use client";

import {
  INSTAGRAM_MAX_REPLY_LENGTH,
  type InboxDetailDto,
  type InboxMessageDto,
  type InstagramActionDto,
  type InstagramActionInput,
  type InstagramActionResolution,
  instagramActionDtoSchema,
  instagramActionSchema,
} from "@pubrick/shared";
import { useLocale, useTranslations } from "next-intl";
import { useRef, useState } from "react";
import { ApiError, api, errorMessage } from "@/lib/api";
import { Button } from "./ui/button";
import { Modal } from "./ui/modal";
import { StatusBadge } from "./ui/status-badge";
import { Textarea } from "./ui/textarea";

export type InstagramDraft = {
  target: InboxMessageDto;
  generation: number;
  body: string;
};

type Review = {
  target: InboxMessageDto;
  sender: string;
} & ({ input: InstagramActionInput } | { receipt: InstagramActionDto });

type Props = {
  path: string;
  message: InboxMessageDto;
  access: InboxDetailDto["instagram"];
  draft: InstagramDraft | null;
  setDraft: (value: InstagramDraft | null) => void;
  onDiscard: () => void;
  busy: boolean;
  setBusy: (value: boolean) => void;
  reload: (receipt: InstagramActionDto) => Promise<void>;
};

function applied(receipt: InstagramActionDto) {
  return receipt.status === "sent" || receipt.status === "confirmed_sent";
}

export function InstagramCommentActions({
  path,
  message,
  access,
  draft,
  setDraft,
  onDiscard,
  busy,
  setBusy,
  reload,
}: Props) {
  const t = useTranslations("Inbox");
  const te = useTranslations("Errors");
  const locale = useLocale();
  const [dialog, setDialog] = useState<Review | null>(null);
  const [inspected, setInspected] = useState(false);
  const submitting = useRef(false);
  // A POST receipt doesn't include the next message revision. Keep it visible
  // (also on older pages) and lock this comment until a fresh GET replaces it.
  const [result, setResult] = useState<{
    target: InboxMessageDto;
    receipt?: InstagramActionDto;
    error?: string;
  } | null>(null);
  const local = result?.target === message ? result : null;
  const receipt = local?.receipt ?? message.instagramAction;
  const pending = receipt?.status === "unknown" || receipt?.status === "sending";
  const canResolve = access?.editor && pending && receipt?.canResolve;
  const enabled = access?.canAct;
  const available =
    enabled && !local && !pending && !message.bodyTruncated && typeof message.hidden === "boolean";
  const editing = draft?.target.id === message.id ? draft : null;
  const stale =
    editing &&
    (editing.generation !== access?.generation ||
      editing.target.revision !== message.revision ||
      editing.target.reviewFingerprint !== message.reviewFingerprint);
  const repeated =
    editing &&
    receipt &&
    (applied(receipt) || receipt.externalId !== null) &&
    receipt.action === "reply" &&
    receipt.body === editing.body.trim();
  const review = dialog?.target === message ? dialog : null;
  const resolving = review && "receipt" in review ? review.receipt : null;
  const input = review && "input" in review ? review.input : null;
  const action = resolving?.action ?? input?.action;
  const reply = resolving?.body ?? (input?.action === "reply" ? input.body : null);
  const moderation = message.hidden ? "show" : "hide";

  function prepare(choice: InstagramActionDto["action"]) {
    if (busy || !available || !access?.senderLabel) return;
    const parsed = instagramActionSchema.safeParse({
      operationKey: crypto.randomUUID(),
      expectedGeneration: access.generation,
      expectedMessageRevision: message.revision,
      expectedMessageFingerprint: message.reviewFingerprint,
      messageId: message.id,
      action: choice,
      ...(choice === "reply" && { body: editing?.body }),
    });
    if (!parsed.success) {
      setResult({ target: message, error: t("instagramInvalid") });
      return;
    }
    setDialog({ target: message, sender: access.senderLabel, input: parsed.data });
  }

  async function submit(outcome?: InstagramActionResolution["outcome"]) {
    if (busy || submitting.current || !review) return;
    if (resolving ? !canResolve || !inspected || !outcome : !available || !input) return;
    submitting.current = true;
    setBusy(true);
    try {
      const url = `${path}/instagram-actions${resolving ? `/${resolving.id}/resolve` : ""}`;
      const body = outcome
        ? ({ inspectedProvider: true, outcome } satisfies InstagramActionResolution)
        : input;
      const saved = instagramActionDtoSchema.parse(
        await api(url, { method: "POST", body: JSON.stringify(body) }),
      );
      if (
        saved.messageId !== message.id ||
        saved.action !== action ||
        (resolving && saved.id !== resolving.id)
      )
        throw new Error("Unrelated comment receipt");
      setResult({ target: message, receipt: saved });
      if (input?.action === "reply" && applied(saved)) setDraft(null);
      setDialog(null);
      await reload(saved);
    } catch (cause) {
      const error = errorMessage(cause, t("instagramError"), te);
      setResult({
        target: message,
        ...(receipt && { receipt }),
        error:
          cause instanceof ApiError && cause.code === "inbox_snapshot_changed"
            ? `${error} ${t("instagramCollectAgain")}`
            : error,
      });
      setDialog(null);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function cancel() {
    if (!submitting.current) setDialog(null);
  }

  return (
    <div className="space-y-3 break-words text-sm">
      {message.hidden === true && !local?.receipt && (
        <StatusBadge status="draft">{t("instagramHidden")}</StatusBadge>
      )}
      {enabled && !pending && message.hidden == null && (
        <p className="text-fg-secondary">{t("instagramCollectVisibility")}</p>
      )}
      {receipt && (
        <div role="status" className="space-y-2 border-l-2 border-border pl-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium">
              {t("instagramLatest", { action: t(`instagramAction.${receipt.action}`) })}
            </span>
            <StatusBadge status={applied(receipt) ? "published" : pending ? "review" : "failed"}>
              {t(`instagramStatus.${receipt.status}`)}
            </StatusBadge>
          </div>
          {receipt.body && <p className="whitespace-pre-wrap">{receipt.body}</p>}
          <p className="text-xs text-fg-secondary">
            @{receipt.senderLabel} ·{" "}
            {new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
              new Date(receipt.createdAt),
            )}
          </p>
          {receipt.externalId && receipt.action === "reply" && (
            <p className="text-xs text-fg-secondary">
              {t("instagramReplyId", { id: receipt.externalId })}
            </p>
          )}
          {receipt.externalId && receipt.status === "confirmed_not_sent" && (
            <p role="alert" className="text-danger">
              {t("instagramContradiction")}
            </p>
          )}
          {pending && <p className="text-fg-secondary">{te("inbox_instagram_pending")}</p>}
          {canResolve && !local?.error && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                setInspected(false);
                setDialog({ target: message, sender: receipt.senderLabel, receipt });
              }}
            >
              {t("instagramReviewOutcome")}
            </Button>
          )}
        </div>
      )}
      {local?.error && (
        <p role="alert" className="text-danger">
          {local.error}
        </p>
      )}
      {local?.receipt && !busy && !pending && (
        <p className="text-fg-secondary">{t("instagramReload")}</p>
      )}
      {available && (
        <div className="flex flex-wrap gap-2">
          {!message.hidden && (!editing || stale) && (
            <Button
              variant="secondary"
              size="sm"
              disabled={busy || Boolean(draft?.body && !editing)}
              onClick={() =>
                setDraft({
                  target: message,
                  generation: access.generation,
                  body: editing?.body ?? "",
                })
              }
            >
              {t("instagramAction.reply")}
            </Button>
          )}
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => prepare(moderation)}>
            {t(`instagramAction.${moderation}`)}
          </Button>
        </div>
      )}
      {editing && (
        <div className="space-y-2">
          {stale && available && !message.hidden && (
            <p className="text-fg-secondary">{t("reviewSelection")}</p>
          )}
          <Textarea
            label={t("replyBody")}
            showCount
            maxLength={INSTAGRAM_MAX_REPLY_LENGTH}
            value={editing.body}
            disabled={busy}
            onChange={(event) => setDraft({ ...editing, body: event.target.value })}
          />
          {repeated && <p className="text-fg-secondary">{t("instagramRepeat")}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              className="h-auto py-2"
              disabled={
                busy ||
                !available ||
                message.hidden ||
                !!stale ||
                !!repeated ||
                !editing.body.trim()
              }
              onClick={() => prepare("reply")}
            >
              {t("reviewSend")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={onDiscard}>
              {t(editing.body ? "instagramDiscard" : "cancel")}
            </Button>
          </div>
        </div>
      )}
      {review && action && (
        <Modal
          open
          onClose={cancel}
          title={t(
            resolving
              ? "instagramReviewOutcome"
              : action === "reply"
                ? "confirmSend"
                : action === "hide"
                  ? "instagramConfirmHide"
                  : "instagramConfirmShow",
          )}
          footer={
            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="secondary" disabled={busy} onClick={cancel}>
                {t("cancel")}
              </Button>
              {resolving ? (
                <>
                  <Button
                    variant="secondary"
                    disabled={busy || !inspected || resolving.externalId !== null}
                    onClick={() => void submit("not_sent")}
                  >
                    {t("instagramNotApplied")}
                  </Button>
                  <Button disabled={busy || !inspected} onClick={() => void submit("sent")}>
                    {t("instagramApplied")}
                  </Button>
                </>
              ) : (
                <Button disabled={busy} onClick={() => void submit()}>
                  {t(action === "reply" ? "send" : `instagramAction.${action}`)}
                </Button>
              )}
            </div>
          }
        >
          <div className="space-y-3 break-words text-sm">
            <p>{t("sentAs", { sender: `@${review.sender}` })}</p>
            <blockquote className="max-h-40 overflow-auto border-l-2 border-border pl-3 text-fg-secondary">
              {message.username && <p className="font-medium">@{message.username}</p>}
              <p className="whitespace-pre-wrap">{message.body}</p>
              <p className="mt-1 text-xs">Instagram · {message.providerMessageId}</p>
            </blockquote>
            {reply && <p className="whitespace-pre-wrap">{reply}</p>}
            {resolving ? (
              <>
                <p>{t("instagramInspect", { action: t(`instagramAction.${action}`) })}</p>
                <label className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-4 shrink-0 accent-accent"
                    checked={inspected}
                    onChange={(event) => setInspected(event.target.checked)}
                  />
                  {t("instagramInspected")}
                </label>
              </>
            ) : (
              <p className="text-fg-secondary">{t(`instagramEffect.${action}`)}</p>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}
