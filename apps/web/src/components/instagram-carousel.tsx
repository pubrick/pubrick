"use client";

import {
  type InstagramCarousel as CarouselRecord,
  type InstagramCarouselSlide,
  type LinkedinDocument,
  INSTAGRAM_CAROUSEL_LIMITS as limits,
} from "@pubrick/shared";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, apiBlob, errorMessage } from "@/lib/api";
import {
  buildCarouselZip,
  CarouselTextOverflowError,
  renderCarouselSlide,
} from "@/lib/instagram-carousel-export";
import { seedInstagramCarousel } from "@/lib/instagram-carousel-seed";
import { connectedPages, type PageCandidate } from "@/lib/linkedin";
import { InstagramNativeHandoff, type NativeHandoffProps } from "./instagram-native-handoff";
import {
  downloadStudioFile,
  StudioMediaPicker,
  useStudioNavigationGuard,
} from "./instagram-studio-controls";
import { LinkedInPublishing } from "./linkedin-document-publishing";

type LinkedInOptions = {
  canApprove: boolean;
  review?: (
    revision: number,
    editsPending: boolean,
    onBlocked: (blocked: boolean) => void,
  ) => ReactNode;
};
type Props = NativeHandoffProps & {
  onOpen?: (format: "carousel" | "linkedin") => void;
  linkedin?: LinkedInOptions;
  contentId: string;
  brandId: string;
  title: string | null;
  body: string;
};
type Draft = Pick<CarouselRecord, "caption" | "slides">;

export function InstagramCarousel(props: Props) {
  return <CarouselCard key={props.contentId + props.brandId} {...props} />;
}

export function LinkedInDocumentCard(
  props: Omit<Props, keyof NativeHandoffProps> & { linkedin: LinkedInOptions },
) {
  return <CarouselCard key={props.contentId + props.brandId} {...props} />;
}

function CarouselCard(props: Props) {
  const label = useTranslations(props.linkedin ? "LinkedInDocument" : "InstagramCarousel");

  const [opened, setOpened] = useState(false);
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{label("title")}</h2>
          <p className="text-sm text-fg-secondary">{label("hint")}</p>
        </div>
        {!opened && (
          <Button
            variant="secondary"
            onClick={() => {
              props.onOpen?.(props.linkedin ? "linkedin" : "carousel");
              setOpened(true);
            }}
          >
            {label("open")}
          </Button>
        )}
      </div>
      {opened && <CarouselEditor {...props} />}
    </Card>
  );
}

