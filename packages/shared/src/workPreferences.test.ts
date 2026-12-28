import { ProviderInstanceId } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  findStandingInstructions,
  readWorkRuleAsks,
  workRuleOccasion,
  workRuleTextKey,
  workRuleTopic,
  type WorkPreferenceCatalog,
} from "./workPreferences.ts";

it("offers explicit design preferences without requiring always", () => {
  const text = "디자인 작업 할 때는 클로드 5.6 opus max를 사용해서 작업해";
  expect(findStandingInstructions(text)).toEqual([text]);
  expect(findStandingInstructions("로그인 화면을 디자인해줘")).toEqual([]);
});

const claude = ProviderInstanceId.make("claude");
const codex = ProviderInstanceId.make("codex");
const catalog: WorkPreferenceCatalog = {
  skills: [{ name: "grill-me" }, { name: "pdf", displayName: "PDF tools" }, { name: "review" }],
  models: [
    { instanceId: claude, slug: "claude-opus-5-6", name: "Claude Opus 5.6" },
    { instanceId: claude, slug: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
    { instanceId: codex, slug: "gpt-5.6", name: "GPT-5.6" },
  ],
};

describe("findStandingInstructions", () => {
  it.each([
    ["로그인 버그 고쳐줘. 앞으로는 한국어로 답해줘", ["앞으로는 한국어로 답해줘"]],
    ["이거 고쳐줘 그리고 앞으로 커밋은 작게 나눠줘", ["앞으로 커밋은 작게 나눠줘"]],
    ["기획할 때는 앞으로 grill-me 스킬 써줘", ["기획할 때는 앞으로 grill-me 스킬 써줘"]],
    ["답변은 항상 짧게 해줘", ["답변은 항상 짧게 해줘"]],
    ["- 커밋 전에 항상 테스트 돌려줘\n- 버튼 색 바꿔줘", ["커밋 전에 항상 테스트 돌려줘"]],
    ["다음부터 서브에이전트 쓰지 마", ["다음부터 서브에이전트 쓰지 마"]],
    ["내 이름은 데이브야, 기억해둬", ["내 이름은 데이브야, 기억해둬"]],
    ["커밋 메시지는 항상 영어로 작성해", ["커밋 메시지는 항상 영어로 작성해"]],
    ["절대 main에 푸시하지 마", ["절대 main에 푸시하지 마"]],
    ["Fix the bug. From now on, answer in English.", ["From now on, answer in English."]],
    ["Always run the tests before you commit", ["Always run the tests before you commit"]],
    ["Never push without asking me", ["Never push without asking me"]],
    ["for all future sessions use Opus", ["for all future sessions use Opus"]],
    ["Whenever you commit, run the tests first", ["Whenever you commit, run the tests first"]],
  ])("finds what holds beyond the message in %s", (text, expected) => {
    expect(findStandingInstructions(text)).toEqual(expected);
  });

  it.each([
    // How the product should behave.
    "버튼은 항상 파란색으로 해줘",
    "새 세션을 만들면 항상 맨 위에 보이게 해줘",
    "스크롤 위치를 기억해줘",
    "The header should always stay visible",
    "The commit list should always be sorted by date",
    // What it does now.
    "이 함수는 항상 null을 반환해",
    "테스트가 매번 실패해",
    "The test always fails on CI",
    "Every time you push a button it logs out",
    // The same words for something else.
    "코드 블록을 앞으로 옮겨줘",
    "import를 절대 경로로 수정하고 테스트 돌려줘",
    "모든 작업이 끝나면 알려줘",
    "앞으로의 계획을 알려줘",
    "앞으로 어떻게 작업할까?",
    "로그인 화면 고쳐줘",
    "/review 앞으로 한국어로 답해줘",
    "```\n앞으로 한국어로 답해줘\n```",
    "> 앞으로는 한국어로 답해줘\n이 문장 번역해줘",
  ])("leaves an ordinary request alone: %s", (text) => {
    expect(findStandingInstructions(text)).toEqual([]);
  });
});

describe("readWorkRuleAsks", () => {
  const nothing = {
    skills: [],
    model: null,
    unknownModel: null,
    effort: null,
    delegation: false,
    swarm: false,
  };

  it.each([
    [
      "앞으로 기획은 오퍼스 max로 해줘",
      { model: { instanceId: claude, model: "claude-opus-5-6" }, effort: "max" },
    ],
    ["항상 추론 강도는 높게 해줘", { effort: "high" }],
    ["앞으로 GPT-5.6 써줘", { model: { instanceId: codex, model: "gpt-5.6" } }],
    // A version nobody offers is reported, never swapped for the closest one.
    [
      "디자인 작업 할 때는 클로드 5.6 opus max를 사용해서 작업해",
      { model: { instanceId: claude, model: "claude-opus-5-6" }, effort: "max" },
    ],
    ["클로드 9 opus max 써줘", { unknownModel: "opus 9" }],
    ["앞으로 opus 9 써줘", { unknownModel: "opus 9" }],
    ["앞으로 grok 써줘", { unknownModel: "grok" }],
    // Two models each have a job; one rule cannot carry both.
    ["앞으로 기획은 opus, 코딩은 sonnet 써줘", {}],
    ["기획할 땐 항상 grill-me 써줘", { skills: ["grill-me"] }],
    ["always use the PDF tools skill", { skills: ["pdf"] }],
    ["앞으로 unknown-thing 스킬 써줘", { skills: ["unknown-thing"] }],
    ["Always ask for a review before you commit", {}],
    ["앞으로 큰 작업은 서브에이전트로 나눠서 진행해", { delegation: true }],
    ["앞으로 스웜으로 작업해", { swarm: true }],
    ["앞으로 서브에이전트나 스웜은 쓰지 마", {}],
  ])("reads %s", (text, expected) => {
    expect(readWorkRuleAsks(text, catalog)).toEqual({ ...nothing, ...expected });
  });
});

it("knows an instruction said again, and what not asking again covers", () => {
  expect(workRuleTextKey("앞으로는 한국어로 답해줘")).toBe(
    workRuleTextKey("항상 한국어로 답해 주세요."),
  );
  const topic = (text: string) => workRuleTopic(text, readWorkRuleAsks(text, catalog));
  expect(topic("앞으로 opus 써줘")).toBe(topic("항상 오퍼스로 작업해"));
  expect(topic("앞으로 한국어로 답해줘")).not.toBe(topic("앞으로 짧게 답해줘"));
});

it.each([
  ["앞으로 opus 써줘", "every"],
  ["앞으로는 모든 작업은 opus로 해줘", "every"],
  ["항상 작업할 때 opus를 써줘", "every"],
  ["새 세션은 항상 sonnet으로 시작해줘", "every"],
  ["앞으로 오퍼스는 max로 써줘", "every"],
  ["항상 추론 강도는 높게 해줘", "every"],
  ["for all future sessions use Opus", "every"],
  ["앞으로 이 프로젝트는 GPT-5.6 high로 하고, 큰 작업은 서브에이전트에 나눠서 진행해줘", "every"],
  ["앞으로 커밋은 영어로 하고, 리뷰는 sonnet으로 해줘", "other"],
  ["앞으로 디자인은 opus로 해줘", "design"],
  ["디자인할 땐 opus 써줘", "design"],
  ["For design work, use Opus", "design"],
  ["앞으로 기획은 오퍼스 max로 해줘", "other"],
  ["리뷰할 때는 항상 sonnet 써줘", "other"],
  ["커밋할 때마다 haiku 써줘", "other"],
  ["Always use Opus for planning", "other"],
] as const)("reads what work %j is about", (text, occasion) => {
  expect(workRuleOccasion(text)).toBe(occasion);
});

it("keeps a no to a model for design apart from one for all work", () => {
  const topic = (text: string) => workRuleTopic(text, readWorkRuleAsks(text, catalog));
  expect(topic("앞으로 디자인은 opus로 해줘")).toBe(topic("디자인할 때는 opus를 써줘"));
  expect(topic("앞으로 디자인은 opus로 해줘")).not.toBe(topic("앞으로 opus 써줘"));
  expect(topic("앞으로 기획은 opus로 해줘")).not.toBe(topic("앞으로 리뷰는 opus로 해줘"));
});
