"use client";
import type { InstagramCarouselSlide } from "@pubrick/shared";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";
import { renderCarouselSlide } from "@/lib/instagram-carousel-export";

export type NativeDestination = {
  id: string;
  name: string;
  expectedAssetId: string | null;
  expectedBody: string | null;
  expectedHashtags: string[];
  expectedCta: string | null;
  format?: string;
  revision?: number;
};
export type NativeHandoffProps = {
  destinations?: NativeDestination[];
  onPrepared?: (adaptationId: string, caption: string | null) => Promise<void>;
  onSaved?: () => Promise<void>;
};
type Props = NativeHandoffProps & {
  contentId: string;
  format: "carousel" | "reel";
  revision: number;
  slides?: InstagramCarouselSlide[];
  disabled: boolean;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  tooShort?: boolean;
};
export function InstagramNativeHandoff({
  contentId,
  format,
  revision,
  slides,
  destinations = [],
  onPrepared,
  disabled,
  busy,
  onBusy,
  tooShort,
}: Props) {
  const t = useTranslations("InstagramNativeHandoff");
  const te = useTranslations("Errors");
  const [picked, setPicked] = useState("");
  const [status, setStatus] = useState<"prepared" | "removed" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const selected =
    destinations.find((d) => d.id === picked) ??
    (destinations.length === 1 ? destinations[0] : undefined);
  if (!destinations.length) return null;
  async function submit(remove: boolean) {
    if (!selected || busy || active.current || (!remove && disabled)) return;
    if (remove && !window.confirm(t("confirmRemove"))) return;
    const controller = new AbortController();
    active.current = controller;
    onBusy(true);
    setError(null);
    setStatus(null);
    try {
      const { id, expectedBody, expectedHashtags, expectedCta, expectedAssetId } = selected;
      const previous = { expectedBody, expectedHashtags, expectedCta, expectedAssetId };
      const metadata = remove ? previous : { ...previous, expectedRevision: revision };
      let body: BodyInit = JSON.stringify(metadata);
      if (!remove && slides) {
        const form = new FormData();
        form.set("selection", body);
        for (const [index, slide] of slides.entries()) {
          controller.signal.throwIfAborted();
          form.append(
            "slides",
            await renderCarouselSlide(slide, index + 1, slides.length),
            `${slide.id}.jpg`,
          );
        }
        body = form;
      }
      const result = await api<{ caption: string | null }>(
        `/api/content/${contentId}/adaptations/${id}/instagram${remove ? "" : `/${format}`}`,
        {
          method: remove ? "DELETE" : "POST",
          body,
          headers: { "x-pubrick-studio": "prepare" },
          signal: controller.signal,
        },
      );
      if (!controller.signal.aborted) {
        await onPrepared?.(id, result.caption);
        setStatus(remove ? "removed" : "prepared");
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause, t("failed"), te));
    } finally {
      active.current = null;
      if (!controller.signal.aborted) onBusy(false);
    }
  }
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <Select
        label={t("account")}
        value={selected?.id ?? ""}
        disabled={busy}
        onChange={(e) => {
          setPicked(e.target.value);
          setStatus(null);
          setError(null);
        }}
      >
        {!selected && <option value="">{t("choose")}</option>}
        {destinations.map((d) => (
          <option key={d.id} value={d.id}>
            {d.name}
          </option>
        ))}
      </Select>
      <p className="text-sm text-fg-secondary">{tooShort ? t("tooShort") : t("hint")}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          disabled={
            busy ||
            disabled ||
            !selected ||
            tooShort ||
            (selected.format === format && selected.revision === revision)
          }
          onClick={() => void submit(false)}
        >
          {active.current ? t("working") : t("prepare")}
        </Button>
        {!!selected?.expectedAssetId && selected.format === format && (
          <Button variant="secondary" disabled={busy} onClick={() => void submit(true)}>
            {t("remove")}
          </Button>
        )}
      </div>
      {status && <p role="status">{t(status)}</p>}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
