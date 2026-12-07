import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { instagramStudioSaveSchema } from "./instagram-studio.js";

const shot = () => ({
  id: randomUUID(),
  text: "Clay starts here",
  mediaId: null,
  direction: "Pan across the wheel",
  durationSeconds: 3,
});
const project = { expectedRevision: 0, caption: "", shots: [shot()] };
it("saves an unfinished text-only shot", () =>
  expect(instagramStudioSaveSchema.parse(project)).toEqual(project));
it.each([
  { shots: [] },
  { shots: Array.from({ length: 11 }, shot) },
  { shots: [project.shots[0], project.shots[0]] },
  { caption: "x".repeat(2201) },
  ...[
    { text: "x".repeat(121) },
    { direction: "x".repeat(501) },
    { durationSeconds: 0 },
    { durationSeconds: 16 },
    { durationSeconds: 1.5 },
  ].map((change) => ({ shots: [{ ...shot(), ...change }] })),
])("refuses an invalid storyboard %o", (change) =>
  expect(instagramStudioSaveSchema.safeParse({ ...project, ...change }).success).toBe(false),
);
