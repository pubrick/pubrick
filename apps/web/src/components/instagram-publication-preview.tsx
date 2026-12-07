"use client";

import type { InstagramPublication } from "@pubrick/shared";
import { useTranslations } from "next-intl";

type Props = {
  publication: InstagramPublication;
  caption: string;
  account: string;
  stale?: boolean;
};

export function InstagramPublicationPreview({ publication, caption, account, stale }: Props) {
  const t = useTranslations("InstagramPublicationPreview");
  const heading = t(publication.format, { account, count: publication.assets.length });
  return (
    <section
      aria-label={heading}
      className="my-4 space-y-3 rounded-control border border-border-soft bg-bg-sunken p-4"
    >
      <h3 className="text-sm font-semibold text-fg">{heading}</h3>
      {stale && (
        <p role="alert" className="text-sm text-danger">
          {t("changed")}
        </p>
      )}
      {publication.format === "carousel" ? (
        <ol className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {publication.assets.map((asset, index) => (
            <li key={asset.mediaId}>
              <figure>
                {/* biome-ignore lint/performance/noImgElement: authenticated review media must go directly to the private file route. */}
                <img
                  src={`/api/media/${asset.mediaId}/file`}
                  alt={t("slide", { number: index + 1, total: publication.assets.length })}
                  width={asset.width}
                  height={asset.height}
                  className="h-auto w-full rounded-control"
                />
                <figcaption className="mt-1 text-xs text-fg-secondary" aria-hidden="true">
                  {index + 1} / {publication.assets.length}
                </figcaption>
              </figure>
            </li>
          ))}
        </ol>
      ) : (
        // biome-ignore lint/a11y/useMediaCaption: this rendered Reel includes the project's burned-in text.
        <video
          controls
          playsInline
          preload="metadata"
          aria-label={heading}
          src={`/api/media/${publication.assets[0].mediaId}/file`}
          className="max-h-96 max-w-full rounded-control"
        />
      )}
      {caption && <p className="whitespace-pre-wrap break-words text-sm text-fg">{caption}</p>}
    </section>
  );
}
