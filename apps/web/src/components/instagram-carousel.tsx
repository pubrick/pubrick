"use client";

import {
  type InstagramCarousel as CarouselRecord,
  type InstagramCarouselSlide,
  INSTAGRAM_CAROUSEL_LIMITS as limits,
  type MediaAssetDto,
} from "@pubrick/shared";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, errorMessage } from "@/lib/api";
import {
  buildCarouselZip,
  CarouselTextOverflowError,
  renderCarouselSlide,
} from "@/lib/instagram-carousel-export";
import { seedInstagramCarousel } from "@/lib/instagram-carousel-seed";

type Props = { contentId: string; brandId: string; title: string | null; body: string };
type Draft = Pick<CarouselRecord, "caption" | "slides">;

export function InstagramCarousel(props: Props) {
  return <CarouselCard key={props.contentId + props.brandId} {...props} />;
}

function CarouselCard(props: Props) {
  const t = useTranslations("InstagramCarousel");
  const [opened, setOpened] = useState(false);
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t("title")}</h2>
          <p className="text-sm text-fg-secondary">{t("hint")}</p>
        </div>
        {!opened && (
          <Button variant="secondary" onClick={() => setOpened(true)}>
            {t("open")}
          </Button>
        )}
      </div>
      {opened && <CarouselEditor {...props} />}
    </Card>
  );
}

function SlidePreview({
  slide,
  position,
  total,
}: {
  slide: InstagramCarouselSlide;
  position: number;
  total: number;
}) {
  const t = useTranslations("InstagramCarousel");
  const te = useTranslations("Errors");
  const [attempt, setAttempt] = useState(0);
  const [preview, setPreview] = useState<{
    src: string;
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
        const image = await renderCarouselSlide(slide, position, total);
        if (!active) return;
        url = URL.createObjectURL(image);
        setPreview({ src: url, slide, position, total });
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
  }, [slide, position, total, attempt, t, te]);
  const ready =
    preview?.slide === slide && preview.position === position && preview.total === total;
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

function PhotoPicker({
  brandId,
  mediaId,
  onChange,
  disabled,
  onUploading,
}: {
  brandId: string;
  mediaId: string | null;
  onChange: (id: string | null) => void;
  disabled: boolean;
  onUploading: (value: boolean) => void;
}) {
  const t = useTranslations("InstagramCarousel");
  const te = useTranslations("Errors");
  const [assets, setAssets] = useState<MediaAssetDto[]>([]);
  const [offset, setOffset] = useState(0);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const id = useId();
  const live = useRef(false);
  const uploadLock = useRef(false);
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
    void api<MediaAssetDto[]>(`/api/media?brandId=${brandId}${offset ? `&offset=${offset}` : ""}`)
      .then((page) => {
        if (!active) return;
        setAssets((previous) => [
          ...new Map(
            [...previous, ...page.filter((asset) => asset.kind === "image")].map((asset) => [
              asset.id,
              asset,
            ]),
          ).values(),
        ]);
        setMore(page.length === 100);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause, t("photosFailed"), te));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [brandId, offset, retry, t, te]);
  async function upload(file: File) {
    if (uploadLock.current) return;
    uploadLock.current = true;
    onUploading(true);
    setError(null);
    try {
      const body = new FormData();
      body.append("file", file);
      const asset = await api<MediaAssetDto>(`/api/media?brandId=${brandId}`, {
        method: "POST",
        body,
      });
      if (!live.current) return;
      setAssets((previous) => [asset, ...previous.filter((a) => a.id !== asset.id)]);
      onChange(asset.id);
    } catch (cause) {
      if (live.current) setError(errorMessage(cause, t("uploadFailed"), te));
    } finally {
      uploadLock.current = false;
      if (live.current) onUploading(false);
    }
  }
  return (
    <div className="space-y-2">
      <Select
        label={t("photo")}
        value={mediaId ?? ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value || null)}
      >
        <option value="">{t("noPhoto")}</option>
        {mediaId && !assets.some((a) => a.id === mediaId) && (
          <option value={mediaId}>{t("selectedPhoto")}</option>
        )}
        {assets.map((asset) => (
          <option key={asset.id} value={asset.id}>
            {asset.name}
          </option>
        ))}
      </Select>
      <div className="flex flex-wrap items-center gap-3">
        <label className="text-sm font-medium" htmlFor={id}>
          {t("upload")}
        </label>
        <input
          id={id}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          disabled={disabled}
          className="max-w-full text-sm"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void upload(file);
          }}
        />
        {more && (
          <Button
            variant="ghost"
            disabled={disabled || loading}
            onClick={() => setOffset((o) => o + 100)}
          >
            {t("morePhotos")}
          </Button>
        )}
      </div>
      {error && (
        <div>
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
          <Button
            variant="ghost"
            disabled={disabled || loading}
            onClick={() => setRetry((r) => r + 1)}
          >
            {t("refreshPhotos")}
          </Button>
        </div>
      )}
    </div>
  );
}

