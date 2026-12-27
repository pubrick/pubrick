"use client";

import { type PublicationResultsPage, RESULT_COUNTERS } from "@pubrick/shared";
import { useLocale, useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { Textarea } from "@/components/ui/textarea";

type Formats = NonNullable<PublicationResultsPage["instagramFormats"]>;
type Counter = (typeof RESULT_COUNTERS)[number];

/** All figures come from the complete filtered cohort, including posts beyond this page. */
export function InstagramResults({
  formats,
  period,
  channel,
}: {
  formats: Formats;
  period: string;
  channel?: string;
}) {
  const titleId = useId();
  const locale = useLocale();
  const t = useTranslations("Results.instagram");
  const ta = useTranslations("Analytics");
  const [counter, setCounter] = useState<Counter>("views");
  const [copied, setCopied] = useState<string | null>(null);
  const [manual, setManual] = useState<string | null>(null);
  const number = (value: number | null) =>
    value === null ? "—" : value.toLocaleString(locale, { maximumFractionDigits: 2 });
  const rows = formats.map(({ format, summary }) => {
    const total = summary.totals[counter];
    const count = summary.observedCounts[counter];
    return {
      format,
      total,
      coverage: t("coverage", { count, posts: summary.publishedCount }),
      average: total !== null && count > 0 ? total / count : null,
    };
  });
  const maximum = Math.max(...rows.map((row) => row.average ?? 0));
  const report = [
    t("title"),
    channel ?? t("allAccounts"),
    period,
    t("reportNote"),
    ...formats.map(({ format, summary }) =>
      [
        t(`formats.${format}`),
        ...RESULT_COUNTERS.map(
          (metric) =>
            `${ta(metric)} ${number(summary.totals[metric])} (${summary.observedCounts[metric]}/${summary.publishedCount})`,
        ),
        t("stale", { count: summary.staleCount }),
      ].join(" · "),
    ),
  ].join("\n");

  async function copy() {
    try {
      await navigator.clipboard.writeText(report);
      setCopied(report);
      setManual(null);
    } catch {
      setCopied(null);
      setManual(report);
    }
  }

  return (
    <section
      aria-labelledby={titleId}
      className="min-w-0 space-y-3 rounded-control border border-border-soft p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={titleId} className="font-semibold">
          {t("title")}
        </h3>
        <Button className="min-h-11" variant="secondary" onClick={copy}>
          {t("copy")}
        </Button>
      </div>
      {copied === report && (
        <p role="status" className="text-sm">
          {t("copied")}
        </p>
      )}
      {manual === report && (
        <Textarea
          label={t("manualCopy")}
          value={report}
          readOnly
          rows={6}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
      <p className="text-sm text-fg-secondary">{t("scope")}</p>
      <Segmented
        label={t("metric")}
        className="[&>button]:min-h-11"
        options={RESULT_COUNTERS.map((value) => ({ value, label: ta(value) }))}
        value={counter}
        onChange={(value) => setCounter(value as Counter)}
      />
      <p className="text-sm text-fg-secondary">{t(`definitions.${counter}`)}</p>
      <div aria-live="polite">
        <p className="text-sm font-medium">{t("average", { metric: ta(counter) })}</p>
        <dl className="divide-y divide-border-soft">
          {rows.map(({ format, total, coverage, average }) => (
            <div
              key={format}
              className="grid gap-x-4 gap-y-1 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]"
            >
              <dt className="text-sm font-semibold">{t(`formats.${format}`)}</dt>
              <dd className="flex min-w-0 items-center gap-2 sm:row-span-2">
                <div
                  className="h-2 flex-1 overflow-hidden rounded-full bg-bg-sunken"
                  aria-hidden="true"
                >
                  {maximum > 0 && average !== null && (
                    <div
                      className="h-full bg-accent"
                      style={{ width: `${(average / maximum) * 100}%` }}
                    />
                  )}
                </div>
                <span className="font-semibold tabular-nums">{number(average)}</span>
              </dd>
              <dd className="flex flex-wrap gap-x-2 text-xs text-fg-secondary tabular-nums">
                <span>
                  {t("total")} <span>{number(total)}</span>
                </span>
                <span>{coverage}</span>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
