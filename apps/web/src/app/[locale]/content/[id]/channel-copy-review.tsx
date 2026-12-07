import { normalizeForComparison, type StoredRunInput, splitSentences } from "@pubrick/shared";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { Advanced } from "@/components/ui/advanced";

const hashtag = /(?<![\p{L}\p{M}\p{N}_])#[\p{L}\p{M}\p{N}_]+/gu;

// Compare the same two units on each side. Check hashtags individually even when
// several share one suffix, or a tag is embedded in an ordinary sentence.
function wording(text: string): string[] {
  return [
    ...(text.match(hashtag) ?? []),
    ...splitSentences(text).filter((sentence) => sentence.replace(hashtag, "").trim() !== ""),
  ];
}

function comparisonKey(text: string) {
  return normalizeForComparison(text).replace(hashtag, (tag) => tag.toLowerCase());
}

export function ChannelCopyReview({ text, input }: { text: string; input: StoredRunInput | null }) {
  const t = useTranslations("Publish");
  const headingId = useId();
  if (!text.trim()) return null;
  if (!input || input.kind === "redacted") {
    return <p className="mt-3 text-xs text-fg-secondary">{t("comparisonUnavailable")}</p>;
  }
  const reference = input.kind === "source" ? input.material : input.text;
  const seen = new Set(wording(reference).map(comparisonKey));
  const differences = wording(text).filter((part) => {
    const key = comparisonKey(part);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return (
    <section aria-labelledby={headingId} className="mt-4 border-t border-border-soft pt-3">
      <h4 id={headingId} className="text-sm font-semibold text-fg">
        {t(input.kind === "source" ? "comparisonSource" : "comparisonBrief")}
      </h4>
      <p className="mt-1 text-sm text-fg-secondary">
        {t(differences.length ? "comparisonDifferences" : "comparisonSame")}
      </p>
      {differences.length > 0 && (
        <ul className="mt-1 max-h-40 list-disc overflow-y-auto break-words pl-5 text-sm text-fg">
          {differences.map((part) => (
            <li key={part}>{part}</li>
          ))}
        </ul>
      )}
      <Advanced label={t("comparisonShowReference")} className="mt-2">
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm text-fg">
          {reference}
        </p>
      </Advanced>
    </section>
  );
}
