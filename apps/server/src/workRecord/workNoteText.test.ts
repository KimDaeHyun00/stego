import { describe, expect, it } from "vite-plus/test";

import { workNoteAt } from "./workNoteText.ts";

const note = {
  entry: 2,
  title: "Sidebar\nwidth",
  summary: "Fits at 320 px",
  question: false,
  steps: [
    { text: "Measure it", done: true },
    { text: "Release", done: false },
  ],
};

describe("workNoteAt", () => {
  it("finds each entry's note by its number, whatever the model left out", () => {
    expect(workNoteAt([note], 0)).toBeNull();
    expect(workNoteAt([note], 1)).toMatchObject({ title: "Sidebar width", steps: note.steps });
    expect(workNoteAt([{ ...note, title: " " }], 1)).toBeNull();
  });

  it("drops steps that were only announced", () => {
    const steps = note.steps.map((step) => ({ ...step, done: false }));
    expect(workNoteAt([{ ...note, steps }], 1)?.steps).toEqual([]);
  });
});
