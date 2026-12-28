"use client";

import {
  type ClientReviewGuest,
  type ClientReviewWeekGuest,
  contentDisplayTitle,
} from "@pubrick/shared";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { StatusBadge } from "@/components/ui/status-badge";
import { Textarea } from "@/components/ui/textarea";
import { platformName } from "@/lib/platform";

type GuestReview = ClientReviewGuest;
type VerdictResult = Pick<GuestReview, "status" | "comment" | "reviewedAt">;

type LoadError = "invalid" | "closed" | "unavailable";
const privateRead = {
  cache: "no-store",
  credentials: "omit",
  referrerPolicy: "no-referrer",
} as const;

function usePrivatePreview<T>(endpoint: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<LoadError | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(endpoint, privateRead)
      .then(async (response) => {
        if (!response.ok) {
          if (!cancelled)
            setError(
              response.status === 404
                ? "invalid"
                : response.status === 410
                  ? "closed"
                  : "unavailable",
            );
          return;
        }
        const result = (await response.json()) as T;
        if (!cancelled) setData(result);
      })
      .catch(() => {
        if (!cancelled) setError("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [endpoint]);
  return { data, setData, error, setError };
}

function PreviewNotice({ error }: { error: LoadError | null }) {
  const t = useTranslations("ClientReviewGuest");
  return error ? (
    <Card role="alert">
      <h2 className="text-lg font-semibold text-fg">{t(`${error}Title`)}</h2>
      <p className="mt-2 text-sm text-fg-secondary">{t(`${error}Body`)}</p>
    </Card>
  ) : (
    <p role="status" className="text-sm text-fg-secondary">
      {t("loading")}
    </p>
  );
}

export default function ClientReviewPage({
  token,
  week = false,
}: {
  token: string;
  week?: boolean;
}) {
  const t = useTranslations("ClientReviewGuest");
  const tw = useTranslations("InstagramWeek");
  return (
    <main className="mx-auto min-h-screen max-w-2xl px-4 py-8 sm:py-12">
      <header className="mb-6">
        <p className="text-sm font-semibold text-accent">Pubrick</p>
        <h1 className="mt-2 text-2xl font-semibold text-fg">{week ? tw("title") : t("title")}</h1>
        <p className="mt-2 text-sm text-fg-secondary">{t("intro")}</p>
      </header>
      {week ? (
        <ReviewWeek key={token} token={token} />
      ) : (
        <ReviewItem key={token} token={token} active />
      )}
    </main>
  );
}

type Summary = { title: string; status: GuestReview["status"] | "unavailable" };
function ReviewWeek({ token }: { token: string }) {
  const t = useTranslations("InstagramWeek");
  const locale = useLocale();
  const { data: week, error } = usePrivatePreview<ClientReviewWeekGuest>(
    `/api/client-review/${encodeURIComponent(token)}/week`,
  );
  const [selected, setSelected] = useState<string | null>(null);
  const [summaries, setSummaries] = useState<Record<string, Summary>>({});
  const report = useCallback(
    (id: string, summary: Summary) => setSummaries((previous) => ({ ...previous, [id]: summary })),
    [],
  );
  if (!week) return <PreviewNotice error={error} />;
  const active = selected ?? week.items.find((item) => item.token)?.token;
  const date = new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return (
    <>
      <nav className="mb-5 grid gap-2" aria-label={t("title")}>
        {week.items.map(({ token: id, day, closed, linkedinDocument }, index) => {
          const summary = id ? summaries[id] : undefined;
          const status = !id ? (closed ? "closed" : "stale") : (summary?.status ?? "loading");
          return (
            <button
              type="button"
              key={id ?? `stale-${day}-${index}`}
              disabled={!id}
              aria-pressed={!!id && active === id}
              onClick={() => setSelected(id)}
              className="flex min-h-11 flex-wrap items-center gap-2 rounded-control border border-border bg-panel px-3 py-2 text-left text-sm text-fg enabled:hover:bg-bg-sunken aria-pressed:border-accent aria-pressed:bg-bg-sunken"
            >
              <time className="text-xs text-fg-secondary" dateTime={day}>
                {date.format(new Date(day))}
              </time>
              {linkedinDocument && <span className="text-xs text-fg-secondary">{t("pdf")}</span>}
              <span className="min-w-0 flex-1 break-words font-semibold">{summary?.title}</span>
              <StatusBadge
                status={
                  status === "approved"
                    ? "published"
                    : status === "pending"
                      ? "review"
                      : status === "changes_requested"
                        ? "failed"
                        : "draft"
                }
              >
                {t(status)}
              </StatusBadge>
            </button>
          );
        })}
      </nav>
      {week.items.map(
        ({ token: id }) =>
          id && <ReviewItem key={id} token={id} active={id === active} report={report} />,
      )}
    </>
  );
}

function ReviewItem({
  token,
  active,
  report,
}: {
  token: string;
  active: boolean;
  report?: (token: string, summary: Summary) => void;
}) {
  const t = useTranslations("ClientReviewGuest");
  const tw = useTranslations("InstagramWeek");
  const locale = useLocale();
  const endpoint = `/api/client-review/${encodeURIComponent(token)}`;
  const {
    data: review,
    setData: setReview,
    error: loadError,
    setError: setLoadError,
  } = usePrivatePreview<GuestReview>(endpoint);
  const [comment, setComment] = useState("");
  const [target, setTarget] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const title = review
    ? (contentDisplayTitle(review.preview.title, review.preview.body) ?? t("untitled"))
    : "";
  const status = loadError ? "unavailable" : review?.status;
  useEffect(() => {
    if (status) report?.(token, { title, status });
  }, [report, token, title, status]);
  const document = review?.preview.linkedinDocument;
  const [images, setImages] = useState<Record<number, boolean>>({});
  const ready = !document || document.slides.every((_, index) => images[index]);
  const prefix = target ? `${target}\n` : "";
  async function submit(verdict: "approved" | "changes_requested") {
    if (review?.status !== "pending" || busy || (verdict === "approved" && !ready)) return;
    if (verdict === "changes_requested" && !comment.trim()) {
      setActionError(t("commentRequired"));
      return;
    }
    const feedback = comment.trim() ? prefix + comment.trim() : "";
    if (feedback.length > 2000) {
      setActionError(tw("tooLong"));
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const response = await fetch(`${endpoint}/verdict`, {
        method: "POST",
        cache: "no-store",
        credentials: "omit",
        referrerPolicy: "no-referrer",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ verdict, ...(feedback && { comment: feedback }) }),
      });
      if (!response.ok) {
        if (response.status === 410) {
          setLoadError("closed");
          return;
        }
        throw new Error("verdict_failed");
      }
      const result = (await response.json()) as VerdictResult;
      setReview({ ...review, ...result });
    } catch {
      setActionError(t("submitFailed"));
    } finally {
      setBusy(false);
    }
  }

  // Keep the decisions and unsent feedback in memory. Inactive videos must stop.
  if (!active) return null;
  if (loadError || !review) return <PreviewNotice error={loadError} />;
  return (
    <div className="space-y-5">
      <Card>
        <p className="text-xs font-medium uppercase tracking-wide text-fg-tertiary">
          {t("expires", { date: new Date(review.expiresAt).toLocaleString(locale) })}
        </p>
        <h2 className="mt-3 text-xl font-semibold text-fg">{title}</h2>
        {document && (
          <p className="mt-1 break-words text-sm text-fg-secondary">
            {tw("pdf")} · {tw("revision", { number: document.revision })} ·{" "}
            {document.pageName ? `${document.pageName} (#${document.pageId})` : tw("noPage")}
          </p>
        )}
        {review.preview.images?.length ? (
          <div className="mt-4 space-y-4">
            {review.preview.body
              .split(/\n\s*\n/)
              .map((paragraph) => paragraph.trim())
              .filter(Boolean)
              .map((paragraph, position) => ({
                paragraph,
                position,
                key: `${position}:${paragraph}`,
              }))
              .map(({ paragraph, position, key }) => (
                <Fragment key={key}>
                  <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
                    {paragraph}
                  </p>
                  {review.preview.images
                    .filter((image) => image.afterParagraph === position)
                    .map((image) => (
                      <figure
                        key={image.id}
                        className={
                          image.alignment === "left"
                            ? "mr-auto w-2/3"
                            : image.alignment === "right"
                              ? "ml-auto w-2/3"
                              : "w-full"
                        }
                      >
                        {/* biome-ignore lint/performance/noImgElement: this private capability must not enter the image optimizer cache */}
                        <img
                          src={`${endpoint}/images/${encodeURIComponent(image.id)}`}
                          alt={image.alt}
                          referrerPolicy="no-referrer"
                          className="h-auto max-h-96 w-full rounded-control object-contain"
                        />
                        {image.caption && (
                          <figcaption className="mt-2 whitespace-pre-wrap break-words text-sm text-fg-secondary">
                            {image.caption}
                          </figcaption>
                        )}
                      </figure>
                    ))}
                </Fragment>
              ))}
          </div>
        ) : (
          <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
            {review.preview.body}
          </p>
        )}
        {review.preview.coverUrl && (
          // The URL is built locally from this capability, never from an external response.
          // biome-ignore lint/performance/noImgElement: the private API requires the bearer path; Next image optimization must not cache it
          <img
            src={`${endpoint}/cover`}
            alt={t("coverAlt")}
            referrerPolicy="no-referrer"
            className="mt-4 h-auto max-h-96 w-full rounded-control object-contain"
          />
        )}
        {review.preview.videoUrl && (
          // biome-ignore lint/a11y/useMediaCaption: Uploaded clips have no caption track in this milestone; the written draft remains visible above.
          <video
            src={`${endpoint}/video`}
            controls
            preload="none"
            playsInline
            aria-label={t("videoLabel")}
            className="mt-4 max-h-96 w-full rounded-control bg-surface"
          />
        )}
      </Card>
      {document ? (
        <section aria-label={tw("pdf")} className="space-y-4">
          {review.status === "pending" && (
            <p className="text-sm text-fg-secondary">{tw("selectPage")}</p>
          )}
          {document.slides.map((slide, index) => {
            const label = tw("page", { number: index + 1 });
            const reference = `${label} · LinkedIn`;
            const src = `${endpoint}/linkedin/${index}`;
            return (
              <figure key={src} className="space-y-2">
                {/* biome-ignore lint/performance/noImgElement: this private capability must stay out of the image optimizer cache. */}
                <img
                  src={src}
                  alt={slide.text ? `${label} · ${slide.text}` : label}
                  className="max-h-[70vh] w-full rounded-control object-contain"
                  referrerPolicy="no-referrer"
                  onLoad={() => setImages((prev) => ({ ...prev, [index]: true }))}
                  onError={() => setImages((prev) => ({ ...prev, [index]: false }))}
                />
                <figcaption className="text-center text-sm text-fg-secondary">
                  {images[index] === false && (
                    <p className="text-danger" role="alert">
                      {tw("pageFailed")}
                    </p>
                  )}
                  {review.status === "pending" ? (
                    <Button
                      className="min-h-11"
                      variant={target === reference ? "primary" : "secondary"}
                      disabled={busy}
                      aria-pressed={target === reference}
                      onClick={() => setTarget(target === reference ? null : reference)}
                    >
                      {label}
                    </Button>
                  ) : (
                    label
                  )}
                </figcaption>
              </figure>
            );
          })}
        </section>
      ) : (
        <section aria-labelledby="channels-title">
          <h2 id="channels-title" className="mb-3 text-lg font-semibold text-fg">
            {t("channels")}
          </h2>
          <div className="space-y-3">
            {review.preview.channels.map((channel, channelIndex) => (
              <Card key={`${channel.platform}:${channel.name}:${channel.body}`}>
                <h3 className="text-sm font-semibold text-fg">
                  {platformName(channel.platform)} · {channel.name}
                </h3>
                {channel.instagram && (
                  <div className="mt-3 space-y-3">
                    <p className="text-sm font-medium">{tw(channel.instagram.format)}</p>
                    {channel.instagram.caption && (
                      <p className="whitespace-pre-wrap break-words text-sm">
                        <span className="block font-medium">{tw("storyCaption")}</span>
                        {channel.instagram.caption}
                      </p>
                    )}
                    {review.status === "pending" && channel.instagram.format !== "reel" && (
                      <p className="text-xs text-fg-secondary">{tw("selectHint")}</p>
                    )}
                    {channel.instagram.assets.map((asset, index) => {
                      const format = channel.instagram?.format;
                      const label =
                        format === "reel"
                          ? tw("reel")
                          : tw(format === "carousel" ? "slide" : "frame", { number: index + 1 });
                      const reference = `${label} · ${channel.name}`;
                      // Never let an API-supplied URL send the reader to a third party.
                      const src = `${endpoint}/instagram/${channelIndex}/${index}`;
                      return (
                        <figure key={src} className="space-y-2">
                          {asset.mimeType === "video/mp4" ? (
                            // biome-ignore lint/a11y/useMediaCaption: these are the actual reviewed clips, with no separate caption track.
                            <video
                              src={src}
                              aria-label={label}
                              playsInline
                              controls
                              preload="metadata"
                              className="max-h-[65vh] w-full rounded-control"
                            />
                          ) : (
                            // biome-ignore lint/performance/noImgElement: this bearer path must stay out of the image optimizer cache.
                            <img
                              src={src}
                              alt={label}
                              referrerPolicy="no-referrer"
                              className="max-h-[65vh] w-full rounded-control object-contain"
                            />
                          )}
                          {format !== "reel" && (
                            <figcaption className="text-center text-xs text-fg-secondary">
                              {review.status === "pending" ? (
                                <Button
                                  className="min-h-11"
                                  variant={target === reference ? "primary" : "secondary"}
                                  disabled={busy}
                                  aria-pressed={target === reference}
                                  onClick={() => setTarget(target === reference ? null : reference)}
                                >
                                  {label}
                                </Button>
                              ) : (
                                label
                              )}
                            </figcaption>
                          )}
                        </figure>
                      );
                    })}
                  </div>
                )}
                <p className="mt-3 whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
                  {channel.instagram?.format === "stories" && (
                    <span className="block font-medium">{tw("manualCaption")}</span>
                  )}
                  {channel.body}
                </p>
              </Card>
            ))}
          </div>
        </section>
      )}
      {review.status === "pending" ? (
        <Card>
          <h2 className="text-lg font-semibold text-fg">{t("decisionTitle")}</h2>
          <p className="mt-2 text-sm text-fg-secondary">
            {document ? tw("pdfDecision") : t("decisionHint")}
          </p>
          <div className="mt-4">
            {target && (
              <p className="mb-2 break-words text-sm font-semibold text-accent">{target}</p>
            )}
            <Textarea
              label={t("commentLabel")}
              value={comment}
              onChange={(event) => setComment(event.target.value)}
              maxLength={Math.max(0, 2000 - prefix.length)}
              disabled={busy}
              rows={4}
            />
          </div>
          {actionError && (
            <p role="alert" className="mt-3 text-sm text-danger">
              {actionError}
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-3">
            <Button
              className="min-h-11"
              disabled={busy || !ready}
              onClick={() => void submit("approved")}
            >
              {busy ? t("sending") : document ? tw("approvePdf") : t("approve")}
            </Button>
            <Button
              variant="secondary"
              className="min-h-11"
              disabled={busy}
              onClick={() => void submit("changes_requested")}
            >
              {t("requestChanges")}
            </Button>
          </div>
        </Card>
      ) : (
        <Card role="status">
          <h2 className="text-lg font-semibold text-fg">
            {t(review.status === "approved" ? "approvedTitle" : "changesTitle")}
          </h2>
          <p className="mt-2 text-sm text-fg-secondary">{t("recordedHint")}</p>
          {review.comment && (
            <p className="mt-3 whitespace-pre-wrap break-words text-sm text-fg">{review.comment}</p>
          )}
        </Card>
      )}
    </div>
  );
}
