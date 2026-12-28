"use client";

import {
  type LinkedInConnection,
  linkedinAuthorizationStartSchema,
  linkedinDisconnectSchema,
} from "@pubrick/shared";
import { useLocale, useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";
import { api, apiVoid, errorMessage } from "@/lib/api";
import { openLinkedInAuthorization } from "@/lib/linkedin";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Modal } from "./ui/modal";
import { StatusBadge } from "./ui/status-badge";

/** A null ID selects a profile. An empty string keeps an unfinished Page explicit. */
export function LinkedInDestination({
  pageId,
  invalid,
  disabled,
  onChange,
}: {
  pageId: string | null;
  invalid: boolean;
  disabled: boolean;
  onChange: (value: string | null) => void;
}) {
  const t = useTranslations("LinkedIn");
  const hint = useId();
  const error = useId();
  const showError = invalid && pageId !== "";
  return (
    <fieldset className="min-w-0 space-y-2" disabled={disabled}>
      <legend className="font-medium">{t("publishAs")}</legend>
      <div className="flex flex-wrap gap-x-5 text-fg">
        {(["personal", "page"] as const).map((destination) => (
          <label key={destination} className="inline-flex min-h-11 items-center gap-2">
            <input
              type="radio"
              name="linkedinDestination"
              value={destination}
              checked={destination === (pageId === null ? "personal" : "page")}
              onChange={() => onChange(destination === "personal" ? null : "")}
              className="size-4 accent-accent"
            />
            {t(destination)}
          </label>
        ))}
      </div>
      {pageId === null ? (
        <p>{t("connectHint")}</p>
      ) : (
        <>
          <p>{t("pageHint")}</p>
          <Input
            className="min-h-11 min-w-0 max-w-xs"
            label={t("organizationId")}
            required
            inputMode="numeric"
            autoComplete="off"
            value={pageId}
            onChange={(event) => onChange(event.target.value)}
            aria-invalid={showError}
            aria-describedby={showError ? `${hint} ${error}` : hint}
          />
          <p id={hint}>{t("organizationHint")}</p>
          {showError && (
            <p id={error} role="alert" className="text-danger">
              {t("organizationInvalid")}
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}

export function LinkedInConnectionSummary({
  connection,
  target,
}: {
  connection?: LinkedInConnection | null;
  target?: string | null;
}) {
  const t = useTranslations("LinkedIn");
  const locale = useLocale();
  const prefix = "urn:li:organization:";
  const destination = target?.startsWith(prefix)
    ? t("pageCapability", { id: target.slice(prefix.length) })
    : t("capability");
  if (!connection)
    return (
      <span>
        {t("states.reconnect")} · {destination}
      </span>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <StatusBadge
        status={
          connection.state === "connected"
            ? "published"
            : connection.state === "disconnected"
              ? "draft"
              : "review"
        }
      >
        {t(`states.${connection.state}`)}
      </StatusBadge>
      {connection.account && <span>{connection.account}</span>}
      {connection.expiresAt && connection.state !== "disconnected" && (
        <span>
          {t("expires", {
            date: new Intl.DateTimeFormat(locale, {
              dateStyle: "medium",
              timeStyle: "short",
            }).format(new Date(connection.expiresAt)),
          })}
        </span>
      )}
      <span className="break-all">{destination}</span>
    </span>
  );
}

export function LinkedInConnectionActions({
  brandId,
  channel,
  onChanged,
}: {
  brandId: string;
  channel: { id: string; name: string; connection?: LinkedInConnection | null };
  onChanged: () => void;
}) {
  const t = useTranslations("LinkedIn");
  const te = useTranslations("Errors");
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const generation = channel.connection?.generation;
  async function reconnect() {
    if (busyRef.current || generation === undefined) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      const body = linkedinAuthorizationStartSchema.parse({
        brandId,
        name: channel.name,
        locale,
        channelId: channel.id,
        expectedGeneration: generation,
      });
      openLinkedInAuthorization(
        await api("/api/channels/linkedin/authorize", {
          method: "POST",
          body: JSON.stringify(body),
        }),
      );
    } catch (caught) {
      setError(errorMessage(caught, t("genericError"), te));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function disconnect() {
    if (busyRef.current || generation === undefined) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      await apiVoid(`/api/channels/linkedin/${channel.id}/disconnect`, {
        method: "POST",
        body: JSON.stringify(linkedinDisconnectSchema.parse({ expectedGeneration: generation })),
      });
      setOpen(false);
      onChanged();
    } catch (caught) {
      setError(errorMessage(caught, t("genericError"), te));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        className="min-h-11"
        size="sm"
        variant="secondary"
        disabled={busy || generation === undefined}
        onClick={reconnect}
      >
        {busy ? t("working") : t("reconnect")}
      </Button>
      {channel.connection?.state !== "disconnected" && (
        <Button
          className="min-h-11"
          size="sm"
          variant="danger"
          disabled={busy || generation === undefined}
          onClick={() => {
            setError(null);
            setOpen(true);
          }}
        >
          {t("disconnect")}
        </Button>
      )}
      {error && !open && (
        <span role="alert" className="text-sm text-danger">
          {error}
        </span>
      )}
      <Modal
        open={open}
        onClose={() => {
          if (!busyRef.current) setOpen(false);
        }}
        title={t("disconnectTitle")}
        footer={
          <>
            <Button
              className="min-h-11"
              variant="secondary"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              {t("cancel")}
            </Button>
            <Button className="min-h-11" variant="danger" disabled={busy} onClick={disconnect}>
              {busy ? t("working") : t("disconnect")}
            </Button>
          </>
        }
      >
        <p className="text-sm text-fg-secondary">{t("disconnectBody", { name: channel.name })}</p>
        {error && (
          <p role="alert" className="mt-3 text-sm text-danger">
            {error}
          </p>
        )}
      </Modal>
    </>
  );
}
