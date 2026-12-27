"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";

export function ReviewUrl({ link, week = false }: { link: string; week?: boolean }) {
  const t = useTranslations("ClientReviewLink");
  const tw = useTranslations("InstagramWeek");
  const [copy, setCopy] = useState<"idle" | "copied" | "failed">("idle");
  async function copyLink() {
    try {
      await navigator.clipboard.writeText(link);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  }
  return (
    <div className="mt-3 rounded-control border border-border bg-bg-sunken p-3">
      <p className="text-sm text-fg-secondary">{week ? tw("oneTimeHint") : t("oneTimeHint")}</p>
      <p className="mt-2 break-all text-sm text-fg" data-testid="client-review-link">
        {link}
      </p>
      <Button className="mt-3 min-h-11" variant="secondary" onClick={() => void copyLink()}>
        {copy === "copied" ? t("copied") : t("copy")}
      </Button>
      {copy === "failed" && (
        <p role="alert" className="mt-2 text-sm text-danger">
          {t("copyFailed")}
        </p>
      )}
    </div>
  );
}
