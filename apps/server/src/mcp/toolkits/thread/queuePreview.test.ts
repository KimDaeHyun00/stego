import { expect, it } from "@effect/vitest";

import { queuePreview } from "./queuePreview.ts";

it.each([1000, 16000])("preserves queue text and truncation at %i code points", (limit) => {
  const prefix = "한".repeat(limit - 1);
  for (const text of [
    "",
    "ok",
    prefix,
    prefix + "😀",
    prefix + "😀!",
    prefix + "\ud800x",
    "😀".repeat(limit + 1),
    "abc".repeat(100000),
  ]) {
    const characters = Array.from(text);
    expect(queuePreview(text, limit)).toEqual({
      text: characters.slice(0, limit).join(""),
      truncated: characters.length > limit,
    });
  }
});
