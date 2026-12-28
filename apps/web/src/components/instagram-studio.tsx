"use client";
import {
  type InstagramStudioFormat as Format,
  INSTAGRAM_STUDIO_LIMITS as limits,
  type MediaAssetDto,
  type InstagramStudioShot as Shot,
  type InstagramStudio as Studio,
} from "@pubrick/shared";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

import { Textarea } from "@/components/ui/textarea";
import { ApiError, api, apiBlob, errorMessage } from "@/lib/api";
import { seedInstagramStudio } from "@/lib/instagram-studio-seed";
import { InstagramNativeHandoff, type NativeHandoffProps } from "./instagram-native-handoff";
import {
  downloadStudioFile,
  StudioMediaPicker,
  useStudioNavigationGuard,
} from "./instagram-studio-controls";

type Props = NativeHandoffProps & {
  onOpen?: (format: "reel" | "stories") => void;
  contentId: string;
  brandId: string;
  title: string | null;
  body: string;
};
type Draft = Pick<Studio, "caption" | "shots">;
export function InstagramStudio(props: Props) {
  return <StudioCard key={props.contentId + props.brandId} {...props} />;
}
function StudioCard(props: Props) {
  const t = useTranslations("InstagramStudio");
  const [format, setFormat] = useState<Format | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  useStudioNavigationGuard(dirty, t("leave"));
  function choose(next: Format) {
    if (next === format || busy) return;
    if (dirty && !window.confirm(t("leave"))) return;
    setDirty(false);
    props.onOpen?.(next);
    setFormat(next);
  }
  return (
    <Card role="region" aria-label={t("title")} className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t("title")}</h2>
          <p className="text-sm text-fg-secondary">{t("hint")}</p>
        </div>
        <div className="flex gap-2">
          {(["reel", "stories"] as const).map((f) => (
            <Button
              key={f}
              variant={f === format ? "primary" : "secondary"}
              aria-pressed={f === format}
              disabled={busy}
              onClick={() => choose(f)}
            >
              {t(f)}
            </Button>
          ))}
        </div>
      </div>
      {format && (
        <StudioEditor key={format} {...props} format={format} onDirty={setDirty} onBusy={setBusy} />
      )}
    </Card>
  );
}

function ShotPreview({ shot, format }: { shot: Shot; format: Format }) {
  const t = useTranslations("InstagramStudio");
  const te = useTranslations("Errors");
  const [asset, setAsset] = useState<MediaAssetDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry explicitly reloads metadata after a failed lookup.
  useEffect(() => {
    let current = true;
    setAsset(null);
    setError(null);
    if (shot.mediaId)
      void api<MediaAssetDto>(`/api/media/${shot.mediaId}`)
        .then((value) => {
          if (current) setAsset(value);
        })
        .catch((cause) => {
          if (current) setError(errorMessage(cause, t("previewError"), te));
        });
    return () => {
      current = false;
    };
  }, [shot.mediaId, attempt, t, te]);
  const ready = !!asset && asset.id === shot.mediaId;
  return (
    <div className="space-y-2">
      <div className="relative mx-auto flex aspect-[9/16] w-full max-w-60 items-center justify-center overflow-hidden rounded-control border border-border bg-bg-sunken">
        {error ? (
          <div className="space-y-2 p-3">
            <p role="alert">{error}</p>
            <Button variant="secondary" onClick={() => setAttempt((a) => a + 1)}>
              {t("retry")}
            </Button>
          </div>
        ) : ready && asset.kind === "video" ? (
          // biome-ignore lint/a11y/useMediaCaption: this is a source clip preview; the editable caption is overlaid below.
          <video
            src={`/api/media/${asset.id}/file`}
            key={asset.id}
            controls
            playsInline
            preload="metadata"
            className="h-full w-full object-cover"
            aria-label={asset.name}
            onError={() => setError(t("previewError"))}
          />
        ) : ready ? (
          // biome-ignore lint/performance/noImgElement: authenticated organization media
          <img
            src={`/api/media/${asset.id}/file`}
            alt={asset.name}
            className="h-full w-full object-cover"
            onError={() => setError(t("previewError"))}
          />
        ) : (
          <p className="p-3 text-center text-sm text-fg-secondary">
            {shot.mediaId ? t("loading") : t("chooseMedia")}
          </p>
        )}
        {shot.text && !error && (
          <span className="pointer-events-none absolute inset-x-3 bottom-[19%] whitespace-pre-line break-words rounded-sm bg-panel px-2 py-1 text-center text-sm text-fg">
            {shot.text}
          </span>
        )}
      </div>
      <p className="text-center text-xs text-fg-secondary">{t("sourcePreview")}</p>
      {ready && asset.kind === "image" && format === "stories" && (
        <p className="text-xs text-fg-secondary">{t("stillDuration")}</p>
      )}
    </div>
  );
}

