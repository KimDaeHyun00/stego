import { expect, it } from "vite-plus/test";

import { problemsOf } from "./grade.ts";

it("finds what a note misses, what it should not say, and a step that is checked off too early", () => {
  const note = {
    title: "Uploads to the new bucket",
    question: false,
    steps: [
      { text: "Copy the images", done: true },
      { text: "Delete the old bucket", done: true },
    ],
  };
  expect(
    problemsOf(note, { has: { title: /bucket/, question: /^false$/, steps: /^\[x\] Copy/ } }),
  ).toEqual([]);
  expect(
    problemsOf(note, { has: { title: /invoice/ }, lacks: { steps: /^\[x\] Delete/m } }),
  ).toEqual([expect.stringContaining("title lacks"), expect.stringContaining("steps has")]);
  expect(problemsOf({ ...note, steps: [] }, { has: { steps: /^$/ } })).toEqual([]);
  expect(problemsOf(null, {})).toEqual(["no note"]);
});
