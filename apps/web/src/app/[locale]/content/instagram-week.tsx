"use client";

import type { ClientReviewCreated, ClientReviewWeekCreate } from "@pubrick/shared";
import { DateTime } from "luxon";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { StatusBadge } from "@/components/ui/status-badge";
import { api, errorMessage } from "@/lib/api";
import { ReviewUrl } from "./review-url";

export type WeekItem = {
  id: string;
  title: string;
  brandId?: string;
  linkedinReviewDocument?: { title: string; revision: number; pageName: string | null };
  linkedinReviewDay?: string | null;
  reviewDay?: string | null;
  hasSavedStories?: boolean;
  deliveries: {
    id: string;
    name: string;
    manual: boolean;
    scheduledAt: string | null;
    format?: "carousel" | "reel" | "stories" | null;
  }[];
};

type Props = {
  items: WeekItem[];
  canManage?: boolean;
  selectedIds: string[];
  onCreated: (planned: ClientReviewWeekCreate["items"]) => void;
};

export function InstagramWeek(props: Props) {
  const t = useTranslations("InstagramWeek");
  const requested = useSearchParams().get("week");
  const [open, setOpen] = useState(Boolean(requested));
  const [busy, setBusy] = useState(false);
  return (
    <Card className="mb-4">
      <Button
        className="min-h-11"
        variant="secondary"
        aria-expanded={open}
        disabled={busy}
        onClick={() => setOpen(!open)}
      >
        {t("title")}
      </Button>
      {open && <WeekCalendar {...props} requested={requested} busy={busy} setBusy={setBusy} />}
    </Card>
  );
}

