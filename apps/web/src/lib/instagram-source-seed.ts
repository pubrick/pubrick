import { splitSentenceSpans } from "@pubrick/shared";

/** Select complete, verbatim excerpts for an editable visual sequence. */
export function instagramSourceSeed(
  title: string | null,
  body: string,
  limits: { text: number; caption: number; min: number; max: number },
) {
  const source = body.trim();
  const cover = title?.trim();
  const excerpts = new Set<string>();
  if (cover && cover.length <= limits.text) excerpts.add(cover);
  let caption = "";
  for (const { start, end } of splitSentenceSpans(source)) {
    const sentence = source.slice(start, end).trim();
    if (sentence && sentence.length <= limits.text && excerpts.size < limits.max) {
      excerpts.add(sentence);
    }
    if (start < limits.caption) {
      const prefix = source.slice(0, end).trimEnd();
      if (prefix.length <= limits.caption) caption = prefix;
    }
    if (excerpts.size === limits.max && end > limits.caption) break;
  }
  const texts = [...excerpts];
  while (texts.length < limits.min) texts.push("");
  return { caption, texts };
}
