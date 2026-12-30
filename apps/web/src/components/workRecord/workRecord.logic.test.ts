import type { WorkLink, WorkLogItem, WorkLogState } from "@stego-dev/contracts";
import { MessageId, ThreadId, WorkLinkId } from "@stego-dev/contracts";
import { expect, it } from "vite-plus/test";

import {
  linkDays,
  linkWordsToFind,
  wordsToFind,
  workOutcome,
  workOverview,
  workSteps,
  workSubtitle,
  workTitle,
} from "./workRecord.logic";

const item = (
  id: string,
  day: string,
  state: WorkLogState,
  more: Partial<WorkLogItem> = {},
): WorkLogItem => ({
  id,
  state,
  verified: false,
  instruction: id,
  summary: null,
  followUps: 0,
  source: { surface: "code", title: "", projectId: null, threadId: null, messageId: null },
  requestedAt: `${day}T09:00:00.000Z`,
  finishedAt: null,
  ...more,
});
const note = (more: Partial<NonNullable<WorkLogItem["note"]>> = {}) => ({
  title: "Sidebar width",
  summary: "The sidebar can be resized again.",
  question: false,
  steps: [{ text: "Fix the handle", done: true }],
  ...more,
});
const headingOf = (requestedAt: string) => requestedAt.slice(0, 10);

it("reads an entry from its note, and from the conversation itself where that says more", () => {
  const own = item("\n고쳐줘\n자세한 조건", "2026-03-02", "done", { summary: "Done." });
  expect([workTitle(own), workOutcome(own), workSteps(own)]).toEqual([null, "Done.", []]);

  const noted = { ...own, note: note() };
  expect([workTitle(noted), workOutcome(noted)]).toEqual([
    "Sidebar width",
    "The sidebar can be resized again.",
  ]);
  expect(workSteps(noted)).toMatchObject([{ text: "Fix the handle", status: "completed" }]);

  // Why it failed is the news, and a list of the agent's own beats one made up afterwards.
  const failed = {
    ...noted,
    state: "failed" as const,
    summary: "Out of memory.",
    steps: [{ id: "1", text: "Build", status: "running" as const }],
  };
  expect(workOutcome(failed)).toBe("Out of memory.");
  expect(workSteps(failed)).toMatchObject([{ text: "Build", status: "pending" }]);
});

it("names work from the result or progress even when a note is absent or echoes the chat", () => {
  const request = "지금 화면 UI 이렇게 해서 수정해줘";
  const task = item(request, "2026-03-02", "done", {
    summary: "사이드바의 버튼 간격을 수정했습니다. 테스트도 통과했습니다.",
  });
  expect(workTitle(task)).toBe("사이드바의 버튼 간격 수정");
  expect(workSubtitle(task, workTitle(task))).toBe("테스트도 통과했습니다.");
  const answered = { ...task, summary: "네, 맞습니다! 버튼 간격은 8px입니다. 그대로 두었습니다." };
  expect(workTitle(answered)).toBe("버튼 간격은 8px입니다.");
  expect(workSubtitle(answered, workTitle(answered))).toBe("네, 맞습니다! 그대로 두었습니다.");
  expect(workTitle({ ...task, note: note({ title: request, summary: "", steps: [] }) })).toBe(
    "사이드바의 버튼 간격 수정",
  );
  expect(
    workTitle({
      ...task,
      state: "working",
      steps: [{ id: "1", text: "버튼 간격 조정", status: "running" }],
    }),
  ).toBe("버튼 간격 조정");
  const waiting: WorkLogItem = { ...task, state: "needs_you", summary: null };
  expect(workTitle(waiting)).toBe("화면 UI 수정");
  expect(workTitle({ ...waiting, instruction: "여백을 정리해줘\n기준은 8px" })).toBe("여백을 정리");
  // A request can be a name already. A conversation has a better one, unless that is only a bot's.
  const named = { ...waiting, instruction: "설정 화면 여백 점검\n기준은 8px" };
  const source = { ...named.source, title: "Ada" };
  expect(workTitle({ ...named, source })).toBe("Ada");
  expect(workTitle({ ...named, source: { ...source, surface: "bot" } })).toBe(
    "설정 화면 여백 점검",
  );
});

it("puts what goes on first and the rest under its day and conversation", () => {
  const inThread = (id: string) => ({
    source: { ...item("", "", "done").source, threadId: ThreadId.make(id) },
  });
  const items = [
    item("a", "2026-03-02", "working"),
    item("b", "2026-03-02", "done", inThread("one")),
    item("c", "2026-03-02", "needs_you"),
    item("d", "2026-03-02", "failed", inThread("two")),
    item("e", "2026-03-02", "done", inThread("one")),
    item("f", "2026-03-02", "done", { note: note({ question: true }) }),
    item("g", "2026-03-01", "done"),
  ];
  const overview = (filter: "all" | "done" | "open", hasMore = false) => {
    const { days, now } = workOverview(items, { filter, hasMore, headingOf });
    return {
      now: now.map(({ id }) => id),
      days: days.map((day) => [
        day.heading,
        day.groups.map((group) => group.items.map(({ id }) => id)),
        day.questions.map(({ id }) => id),
        day.done,
      ]),
    };
  };
  expect(overview("all")).toEqual({
    now: ["c", "a"],
    days: [
      ["2026-03-02", [["b", "e"], ["d"]], ["f"], 2],
      ["2026-03-01", [["g"]], [], 1],
    ],
  });
  expect(overview("open")).toEqual({ now: ["c", "a"], days: [] });
  // The oldest day on screen may go on further back, so it is not counted.
  expect(overview("done", true).days.map((day) => day[3])).toEqual([2, null]);
});

it("keeps the links of one message together", () => {
  const link = (id: string, message: string, day: string): WorkLink => ({
    id: WorkLinkId.make(id),
    url: `https://example.com/${id}`,
    name: id,
    about: null,
    kind: "page",
    sources: [
      {
        ...item("", "", "done").source,
        messageId: MessageId.make(message),
        givenAt: `${day}T09:00:00.000Z`,
        excerpt: "",
      },
    ],
  });
  const days = linkDays(
    [link("a", "m2", "2026-03-02"), link("b", "m2", "2026-03-02"), link("c", "m1", "2026-03-01")],
    headingOf,
  );
  expect(
    days.map(({ heading, messages }) => [heading, messages.map((links) => links.map((l) => l.id))]),
  ).toEqual([
    ["2026-03-02", [["a", "b"]]],
    ["2026-03-01", [["c"]]],
  ]);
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
