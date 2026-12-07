import { INSTAGRAM_STUDIO_LIMITS as limits } from "@pubrick/shared";
import { instagramSourceSeed } from "./instagram-source-seed";

export function seedInstagramStudio(title: string | null, body: string) {
  const { caption, texts } = instagramSourceSeed(title, body, {
    text: limits.shotText,
    caption: limits.caption,
    min: limits.minShots,
    max: limits.maxShots,
  });
  return {
    caption,
    shots: texts.map((text) => ({
      id: crypto.randomUUID(),
      text,
      direction: "",
      mediaId: null,
      durationSeconds: 3,
    })),
  };
}
