import { INSTAGRAM_CAROUSEL_LIMITS, splitSentenceSpans } from "@pubrick/shared";

/** Start with complete excerpts from the saved master, keeping its wording and order. */
export function seedInstagramCarousel(title: string | null, body: string) {
  const source = body.trim();
  const limits = INSTAGRAM_CAROUSEL_LIMITS;
  const cover = title?.trim();
  const excerpts = new Set<string>();
  if (cover && cover.length <= limits.slideText) excerpts.add(cover);
  let caption = "";
  for (const { start, end } of splitSentenceSpans(source)) {
    const sentence = source.slice(start, end).trim();
    if (sentence && sentence.length <= limits.slideText && excerpts.size < limits.maxSlides) {
      excerpts.add(sentence);
    }
    if (start < limits.caption) {
      const prefix = source.slice(0, end).trimEnd();
      if (prefix.length <= limits.caption) caption = prefix;
    }
    if (excerpts.size === limits.maxSlides && end > limits.caption) break;
  }
  const texts = [...excerpts];
  while (texts.length < limits.minSlides) texts.push("");
  return {
    caption,
    slides: texts.map((text) => ({ id: crypto.randomUUID(), text, mediaId: null })),
  };
}