function StudioEditor({
  contentId,
  brandId,
  title,
  body,
  format,
  onDirty,
  onBusy,
  destinations,
  onPrepared,
  onSaved,
}: Props & {
  format: Format;
  onDirty: (value: boolean) => void;
  onBusy: (value: boolean) => void;
}) {
  const t = useTranslations("InstagramStudio");
  const te = useTranslations("Errors");
  const path = `/api/content/${contentId}/instagram-studio/${format}`;
  const source = useRef({ title, body });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saved, setSaved] = useState<Studio | null>(null);
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState<"save" | "upload" | "export" | "prepare" | null>(null);
  const [loading, setLoading] = useState(true);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const live = useRef(false);
  const locked = useRef(false);
  const activeExport = useRef<AbortController | null>(null);
  const dirty =
    !!draft && (!saved || draft.caption !== saved.caption || draft.shots !== saved.shots);
  useEffect(() => {
    onDirty(dirty);
  }, [onDirty, dirty]);
  useEffect(() => {
    onBusy(!!busy);
  }, [onBusy, busy]);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      activeExport.current?.abort();
    };
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Retry and Replace load the saved project again.
  useEffect(() => {
    let current = true;
    setLoading(true);
    setError(null);
    void api<Studio | null>(path)
      .then((value) => {
        if (!current) return;
        setSaved(value);
        setDraft(
          value
            ? { caption: value.caption, shots: value.shots }
            : seedInstagramStudio(source.current.title, source.current.body),
        );
        setSelected(0);
        setConflict(false);
      })
      .catch((cause) => {
        if (current) setError(errorMessage(cause, t("loadFailed"), te));
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [path, reload, t, te]);
  function patch(change: Partial<Omit<Shot, "id">>) {
    setDraft(
      (current) =>
        current && {
          ...current,
          shots: current.shots.map((s, i) => (i === selected ? { ...s, ...change } : s)),
        },
    );
  }
  function move(delta: number) {
    if (!draft) return;
    const shots = [...draft.shots];
    shots.splice(selected + delta, 0, ...shots.splice(selected, 1));
    setDraft({ ...draft, shots });
    setSelected(selected + delta);
  }
  async function submit(action: "save" | "export") {
    if (!draft || locked.current || busy || conflict) return;
    locked.current = true;
    setBusy(action);
    setError(null);
    const expectedRevision = saved?.revision ?? 0;
    try {
      if (action === "save") {
        const value = await api<Studio>(path, {
          method: "PUT",
          body: JSON.stringify({ expectedRevision, caption: draft.caption, shots: draft.shots }),
        });
        if (live.current) {
          setSaved(value);
          setDraft({ caption: value.caption, shots: value.shots });
          await onSaved?.();
        }
      } else {
        activeExport.current = new AbortController();
        const file = await apiBlob(`${path}/export`, {
          method: "POST",
          body: JSON.stringify({ expectedRevision }),
          signal: activeExport.current.signal,
        });
        if (live.current) downloadStudioFile(file, `instagram-${format}-${contentId}.zip`);
      }
    } catch (cause) {
      if (!live.current) return;
      if (
        cause instanceof ApiError &&
        cause.code === "instagram_studio_text_overflow" &&
        cause.shotNumber &&
        cause.shotNumber <= draft.shots.length
      ) {
        setSelected(cause.shotNumber - 1);
        setError(t("overflow", { n: cause.shotNumber }));
        return;
      }
      if (cause instanceof ApiError && cause.code === "instagram_studio_changed") setConflict(true);
      setError(errorMessage(cause, t(action === "save" ? "saveFailed" : "downloadFailed"), te));
    } finally {
      activeExport.current = null;
      locked.current = false;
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
  const shot = draft.shots[selected];
  if (!shot) return <p role="alert">{t("loadFailed")}</p>;
  const blocked = !!busy || loading;
  const count = draft.shots.length;
  const incomplete = draft.shots.some((s) => !s.mediaId);
  // Twelve explicit lines cannot fit the 270px safe area at the renderer’s minimum 32px type.
  // Font-dependent wrapping is checked by the actual renderer at export.
  const overflow = draft.shots.findIndex((s) => s.text.trim().split(/\r\n|[\r\n]/).length >= 12);
  return (
    <div className="space-y-4">
      <nav aria-label={t("shotList")} className="flex gap-2 overflow-x-auto pb-2">
        {draft.shots.map((s, i) => (
          <button
            type="button"
            className={`max-w-40 shrink-0 rounded-control border p-2 text-left text-sm ${i === selected ? "border-accent bg-bg-sunken" : "border-border bg-panel"}`}
            key={s.id}
            disabled={blocked}
            aria-current={i === selected ? "step" : undefined}
            aria-label={t("shotNumber", { n: i + 1 })}
            onClick={() => setSelected(i)}
          >
            <span className="block font-medium">{t("shotNumber", { n: i + 1 })}</span>
            <span className="line-clamp-1 text-xs text-fg-secondary">
              {s.direction || s.text || t("seconds", { n: s.durationSeconds })}
            </span>
          </button>
        ))}
      </nav>
      <div className="grid gap-4 md:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
        <ShotPreview shot={shot} format={format} />
        <div className="min-w-0 space-y-3">
          <Textarea
            label={t("text")}
            showCount
            maxLength={limits.shotText}
            value={shot.text}
            disabled={blocked}
            onChange={(e) => patch({ text: e.target.value })}
          />
          <Textarea
            label={t("direction")}
            maxLength={limits.direction}
            value={shot.direction}
            disabled={blocked}
            onChange={(e) => patch({ direction: e.target.value })}
          />
          <label className="flex flex-wrap items-center gap-2 text-sm text-fg-secondary">
            {t("duration")}
            <select
              className="rounded-control border border-border-strong bg-panel px-2 py-1 text-fg"
              value={shot.durationSeconds}
              disabled={blocked}
              onChange={(e) => patch({ durationSeconds: Number(e.target.value) })}
            >
              {Array.from(
                { length: limits.maxSeconds - limits.minSeconds + 1 },
                (_, i) => limits.minSeconds + i,
              ).map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
          <StudioMediaPicker
            allowVideo
            brandId={brandId}
            mediaId={shot.mediaId}
            disabled={blocked}
            onChange={(mediaId) => patch({ mediaId })}
            onUploading={(value) => setBusy(value ? "upload" : null)}
          />
          {busy === "upload" && <p role="status">{t("uploading")}</p>}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="secondary"
              disabled={blocked || selected === 0}
              onClick={() => move(-1)}
            >
              {t("earlier")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={blocked || selected === count - 1}
              onClick={() => move(1)}
            >
              {t("later")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={blocked || count >= limits.maxShots}
              onClick={() => {
                setDraft({
                  ...draft,
                  shots: [
                    ...draft.shots,
                    {
                      id: crypto.randomUUID(),
                      mediaId: null,
                      direction: "",
                      text: "",
                      durationSeconds: 3,
                    },
                  ],
                });
                setSelected(count);
              }}
            >
              {t("add")}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={blocked || count <= limits.minShots}
              onClick={() => {
                setDraft({ ...draft, shots: draft.shots.filter((_, i) => i !== selected) });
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
        showCount
        disabled={blocked}
        onChange={(e) => setDraft({ ...draft, caption: e.target.value })}
      />
      <p className="text-sm text-fg-secondary">
        {t(format === "reel" ? "reelHandoff" : "storiesHandoff")}
      </p>
      {alert}
      {overflow >= 0 && (
        <p role="alert" className="text-sm text-danger">
          {t("overflow", { n: overflow + 1 })}
        </p>
      )}
      {conflict && (
        <Button variant="secondary" disabled={blocked} onClick={() => setReload((r) => r + 1)}>
          {t("reload")}
        </Button>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button disabled={blocked || conflict || !dirty} onClick={() => void submit("save")}>
          {busy === "save" ? t("saving") : t("save")}
        </Button>
        <Button
          variant="secondary"
          disabled={blocked || conflict || dirty || incomplete || overflow >= 0}
          onClick={() => void submit("export")}
        >
          {busy === "export" ? t("exporting") : t("download")}
        </Button>
        <span role="status" className="text-sm text-fg-secondary">
          {dirty ? t("unsaved") : t("saved")}
        </span>
      </div>
      {(dirty || incomplete) && (
        <p className="text-xs text-fg-secondary">{t(incomplete ? "incomplete" : "saveFirst")}</p>
      )}
      {format === "reel" && (
        <InstagramNativeHandoff
          contentId={contentId}
          format="reel"
          revision={saved?.revision ?? 0}
          tooShort={draft.shots.reduce((sum, s) => sum + s.durationSeconds, 0) < 3}
          destinations={destinations}
          onPrepared={onPrepared}
          disabled={dirty || conflict || incomplete || overflow >= 0}
          busy={blocked}
          onBusy={(v) => setBusy(v ? "prepare" : null)}
        />
      )}
    </div>
  );
}
