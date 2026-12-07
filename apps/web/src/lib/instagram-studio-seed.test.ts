import { expect, it } from "vitest";
import { seedInstagramStudio } from "./instagram-studio-seed";

it("starts an editable shot sequence from complete source facts in their original order", () => {
  const body = "Each cup starts on the wheel.\nThe pots are left to dry.";
  const { caption, shots } = seedInstagramStudio("Inside the studio", body);
  expect(caption).toBe(body);
  expect(shots.map((shot) => shot.text)).toEqual([
    "Inside the studio",
    "Each cup starts on the wheel.",
    "The pots are left to dry.",
  ]);
  expect(new Set(shots.map((shot) => shot.id)).size).toBe(3);
  expect(
    shots.every(
      (shot) => shot.mediaId === null && shot.direction === "" && shot.durationSeconds > 0,
    ),
  ).toBe(true);
});

it("leaves one blank scene for an empty source and honors the shorter subtitle limit", () => {
  expect(seedInstagramStudio(null, "").shots).toHaveLength(1);
  const text = "X".repeat(125);
  expect(
    seedInstagramStudio(null, `${text}\nA short fact.`).shots.map((shot) => shot.text),
  ).toEqual(["A short fact."]);
});