function CarouselEditor({ contentId, brandId, title, body }: Props) {
  const t = useTranslations("InstagramCarousel");
  const te = useTranslations("Errors");
  const path = `/api/content/${contentId}/instagram-carousel`;
  const source = useRef({ title, body });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<CarouselRecord | null>(null);
  const [selected, setSelected] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<"save" | "export" | "upload" | null>(null);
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
    void api<CarouselRecord | null>(path)
      .then((value) => {
        if (!active) return;
        setSaved(value);
        setDraft(
          value
            ? { caption: value.caption, slides: value.slides }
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
  }, [path, reload, t, te]);
  const dirty =
    !!draft && (!saved || saved.caption !== draft.caption || saved.slides !== draft.slides);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    const guardLink = (event: MouseEvent) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      )
        return;
      const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (
        !(link instanceof HTMLAnchorElement) ||
        link.hasAttribute("download") ||
        (link.target && link.target !== "_self")
      )
        return;
      const current = window.location;
      if (
        link.origin !== current.origin ||
        (link.pathname === current.pathname && link.search === current.search)
      )
        return;
      if (!window.confirm(t("leave"))) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", warn);
    // Capture before Next Link handles the click and starts a client-side navigation.
    document.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("click", guardLink, true);
    };
  }, [dirty, t]);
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
      const value = await api<CarouselRecord>(path, {
        method: "PUT",
        body: JSON.stringify({
          expectedRevision: saved?.revision ?? 0,
          caption: draft.caption,
          slides: draft.slides,
        }),
      });
      if (!live.current) return;
      setSaved(value);
      setDraft({ caption: value.caption, slides: value.slides });
    } catch (cause) {
      if (!live.current) return;
      if (cause instanceof ApiError && cause.code === "instagram_carousel_changed")
        setConflict(true);
      setError(errorMessage(cause, t("saveFailed"), te));
    } finally {
      actionLock.current = false;
      if (live.current) setBusy(null);
    }
  }
  async function download() {
    if (!draft || actionLock.current) return;
    actionLock.current = true;
    setBusy("export");
    setError(null);
    try {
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
      const url = URL.createObjectURL(zip);
      const link = document.createElement("a");
      link.href = url;
      link.download = `instagram-carousel-${contentId}.zip`;
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch (cause) {
      if (live.current) setError(errorMessage(cause, t("downloadFailed"), te));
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
  return (
    <div className="space-y-4">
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
          <SlidePreview slide={slide} position={selected + 1} total={count} />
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
          <PhotoPicker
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
        label={t("caption")}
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
        <Button disabled={locked || !dirty || conflict} onClick={() => void save()}>
          {busy === "save" ? t("saving") : t("save")}
        </Button>
        <Button variant="secondary" disabled={locked || incomplete} onClick={() => void download()}>
          {busy === "export" ? t("exporting") : t("download")}
        </Button>
        <span role="status" className="text-sm text-fg-secondary">
          {dirty ? t("unsaved") : t("saved")}
        </span>
      </div>
    </div>
  );
}
