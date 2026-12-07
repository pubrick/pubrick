import { INSTAGRAM_CAROUSEL_LIMITS as limits } from "@pubrick/shared";
import { instagramSourceSeed } from "./instagram-source-seed";

export function seedInstagramCarousel(title: string | null, body: string) {
  const { caption, texts } = instagramSourceSeed(title, body, {
    text: limits.slideText,
    caption: limits.caption,
    min: limits.minSlides,
    max: limits.maxSlides,
  });
  return {
    caption,
    slides: texts.map((text) => ({ id: crypto.randomUUID(), text, mediaId: null })),
  };
}