function WeekCalendar({
  items,
  canManage,
  selectedIds,
  onCreated,
  requested,
  busy,
  setBusy,
}: Props & { requested: string | null; busy: boolean; setBusy: (value: boolean) => void }) {
  const t = useTranslations("InstagramWeek");
  const tr = useTranslations("ClientReviewLink");
  const te = useTranslations("Errors");
  const locale = useLocale();
  const [date, setDate] = useState(() =>
    requested && DateTime.fromISO(requested).isValid ? requested : DateTime.local().toISODate(),
  );
  const monday = DateTime.fromISO(date).setLocale(locale).startOf("week");
  const days = Array.from({ length: 7 }, (_, offset) => monday.plus({ days: offset }));
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [stories, setStories] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<ClientReviewCreated | null>(null);
  const [picked, setPicked] = useState<Record<string, number>>({});
  const selection = selectedIds.flatMap((id) =>
    items.filter((item) => item.id === id && item.deliveries.length),
  );
  const documents = items.flatMap((item) =>
    item.linkedinReviewDocument ? [{ ...item, ...item.linkedinReviewDocument }] : [],
  );
  // A queue poll must never silently swap a selected PDF for a newer revision.
  const selectedDocuments = canManage
    ? documents.filter((item) => picked[item.id] === item.revision)
    : [];
  const invalidRevision = canManage && selectedDocuments.length !== Object.keys(picked).length;
  const brandId = selection[0]?.brandId ?? selectedDocuments[0]?.brandId;
  const total = selection.length + selectedDocuments.length;
  const valid =
    !invalidRevision &&
    total > 0 &&
    total <= 10 &&
    selection.length === selectedIds.length &&
    selectedDocuments.every((document) => document.brandId === brandId);
  const canInclude = (item: WeekItem) =>
    item.hasSavedStories && item.deliveries.some((d) => d.manual);
  const planned: ClientReviewWeekCreate["items"] = selection.map((item, index) => ({
    itemId: item.id,
    day: monday.plus({ days: choices[item.id] ?? index % 7 }).toISODate() ?? date,
    ...(canInclude(item) && stories[item.id] && { stories: true }),
  }));
  for (const [index, document] of selectedDocuments.entries()) {
    planned.push({
      itemId: document.id,
      linkedinDocument: true,
      linkedinRevision: document.revision,
      day:
        monday
          .plus({ days: choices[`pdf-${document.id}`] ?? (selection.length + index) % 7 })
          .toISODate() ?? date,
    });
  }
  async function share() {
    if (!valid || busy || created || !planned[0]) return;
    setError(null);
    setBusy(true);
    try {
      const result = await api<ClientReviewCreated>(
        `/api/content/${planned[0].itemId}/client-review-week`,
        { method: "POST", body: JSON.stringify({ items: planned }) },
      );
      setCreated(result);
      onCreated(planned);
    } catch (err) {
      setError(errorMessage(err, t("error"), te));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="mt-4 space-y-4" aria-label={t("title")}>
      <p className="text-sm text-fg-secondary">{t("hint")}</p>
      <div className="max-w-xs">
        <Input
          type="date"
          disabled={busy}
          className="min-h-11 min-w-0"
          label={t("weekOf")}
          value={date}
          onChange={(event) => {
            if (event.target.value) setDate(event.target.value);
          }}
        />
      </div>
      <ol className="divide-y divide-border-soft rounded-control border border-border">
        {days.map((day) => {
          const dayId = day.toISODate();
          return (
            <li key={dayId} className="flex flex-col gap-2 p-3 text-sm sm:flex-row">
              <time
                className="shrink-0 font-semibold text-fg-secondary sm:w-32"
                dateTime={dayId ?? undefined}
              >
                {day.toFormat("ccc, d LLL")}
              </time>
              <div className="min-w-0 flex-1 space-y-2">
                {documents
                  .filter((doc) => doc.linkedinReviewDay === dayId)
                  .map((doc) => (
                    <div key={doc.id} className="flex flex-wrap items-center gap-2">
                      <Link
                        className="break-words font-medium text-accent hover:underline"
                        href={`/${locale}/content/${doc.id}`}
                      >
                        {doc.title}
                      </Link>
                      <span className="break-words text-fg-secondary">{t("pdf")}</span>
                      <StatusBadge status="draft">{t("reserved")}</StatusBadge>
                    </div>
                  ))}
                {items.flatMap((item) =>
                  item.deliveries.map((delivery) => {
                    const reserved = item.reviewDay === dayId;
                    const scheduled =
                      delivery.scheduledAt &&
                      DateTime.fromISO(delivery.scheduledAt).toISODate() === dayId;
                    if (!reserved && !scheduled) return null;
                    return (
                      <div key={delivery.id} className="flex flex-wrap items-center gap-2">
                        <Link
                          className="break-words font-medium text-accent hover:underline"
                          href={`/${locale}/content/${item.id}`}
                        >
                          {item.title}
                        </Link>
                        <span className="break-words text-fg-secondary">
                          {delivery.name} · {t(delivery.format ?? "feed")}
                        </span>
                        {reserved && <StatusBadge status="draft">{t("reserved")}</StatusBadge>}
                        {delivery.manual && (
                          <StatusBadge status="review">{t("manual")}</StatusBadge>
                        )}
                        {scheduled && delivery.scheduledAt && (
                          <StatusBadge status="scheduled">
                            <time dateTime={delivery.scheduledAt}>
                              {t("schedule", {
                                time: new Date(delivery.scheduledAt).toLocaleTimeString(locale, {
                                  hour: "numeric",
                                  minute: "2-digit",
                                  timeZoneName: "short",
                                }),
                              })}
                            </time>
                          </StatusBadge>
                        )}
                      </div>
                    );
                  }),
                )}
              </div>
            </li>
          );
        })}
      </ol>
      {canManage && !created && documents.length > 0 && (
        <fieldset className="space-y-2" disabled={busy}>
          <legend className="text-sm font-semibold text-fg">{t("pdf")}</legend>
          {documents.map((doc) => {
            const checked = picked[doc.id] === doc.revision;
            const key = `pdf-${doc.id}`;
            return (
              <div key={doc.id} className="grid gap-2 sm:grid-cols-2 sm:items-end">
                <label className="flex min-h-11 items-center gap-2 break-words text-sm text-fg">
                  <input
                    type="checkbox"
                    className="size-4 shrink-0"
                    checked={checked}
                    disabled={
                      !!doc.linkedinReviewDay ||
                      (!checked && (total >= 10 || (!!brandId && brandId !== doc.brandId)))
                    }
                    onChange={(event) => {
                      const next = { ...picked };
                      if (event.target.checked) next[doc.id] = doc.revision;
                      else delete next[doc.id];
                      setPicked(next);
                    }}
                  />
                  <span>
                    {doc.title} · {doc.pageName ?? t("noPage")} ·{" "}
                    {t("revision", { number: doc.revision })}
                    {doc.linkedinReviewDay && (
                      <>
                        {" "}
                        · {t("reserved")}{" "}
                        <time dateTime={doc.linkedinReviewDay}>{doc.linkedinReviewDay}</time>
                      </>
                    )}
                  </span>
                </label>
                {checked && (
                  <Select
                    label={t("day", { title: doc.title })}
                    className="min-h-11 min-w-0"
                    value={
                      planned.find((item) => item.itemId === doc.id && item.linkedinDocument)?.day
                    }
                    onChange={(event) => {
                      const offset = event.target.selectedIndex;
                      setChoices((prev) => ({ ...prev, [key]: offset }));
                    }}
                  >
                    {days.map((day) => (
                      <option key={day.toISODate()} value={day.toISODate() ?? ""}>
                        {day.toFormat("cccc, d LLL")}
                      </option>
                    ))}
                  </Select>
                )}
              </div>
            );
          })}
          {invalidRevision && (
            <p role="alert" className="text-sm text-danger">
              {te("linkedin_document_changed")}
            </p>
          )}
          {Object.keys(picked).length > 0 && (
            <Button variant="ghost" onClick={() => setPicked({})}>
              {t("clearPdf")}
            </Button>
          )}
        </fieldset>
      )}
      {created ? (
        <>
          <p className="text-sm font-semibold text-fg">
            {tr("expires", { date: new Date(created.expiresAt).toLocaleString(locale) })}
          </p>
          <ReviewUrl
            week
            link={`${window.location.origin}/${locale}/review/${encodeURIComponent(created.token)}?week=1`}
          />
        </>
      ) : (
        (selectedIds.length > 0 || selectedDocuments.length > 0) &&
        (valid ? (
          <>
            {selection.map((item, index) => (
              <div className="grid gap-3 sm:grid-cols-2 sm:items-end" key={item.id}>
                <Select
                  className="min-h-11 min-w-0"
                  label={t("day", { title: item.title })}
                  disabled={busy}
                  value={planned[index]?.day}
                  onChange={(event) => {
                    const offset = event.target.selectedIndex;
                    setChoices((prev) => ({ ...prev, [item.id]: offset }));
                  }}
                >
                  {days.map((day) => (
                    <option key={day.toISODate()} value={day.toISODate() ?? ""}>
                      {day.toFormat("cccc, d LLL")}
                    </option>
                  ))}
                </Select>
                <div>
                  <p className="break-words text-sm text-fg-secondary">
                    {item.deliveries
                      .map(
                        (delivery) =>
                          delivery.name +
                          " · " +
                          t(
                            delivery.manual && canInclude(item) && stories[item.id]
                              ? "stories"
                              : (delivery.format ?? "feed"),
                          ),
                      )
                      .join(", ")}
                  </p>
                  {canInclude(item) && (
                    <label className="inline-flex min-h-11 items-center gap-2 text-sm text-fg">
                      <input
                        type="checkbox"
                        className="size-4"
                        disabled={busy}
                        checked={Boolean(stories[item.id])}
                        onChange={(event) => {
                          const checked = event.target.checked;
                          setStories((prev) => ({ ...prev, [item.id]: checked }));
                        }}
                      />
                      {t("include", { title: item.title })}
                    </label>
                  )}
                </div>
              </div>
            ))}
            <p className="text-sm text-fg-secondary">{t("shareHint")}</p>
            <Button className="min-h-11" disabled={busy} onClick={() => void share()}>
              {t("create")}
            </Button>
          </>
        ) : (
          <p className="text-sm text-fg-secondary">{t("limit")}</p>
        ))
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </section>
  );
}
