import {
  NO_WORK_RULE_GRANTS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  WorkRuleSuggestionId,
  type ServerProvider,
  type WorkRuleSuggestion,
  type WorkSurface,
} from "@stego-dev/contracts";
import { readWorkRuleAsks, workPreferenceCatalog } from "@stego-dev/shared/workPreferences";
import { expect, it } from "vite-plus/test";

import { draftOfSuggestion, scopeSaid, withWords } from "./workRules.logic";

const here = ProjectId.make("project-here");
const codex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [
    { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null },
    { slug: "gpt-5.5", name: "GPT-5.5", isCustom: false, capabilities: null },
  ],
  slashCommands: [],
  skills: [
    { name: "pdf", path: "/skills/pdf", enabled: true },
    { name: "gh-fix-ci", path: "/skills/gh-fix-ci", enabled: true },
  ],
};
const catalog = workPreferenceCatalog([codex]);

const said = (text: string, surface: WorkSurface = "code"): WorkRuleSuggestion => ({
  id: WorkRuleSuggestionId.make("suggestion"),
  text,
  asks: readWorkRuleAsks(text, catalog),
  source: {
    surface,
    title: "Where it was said",
    projectId: here,
    threadId: ThreadId.make("thread"),
    messageId: null,
  },
  createdAt: "2026-01-01T00:00:00.000Z",
});

it.each([
  ["앞으로 커밋은 한국어로 써줘", "code", { projectId: here, code: true, bots: false }],
  ["앞으로 커밋은 한국어로 써줘", "bot", { projectId: here, code: false, bots: true }],
  ["모든 프로젝트에서 커밋은 한국어로 써줘", "code", { projectId: null, code: true, bots: true }],
  ["새 세션도 항상 짧게 답해줘", "bot", { projectId: here, code: true, bots: true }],
] as const)("offers %j, said to a %s, no wider than its words go", (text, surface, scope) => {
  expect(scopeSaid(said(text, surface))).toEqual(scope);
});

it("leaves helpers and swarms off, however clearly the words ask for them", () => {
  const suggestion = said("앞으로 GPT-5.5로 하고 서브에이전트에 나눠서 스웜으로 진행해줘");
  expect(suggestion.asks).toMatchObject({ delegation: true, swarm: true });
  expect(draftOfSuggestion(suggestion).grants).toEqual({
    ...NO_WORK_RULE_GRANTS,
    model: { instanceId: "codex", model: "gpt-5.5" },
  });
});

it("follows edited words without undoing what was refused", () => {
  const suggested = draftOfSuggestion(said("Always use the pdf skill and GPT-5.4"));
  expect(suggested.grants).toMatchObject({ skills: ["pdf"], model: { model: "gpt-5.4" } });
  const refused = { ...suggested, grants: { ...suggested.grants, skills: [] } };

  const edited = withWords(
    refused,
    "Always use the pdf skill, the gh-fix-ci skill and GPT-5.5, and split work between subagents",
    catalog,
  );
  expect(edited.grants).toEqual({
    ...NO_WORK_RULE_GRANTS,
    skills: ["gh-fix-ci"],
    model: { instanceId: "codex", model: "gpt-5.5" },
  });
  expect(withWords(edited, "Always answer briefly", catalog).grants).toEqual(NO_WORK_RULE_GRANTS);
});

it("offers no model that would start all work when the words name some of it", () => {
  const planning = said("앞으로 기획은 GPT-5.5로 해줘");
  expect(planning.asks.model).toMatchObject({ model: "gpt-5.5" });
  expect(draftOfSuggestion(planning).grants).toEqual(NO_WORK_RULE_GRANTS);
  expect(draftOfSuggestion(said("앞으로 디자인은 GPT-5.5로 해줘")).grants).toMatchObject({
    model: { model: "gpt-5.5" },
  });
});
