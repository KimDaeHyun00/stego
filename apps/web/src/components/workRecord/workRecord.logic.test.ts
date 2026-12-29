import type { WorkLogItem, WorkLogState } from "@stego-dev/contracts";
import { expect, it } from "vite-plus/test";

import { linkWordsToFind, wordsToFind, workDays } from "./workRecord.logic";

const item = (id: string, day: string, state: WorkLogState): WorkLogItem => ({
  id,
  state,
  verified: false,
  instruction: id,
  summary: null,
  followUps: 0,
  source: { surface: "code", title: "", projectId: null, threadId: null, messageId: null },
  requestedAt: `${day}T09:00:00.000Z`,
  finishedAt: null,
});

it("counts a whole day whatever the filter hides, and never a day it has only part of", () => {
  const items = [
    item("a", "2026-03-02", "working"),
    item("b", "2026-03-02", "done"),
    item("c", "2026-03-01", "done"),
    item("d", "2026-02-28", "failed"),
    item("e", "2026-02-28", "done"),
  ];
  const headingOf = (requestedAt: string) => requestedAt.slice(0, 10);
  const shown = (hasMore: boolean) =>
    workDays(items, { filter: "done", hasMore, headingOf }).map(({ heading, items, progress }) => [
      heading,
      items.map(({ id }) => id),
      progress,
    ]);
  expect(shown(true)).toEqual([
    ["2026-03-02", ["b"], { done: 1, total: 2 }],
    ["2026-03-01", ["c"], { done: 1, total: 1 }],
    ["2026-02-28", ["e"], null],
  ]);
  expect(shown(false).at(-1)).toEqual(["2026-02-28", ["e"], { done: 1, total: 2 }]);
});

// Find reads a message as it is drawn, so words that markdown changes would find nothing.
it.each([
  ["1. **사이드바** 폭을 고쳐줘", "사이드바"],
  ["[Sidebar.tsx](/src/Sidebar.tsx) 폭을 고쳐줘", "폭을 고쳐줘"],
  ["https://example.com/a", null],
  [
    "Please make the settings page load a lot faster than it does",
    "Please make the settings page load a",
  ],
])("looks for a stretch of %j that the bubble shows as typed", (instruction, words) => {
  expect(wordsToFind(instruction)).toBe(words);
});

it("looks for a link by a word beside it, or by its address when it came alone", () => {
  const url = "https://example.com/docs/%EC%84%A4%EC%A0%95?tab=1";
  expect(linkWordsToFind({ url }, { excerpt: "이 문서 참고해줘" })).toBe("참고해줘");
  expect(linkWordsToFind({ url }, { excerpt: "" })).toBe("https://example.com/docs");
});