function SlidePreview({
  previewPath,
  slide,
  position,
  total,
}: {
  previewPath?: string;
  slide: InstagramCarouselSlide;
  position: number;
  total: number;
}) {
  const t = useTranslations("InstagramCarousel");
  const te = useTranslations("Errors");
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<{
    src: string;
    previewPath?: string;
    slide: InstagramCarouselSlide;
    position: number;
    total: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the explicit retry counter restarts this request after failure.
  useEffect(() => {
    let active = true;
    let url: string | undefined;
    setError(null);
    const timer = window.setTimeout(async () => {
      try {
        const image = previewPath
          ? await apiBlob(previewPath)
          : await renderCarouselSlide(slide, position, total);
        if (!active) return;
        url = URL.createObjectURL(image);
        setPreview({ previewPath, src: url, slide, position, total });
      } catch (cause) {
        if (active)
          setError(
            cause instanceof CarouselTextOverflowError
              ? t("textOverflow", { position })
              : errorMessage(
                  cause,
                  slide.mediaId ? t("photoFailed", { position }) : t("previewFailed", { position }),
                  te,
                ),
          );
      }
    }, 180);
    return () => {
      active = false;
      window.clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [previewPath, slide, position, total, attempt, t, te]);
  const ready =
    preview?.slide === slide &&
    preview.previewPath === previewPath &&
    preview.position === position &&
    preview.total === total;
  return (
    <div className="mx-auto flex aspect-[4/5] w-full max-w-80 items-center justify-center overflow-hidden rounded-control border border-border bg-bg-sunken">
      {error ? (
        <div className="space-y-2 p-4">
          <p role="alert">{error}</p>
          <Button variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
            {t("retry")}
          </Button>
        </div>
      ) : ready ? (
        // biome-ignore lint/performance/noImgElement: this is a client-rendered JPEG blob URL
        <img
          className="h-full w-full object-contain"
          src={preview.src}
          alt={t("preview", { position, total, text: slide.text })}
        />
      ) : (
        <span className="text-sm text-fg-secondary">{t("rendering")}</span>
      )}
    </div>
  );
}

function CarouselEditor({
  contentId,
  brandId,
  title,
  body,
  destinations,
  onPrepared,
  onSaved,
  linkedin,
}: Props) {
  const t = useTranslations("InstagramCarousel");
  const te = useTranslations("Errors");
  const pdf = useTranslations("LinkedInDocument");
  const instagramPath = `/api/content/${contentId}/instagram-carousel`;
  const isPdf = !!linkedin;
  const path = isPdf ? `/api/content/${contentId}/linkedin-document` : instagramPath;
  const [documentTitle, setDocumentTitle] = useState("");
  const [pages, setPages] = useState<ReturnType<typeof connectedPages>>([]);
  const [pageUrn, setPageUrn] = useState("");
  const [reviewBlocked, setReviewBlocked] = useState(!!linkedin?.review);
  const [copied, setCopied] = useState(false);
  const [fromInstagram, setFromInstagram] = useState(false);
  type RecordData = CarouselRecord | LinkedinDocument;
  const source = useRef({ title, body });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<RecordData | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<
    "save" | "export" | "upload" | "prepare" | "review" | "copy" | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const actionLock = useRef(false);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the explicit retry counter restarts this request after failure.
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void Promise.all([
      api<RecordData | null>(path),
      isPdf ? api<PageCandidate[]>(`/api/channels?brandId=${brandId}`) : [],
    ])
      .then(async ([value, channels]) => {
        if (!active) return;
        const original = isPdf && !value ? await api<CarouselRecord | null>(instagramPath) : null;
        const initial = value ?? original;
        if (!active) return;
        setSaved(value);
        setFromInstagram(!!original);
        setCopied(false);
        if (isPdf) {
          setPages(connectedPages(channels));
          const stored = value && "documentTitle" in value ? value : null;
          setDocumentTitle(
            stored?.documentTitle ??
              (source.current.title || original?.slides[0]?.text || "").slice(0, 58),
          );
          setPageUrn(stored?.pageUrn ?? "");
        }
        setDraft(
          initial
            ? { caption: initial.caption, slides: initial.slides }
            : seedInstagramCarousel(source.current.title, source.current.body),
        );
        setConflict(false);
        setSelected(0);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause, t("loadFailed"), te));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [path, brandId, instagramPath, isPdf, reload, t, te]);
  const document = saved && "documentTitle" in saved ? saved : null;
  const selectedPage = pages.find((p) => p.urn === pageUrn);
  const missingPage = !!pageUrn && !selectedPage;
  const pageRenamed =
    !!document &&
    document.pageUrn === pageUrn &&
    !!selectedPage &&
    document.pageName !== selectedPage.name;
  const dirty =
    !!draft &&
    (!saved ||
      saved.caption !== draft.caption ||
      saved.slides !== draft.slides ||
      (!!document &&
        (documentTitle !== document.documentTitle ||
          (pageUrn || null) !== document.pageUrn ||
          pageRenamed)));
  useStudioNavigationGuard(dirty, t("leave"));
  function patchSlide(change: Partial<Pick<InstagramCarouselSlide, "text" | "mediaId">>) {
    setDraft(
      (current) =>
        current && {
          ...current,
          slides: current.slides.map((s, i) => (i === selected ? { ...s, ...change } : s)),
        },
    );
  }
  function move(delta: number) {
    if (!draft) return;
    const slides = [...draft.slides];
    slides.splice(selected + delta, 0, ...slides.splice(selected, 1));
    setDraft({ ...draft, slides });
    setSelected(selected + delta);
  }
  async function save() {
    if (!draft || actionLock.current) return;
    actionLock.current = true;
    setBusy("save");
    setError(null);
    try {
      const value = await api<RecordData>(path, {
        method: "PUT",
        body: JSON.stringify({
          expectedRevision: saved?.revision ?? 0,
          ...(isPdf ? { documentTitle: documentTitle.trim(), pageUrn: pageUrn || null } : {}),
          caption: draft.caption,
          slides: draft.slides,
        }),
      });
      if (!live.current) return;
      setSaved(value);
      setDraft({ caption: value.caption, slides: value.slides });
      if ("documentTitle" in value) {
        setDocumentTitle(value.documentTitle);
        if (value.pageUrn && value.pageName) {
          const { pageUrn: urn, pageName: name } = value;
          setPages((current) => current.map((page) => (page.urn === urn ? { urn, name } : page)));
        }
        setFromInstagram(false);
        setCopied(false);
      } else await onSaved?.();
    } catch (cause) {
      if (!live.current) return;
      if (cause instanceof ApiError && cause.code === "channel_not_found")
        setPages((current) => current.filter((page) => page.urn !== pageUrn));
      if (
        cause instanceof ApiError &&
        (cause.code === "instagram_carousel_changed" || cause.code === "linkedin_document_changed")
      )
        setConflict(true);
      setError(errorMessage(cause, t("saveFailed"), te));
    } finally {
      actionLock.current = false;
      if (live.current) setBusy(null);
    }
  }
  async function checkDocument(action: "review" | "export", revision: number) {
    await api(`${path}/${action}`, {
      method: "POST",
      body: JSON.stringify({ expectedRevision: revision }),
    });
  }
  async function copyPost() {
    if (!draft || !document?.reviewed || actionLock.current || dirty || missingPage || conflict)
      return;
    actionLock.current = true;
    setBusy("copy");
    setError(null);
    try {
      await checkDocument("export", document.revision);
      if (!live.current) return;
      try {
        await navigator.clipboard.writeText(draft.caption);
        if (live.current) setCopied(true);
      } catch {
        if (live.current) setError(pdf("copyFailed"));
      }
    } catch (cause) {
      if (!live.current) return;
      if (cause instanceof ApiError && cause.code === "channel_not_found")
        setPages((current) => current.filter((page) => page.urn !== pageUrn));
      if (cause instanceof ApiError && cause.code === "linkedin_document_changed")
        setConflict(true);
      setError(errorMessage(cause, pdf("failed"), te));
    } finally {
      actionLock.current = false;
      if (live.current) setBusy(null);
    }
  }
  async function download(review = false) {
    if (!draft || actionLock.current) return;
    actionLock.current = true;
    setBusy(review ? "review" : "export");
    setError(null);
    try {
      if (document) {
        if (review) {
          await checkDocument("review", document.revision);
          if (live.current) setSaved({ ...document, reviewed: true });
        } else {
          const file = await apiBlob(`${path}/pdf`, {
            method: "POST",
            body: JSON.stringify({ expectedRevision: document.revision }),
          });
          if (live.current)
            downloadStudioFile(file, `linkedin-${contentId}-v${document.revision}.pdf`);
        }
        return;
      }
      const images: Blob[] = [];
      for (const [i, slide] of draft.slides.entries()) {
        try {
          images.push(await renderCarouselSlide(slide, i + 1, draft.slides.length));
        } catch (cause) {
          if (live.current) {
            setSelected(i);
            setError(
              cause instanceof CarouselTextOverflowError
                ? t("textOverflow", { position: i + 1 })
                : errorMessage(
                    cause,
                    slide.mediaId
                      ? t("photoFailed", { position: i + 1 })
                      : t("previewFailed", { position: i + 1 }),
                    te,
                  ),
            );
          }
          return;
        }
        if (!live.current) return;
      }
      const zip = await buildCarouselZip(images, draft.caption);
      if (!live.current) return;
      downloadStudioFile(zip, `instagram-carousel-${contentId}.zip`);
    } catch (cause) {
      if (!live.current) return;
      if (cause instanceof ApiError && cause.code === "channel_not_found")
        setPages((current) => current.filter((page) => page.urn !== pageUrn));
      if (cause instanceof ApiError && cause.code === "linkedin_document_changed")
        setConflict(true);
      setError(errorMessage(cause, isPdf ? pdf("failed") : t("downloadFailed"), te));
    } finally {
      actionLock.current = false;
      if (live.current) setBusy(null);
    }
  }
  const alert = error && (
    <p role="alert" className="text-sm text-danger">
      {error}
    </p>
  );
  if (!draft)
    return (
      <div>
        {alert}
        {loading ? (
          <p role="status">{t("loading")}</p>
        ) : (
          <Button variant="secondary" onClick={() => setReload((r) => r + 1)}>
            {t("retry")}
          </Button>
        )}
      </div>
    );
  const slide = draft.slides[selected];
  if (!slide) return <p role="alert">{t("loadFailed")}</p>;
  const count = draft.slides.length;
  const incomplete = draft.slides.some((s) => !s.text.trim() && !s.mediaId);
  const locked = !!busy || loading;
  const awaitingGuest = reviewBlocked && !document?.deliveryItemId;
  return (
    <div className="space-y-4">
      {linkedin && (
        <>
          {fromInstagram && <p className="text-sm text-fg-secondary">{pdf("source")}</p>}
          <div className="grid gap-3 md:grid-cols-2">
            <Input
              required
              label={pdf("documentTitle")}
              maxLength={58}
              value={documentTitle}
              disabled={locked}
              onChange={(e) => setDocumentTitle(e.target.value)}
            />
            <Select
              label={pdf("page")}
              value={pageUrn}
              disabled={locked}
              onChange={(e) => setPageUrn(e.target.value)}
            >
              <option value="">{pdf("manual")}</option>
              {missingPage && (
                <option disabled value={pageUrn}>
                  {document?.pageUrn === pageUrn ? document.pageName : null} ·{" "}
                  {pageUrn.split(":").pop()}
                </option>
              )}
              {pages.map((page) => (
                <option key={page.urn} value={page.urn}>
                  {page.name} · {page.urn.split(":").pop()}
                </option>
              ))}
            </Select>
          </div>
          {missingPage && (
            <p role="alert" className="text-sm text-danger">
              {pdf("unavailable")}
            </p>
          )}
        </>
      )}
      <nav className="flex gap-2 overflow-x-auto pb-2" aria-label={t("slides")}>
        {draft.slides.map((entry, index) => (
          <button
            type="button"
            key={entry.id}
            className={`w-24 shrink-0 rounded-control border p-1.5 text-left text-xs ${index === selected ? "border-accent bg-bg-sunken" : "border-border bg-panel"}`}
            disabled={locked}
            aria-current={index === selected ? "step" : undefined}
            aria-label={t("slide", { position: index + 1, total: count })}
            onClick={() => setSelected(index)}
          >
            {entry.mediaId ? (
              // biome-ignore lint/performance/noImgElement: authenticated brand thumbnail; the full-size preview below shows the final crop
              <img
                src={`/api/media/${entry.mediaId}/file`}
                alt=""
                loading="lazy"
                className="h-10 w-full rounded-sm object-cover"
              />
            ) : (
              <span className="line-clamp-2 h-10 break-words leading-5">{entry.text || "—"}</span>
            )}
            <span className="mt-1 block font-medium tabular-nums">{index + 1}</span>
          </button>
        ))}
      </nav>
      <div className="grid gap-4 md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <div className="space-y-2">
          <SlidePreview
            previewPath={
              document && !dirty
                ? `${path}/preview/${document.revision}/${selected + 1}`
                : undefined
            }
            slide={slide}
            position={selected + 1}
            total={count}
          />
        </div>
        <div className="min-w-0 space-y-3">
          <h3 className="font-semibold">{t("slide", { position: selected + 1, total: count })}</h3>
          <Textarea
            label={t("text")}
            value={slide.text}
            maxLength={limits.slideText}
            disabled={locked}
            showCount
            onChange={(e) => patchSlide({ text: e.target.value })}
          />
          <StudioMediaPicker
            brandId={brandId}
            mediaId={slide.mediaId}
            disabled={locked}
            onChange={(mediaId) => patchSlide({ mediaId })}
            onUploading={(value) => setBusy(value ? "upload" : null)}
          />
          {busy === "upload" && <p role="status">{t("uploading")}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={locked || selected === 0}
              onClick={() => move(-1)}
            >
              {t("earlier")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={locked || selected === count - 1}
              onClick={() => move(1)}
            >
              {t("later")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={locked || count >= limits.maxSlides}
              onClick={() => {
                setDraft({
                  ...draft,
                  slides: [...draft.slides, { id: crypto.randomUUID(), text: "", mediaId: null }],
                });
                setSelected(count);
              }}
            >
              {t("add")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={locked || count <= limits.minSlides}
              onClick={() => {
                setDraft({ ...draft, slides: draft.slides.filter((_, i) => i !== selected) });
                setSelected(Math.min(selected, count - 2));
              }}
            >
              {t("remove")}
            </Button>
          </div>
        </div>
      </div>
      <Textarea
        label={isPdf ? pdf("caption") : t("caption")}
        value={draft.caption}
        maxLength={limits.caption}
        disabled={locked}
        showCount
        onChange={(e) => setDraft({ ...draft, caption: e.target.value })}
      />
      {alert}
      {conflict && (
        <Button variant="secondary" disabled={locked} onClick={() => setReload((r) => r + 1)}>
          {t("reload")}
        </Button>
      )}
      {incomplete && <p className="text-sm text-fg-secondary">{t("incomplete")}</p>}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          disabled={locked || !dirty || conflict || missingPage || (isPdf && !documentTitle.trim())}
          onClick={() => void save()}
        >
          {busy === "save" ? t("saving") : isPdf ? pdf("save") : t("save")}
        </Button>
        {linkedin?.canApprove && !document?.reviewed && (
          <Button
            variant="secondary"
            disabled={locked || dirty || conflict || incomplete || missingPage}
            onClick={() => void download(true)}
          >
            {busy === "review" ? pdf("checking") : pdf("approve")}
          </Button>
        )}
        <Button
          variant="secondary"
          disabled={
            locked ||
            incomplete ||
            (isPdf && (awaitingGuest || dirty || !document?.reviewed || conflict || missingPage))
          }
          onClick={() => void download()}
        >
          {isPdf
            ? busy === "export"
              ? pdf("exporting")
              : pdf("download")
            : busy === "export"
              ? t("exporting")
              : t("download")}
        </Button>
        <span role="status" className="text-sm text-fg-secondary">
          {dirty
            ? t("unsaved")
            : document
              ? document.reviewed
                ? pdf("approved")
                : pdf("pending")
              : t("saved")}
        </span>
      </div>
      {document &&
        !document.deliveryItemId &&
        linkedin?.review?.(
          document.revision,
          dirty || conflict || missingPage || locked,
          setReviewBlocked,
        )}
      {linkedin ? (
        document?.reviewed &&
        !awaitingGuest &&
        !dirty &&
        !missingPage &&
        !conflict && (
          <div className="space-y-2 text-sm">
            {document.pageUrn && (
              <LinkedInPublishing
                document={document}
                path={path}
                canPublish={linkedin.canApprove}
                busy={locked}
                onBusy={(v) => setBusy(v ? "prepare" : null)}
                onQueued={(deliveryItemId) => setSaved({ ...document, deliveryItemId })}
                onChanged={() => setConflict(true)}
              />
            )}
            <p>{pdf("handoff", { page: document.pageName ?? pdf("manualTarget") })}</p>
            {draft.caption && (
              <Button variant="secondary" disabled={locked} onClick={() => void copyPost()}>
                {copied ? pdf("copied") : pdf("copy")}
              </Button>
            )}
          </div>
        )
      ) : (
        <InstagramNativeHandoff
          contentId={contentId}
          format="carousel"
          revision={saved?.revision ?? 0}
          slides={draft.slides}
          destinations={destinations}
          onPrepared={onPrepared}
          disabled={dirty || conflict || incomplete}
          busy={locked}
          onBusy={(v) => setBusy(v ? "prepare" : null)}
        />
      )}
    </div>
  );
}
