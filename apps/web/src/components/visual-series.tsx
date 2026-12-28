"use client";

import {
  SERIES_LIMITS as limits,
  VISUAL_FORMATS,
  type VisualFormat,
  type VisualSeriesSource,
  visualSeriesCreateSchema,
} from "@pubrick/shared";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api, errorMessage } from "@/lib/api";
import { instagramSourceSeed } from "@/lib/instagram-source-seed";
import { StudioMediaPicker, useStudioNavigationGuard } from "./instagram-studio-controls";

type Props = {
  contentId: string;
  brandId: string;
  editsPending: boolean;
  onSaved: () => Promise<void>;
  children: (onOpen: (format: VisualFormat) => void) => ReactNode;
};

export function VisualSeries({ contentId, brandId, editsPending, onSaved, children }: Props) {
  const t = useTranslations("VisualSeries");
  const te = useTranslations("Errors");
  const [opened, setOpened] = useState<VisualFormat[]>([]);
  const [source, setSource] = useState<VisualSeriesSource | null>(null);
  const [created, setCreated] = useState<VisualFormat[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const path = `/api/content/${contentId}/visual-series`;
  const heading = useRef<HTMLHeadingElement>(null);
  const started = useRef(false);
  useEffect(() => {
    // Restore the reader's place when the long planner collapses on a phone.
    if (started.current && !loading && !source) heading.current?.focus();
  }, [source, loading]);
  async function start() {
    started.current = true;
    setLoading(true);
    setError("");
    setCreated([]);
    try {
      setSource(await api<VisualSeriesSource>(path));
    } catch (cause) {
      setError(errorMessage(cause, t("failed"), te));
    } finally {
      setLoading(false);
    }
  }
  function markOpen(format: VisualFormat) {
    // Reel and Stories share one editor. Switching away closes the previous project.
    setOpened((values) =>
      format === "reel" || format === "stories"
        ? [...values.filter((f) => f !== "reel" && f !== "stories"), format]
        : [...values, format],
    );
  }
  return (
    <>
      <Card role="region" aria-label={t("title")} className="space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-64">
            <h2 ref={heading} tabIndex={-1} className="scroll-mt-20 text-lg font-semibold">
              {t("title")}
            </h2>
            <p className="text-sm text-fg-secondary">{t("hint")}</p>
          </div>
          {!source && (
            <Button variant="secondary" disabled={loading || editsPending} onClick={start}>
              {loading ? t("loading") : t("open")}
            </Button>
          )}
        </div>
        {editsPending && <p role="status">{t("pending")}</p>}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        {created.length > 0 && (
          <p role="status">{t("created", { formats: created.map((f) => t(f)).join(", ") })}</p>
        )}
        {source && (
          <Planner
            source={source}
            opened={opened}
            brandId={brandId}
            path={path}
            editsPending={editsPending}
            close={() => setSource(null)}
            done={(formats) => {
              setCreated(formats);
              setSource(null);
              void onSaved().catch(() => setError(t("refresh")));
            }}
          />
        )}
      </Card>
      {/* Keep any individual edits mounted, but never offer to overwrite an open project. */}
      <div className={source || loading ? "hidden" : "contents"}>{children(markOpen)}</div>
    </>
  );
}

type Slide = { id: string; text: string; mediaId: string | null };

function Planner({
  source,
  opened,
  brandId,
  path,
  editsPending,
  close,
  done,
}: Pick<Props, "brandId" | "editsPending"> & {
  source: VisualSeriesSource;
  opened: VisualFormat[];
  path: string;
  close: () => void;
  done: (formats: VisualFormat[]) => void;
}) {
  const t = useTranslations("VisualSeries");
  const c = useTranslations("InstagramCarousel");
  const pdf = useTranslations("LinkedInDocument");
  const te = useTranslations("Errors");
  const available = VISUAL_FORMATS.filter((f) => !source.saved.includes(f) && !opened.includes(f));
  const controls = useRef<HTMLDivElement>(null);
  useEffect(() => {
    controls.current?.querySelector<HTMLElement>("input:enabled,button:enabled")?.focus();
  }, []);
  const [formats, setFormats] = useState<VisualFormat[]>(available);
  const [seed] = useState(() => instagramSourceSeed(source.title, source.body, limits));
  const [slides, setSlides] = useState<Slide[]>(() =>
    seed.texts.map((text, i) => ({
      text,
      id: crypto.randomUUID(),
      mediaId: i === 0 ? source.coverMediaId : null,
    })),
  );
  const [index, select] = useState(0);
  const [caption, setCaption] = useState(seed.caption);
  const [title, setTitle] = useState(() => {
    const name = source.title?.trim() || seed.texts[0] || "";
    return name.length <= 58 ? name : "";
  });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState("");
  const busy = saving || uploading;
  useStudioNavigationGuard(dirty || busy, t("leave"));
  const current = slides[index];
  if (!current) return null;
  const linkedin = formats.includes("linkedin");
  const input = visualSeriesCreateSchema.safeParse({
    expectedBodyRevision: source.bodyRevision,
    formats,
    caption,
    ...(linkedin ? { documentTitle: title } : {}),
    slides: slides.map(({ text, mediaId }) => ({ text, mediaId })),
  });
  function update(next: Slide[], position = index) {
    setDirty(true);
    setSlides(next);
    select(position);
  }
  function move(offset: number) {
    const next = slides.slice();
    const [entry] = next.splice(index, 1);
    if (!entry) return;
    next.splice(index + offset, 0, entry);
    update(next, index + offset);
  }
  function patch(changes: Partial<Pick<Slide, "text" | "mediaId">>) {
    update(slides.map((s, i) => (i === index ? { ...s, ...changes } : s)));
  }
  async function save() {
    if (!input.success || editsPending || busy) return;
    setSaving(true);
    setError("");
    try {
      await api(path, { method: "POST", body: JSON.stringify(input.data) });
      done(formats);
    } catch (cause) {
      setError(errorMessage(cause, t("failed"), te));
      setSaving(false);
    }
  }
  const empty = slides.findIndex((s) => !s.mediaId && !s.text.trim());
  return (
    <div ref={controls} className="space-y-4">
      <fieldset className="grid gap-2 sm:grid-cols-2" disabled={busy}>
        <legend className="mb-2 font-semibold">{t("formats")}</legend>
        {VISUAL_FORMATS.map((f) => (
          <label
            key={f}
            className="flex items-center gap-2 rounded-control border border-border p-2 text-sm"
          >
            <input
              type="checkbox"
              className="size-4 accent-accent"
              disabled={!available.includes(f)}
              checked={formats.includes(f)}
              onChange={() => {
                setDirty(true);
                setFormats(formats.includes(f) ? formats.filter((v) => v !== f) : [...formats, f]);
              }}
            />
            {t(f)}
            {!available.includes(f) && (
              <span className="ml-auto text-fg-secondary">
                {source.saved.includes(f) ? c("saved") : t("editing")}
              </span>
            )}
          </label>
        ))}
      </fieldset>
      {available.length === 0 ? (
        <p>{t("full")}</p>
      ) : (
        <>
          <p className="text-sm text-fg-secondary">{t("outline")}</p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {slides.map((slide, i) => (
              <button
                type="button"
                key={slide.id}
                aria-pressed={i === index}
                aria-label={c("slide", { position: i + 1, total: slides.length })}
                className="min-w-0 space-y-1 rounded-control border border-border p-2 text-left text-sm aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent"
                disabled={busy}
                onClick={() => select(i)}
              >
                <span className="block font-semibold text-fg-secondary">{i + 1}</span>
                {slide.mediaId && (
                  // biome-ignore lint/performance/noImgElement: authenticated brand media
                  <img
                    alt=""
                    className="h-16 w-full rounded-control object-cover"
                    src={`/api/media/${slide.mediaId}/file`}
                  />
                )}
                {slide.text.trim() ? (
                  <span className="line-clamp-3 break-words">{slide.text}</span>
                ) : (
                  !slide.mediaId && <span className="text-danger">{t("empty")}</span>
                )}
              </button>
            ))}
          </div>
          <h3 className="font-semibold">
            {c("slide", { position: index + 1, total: slides.length })}
          </h3>
          <Textarea
            label={c("text")}
            showCount
            maxLength={limits.text}
            disabled={busy}
            value={current.text}
            onChange={(event) => patch({ text: event.target.value })}
          />
          <StudioMediaPicker
            brandId={brandId}
            mediaId={current.mediaId}
            disabled={busy}
            onUploading={setUploading}
            onChange={(mediaId) => patch({ mediaId })}
          />
          {uploading && <p role="status">{c("uploading")}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || !index}
              onClick={() => move(-1)}
            >
              {c("earlier")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || index === slides.length - 1}
              onClick={() => move(1)}
            >
              {c("later")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy || slides.length >= limits.max}
              onClick={() =>
                update(
                  [...slides, { id: crypto.randomUUID(), text: "", mediaId: null }],
                  slides.length,
                )
              }
            >
              {c("add")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={busy || slides.length <= limits.min}
              onClick={() =>
                update(
                  slides.filter((_, i) => i !== index),
                  Math.min(index, slides.length - 2),
                )
              }
            >
              {c("remove")}
            </Button>
          </div>
          <Textarea
            label={t("caption")}
            showCount
            maxLength={limits.caption}
            value={caption}
            disabled={busy}
            onChange={(event) => {
              setDirty(true);
              setCaption(event.target.value);
            }}
          />
          {linkedin && (
            <Input
              required
              label={pdf("documentTitle")}
              maxLength={58}
              value={title}
              disabled={busy}
              onChange={(event) => {
                setDirty(true);
                setTitle(event.target.value);
              }}
            />
          )}
          {!input.success && (
            <p role="status">
              {!formats.length
                ? t("choose")
                : empty >= 0
                  ? t("incomplete", { position: empty + 1 })
                  : t("needTitle")}
            </p>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {available.length > 0 && (
          <Button disabled={busy || !input.success || editsPending} onClick={save}>
            {saving ? c("saving") : t("create")}
          </Button>
        )}
        <Button
          variant="secondary"
          disabled={busy}
          onClick={() => {
            if (!dirty || window.confirm(t("leave"))) close();
          }}
        >
          {t("close")}
        </Button>
      </div>
    </div>
  );
}
