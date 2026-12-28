"use client";
import type { MediaAssetDto } from "@pubrick/shared";
import { useTranslations } from "next-intl";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { api, errorMessage } from "@/lib/api";

export function StudioMediaPicker({
  brandId,
  allowVideo = false,
  mediaId,
  onChange,
  disabled,
  onUploading,
}: {
  brandId: string;
  allowVideo?: boolean;
  mediaId: string | null;
  onChange: (id: string | null) => void;
  disabled: boolean;
  onUploading: (value: boolean) => void;
}) {
  const t = useTranslations(allowVideo ? "InstagramStudio" : "InstagramCarousel");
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
            [...previous, ...page.filter((asset) => allowVideo || asset.kind === "image")].map(
              (asset) => [asset.id, asset],
            ),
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
  }, [allowVideo, brandId, offset, retry, t, te]);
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
          accept={
            allowVideo
              ? "image/jpeg,image/png,image/webp,video/mp4"
              : "image/jpeg,image/png,image/webp"
          }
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

export function useStudioNavigationGuard(dirty: boolean, message: string) {
  // Stop intercepting links in the same commit that shows the saved state.
  useLayoutEffect(() => {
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
      if (!window.confirm(message)) {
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
  }, [dirty, message]);
}

export function downloadStudioFile(file: Blob, filename: string) {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}
