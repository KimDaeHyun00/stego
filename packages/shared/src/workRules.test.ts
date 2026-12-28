import {
  NO_WORK_RULE_GRANTS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  WorkRuleId,
  type ServerProvider,
  type WorkRule,
} from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  rulesForRequest,
  rulesToTell,
  activeWorkRules,
  isSkillOffered,
  resolveWorkRuleModel,
  workRulesTextLength,
} from "./workRules.ts";

const here = ProjectId.make("here");
const elsewhere = ProjectId.make("elsewhere");
const claude = ProviderInstanceId.make("claude");

const rule = (id: string, change: Partial<WorkRule> = {}): WorkRule => ({
  id: WorkRuleId.make(id),
  text: id,
  scope: { projectId: null, code: true, bots: true },
  grants: NO_WORK_RULE_GRANTS,
  enabled: true,
  source: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  ...change,
});

const provider: ServerProvider = {
  instanceId: claude,
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [
    {
      slug: "opus",
      name: "Opus",
      isCustom: false,
      capabilities: {
        optionDescriptors: [
          {
            id: "effort",
            label: "Effort",
            type: "select",
            options: [
              { id: "high", label: "High" },
              { id: "max", label: "Max" },
            ],
          },
        ],
      },
    },
  ],
  slashCommands: [],
  skills: [
    { name: "tools:pdf", path: "/skills/pdf", enabled: true },
    { name: "grill-me", path: "/skills/grill-me", enabled: false },
  ],
};
const opus = { instanceId: claude, model: "opus" };
const modelFor = (rules: WorkRule[], change: Partial<ServerProvider> = {}) =>
  resolveWorkRuleModel({
    rules,
    surface: "code",
    projectId: here,
    providers: [{ ...provider, ...change }],
    base: opus,
  });

it("applies only the rules turned on for this place, the closest fit last", () => {
  const rules = [
    rule("this project", { scope: { projectId: here, code: true, bots: true } }),
    rule("everywhere"),
    rule("off", { enabled: false }),
    rule("bots only", { scope: { projectId: null, code: false, bots: true } }),
    rule("another project", { scope: { projectId: elsewhere, code: true, bots: true } }),
  ];
  expect(activeWorkRules(rules, { surface: "code", projectId: here }).map(({ id }) => id)).toEqual([
    "everywhere",
    "this project",
  ]);
  // A bot in this project would carry these three at once.
  expect(workRulesTextLength(rules.slice(1), rules[0]!)).toBe(
    ["this project", "everywhere", "bots only"].join("").length,
  );
});

it.each([
  "디자인 작업 할 때는 Opus를 써줘",
  "앞으로 디자인은 Opus로 해줘",
  "When designing, always use Opus",
])("limits %s to design requests", (text) => {
  const design = rule(text);
  const general = rule("항상 테스트해줘");
  for (const text of ["", "서버 오류 수정", "디자인 말고 API만 수정", "design a database schema"]) {
    expect(rulesForRequest([design, general], text)).toEqual([general]);
  }
  for (const text of [
    "로그인 화면 디자인해줘",
    "결제 화면을 리디자인해줘",
    "디자인 좀 다시 잡아줘",
    "Redesign the dashboard",
  ]) {
    expect(rulesForRequest([design, general], text)).toEqual([design, general]);
  }
});

it("tells every message the words of a design rule, and design alone what it may start", () => {
  const grants = { ...NO_WORK_RULE_GRANTS, skills: ["pdf"], delegation: true, swarm: true };
  const design = rule("디자인할 때는 pdf 스킬을 써줘", { grants });
  expect(rulesToTell([design], "로그인 화면 디자인해줘")).toEqual([design]);
  expect(rulesToTell([design], "서버 오류 수정")).toEqual([
    { ...design, grants: { ...grants, delegation: false, swarm: false } },
  ]);
});

describe("resolveWorkRuleModel", () => {
  const withModel = rule("model", { grants: { ...NO_WORK_RULE_GRANTS, model: opus } });
  const withEffort = (effort: string) =>
    rule("effort", { grants: { ...NO_WORK_RULE_GRANTS, effort } });

  it("starts on the agreed model and level", () => {
    expect(modelFor([])).toEqual({ type: "none" });
    expect(modelFor([withModel, withEffort("max")])).toEqual({
      type: "ready",
      selection: { ...opus, options: [{ id: "effort", value: "max" }] },
    });
  });

  it.each([
    ["the model is gone", [withModel], { models: [] }],
    ["the account is signed out", [withModel], { auth: { status: "unauthenticated" as const } }],
    ["the model has no such level", [withEffort("xhigh")], {}],
  ])("names what is missing instead of choosing another when %s", (_, rules, change) => {
    expect(modelFor(rules, change)).toMatchObject({ type: "unavailable", rule: rules[0] });
  });
});

it("finds a skill only where the agent can use it", () => {
  expect(isSkillOffered(provider, "PDF", null)).toBe(true);
  expect(isSkillOffered(provider, "grill-me", null)).toBe(false);
  const inFolder: ServerProvider = {
    ...provider,
    workspaceSnapshots: [
      {
        cwd: "/repo",
        checkedAt: provider.checkedAt,
        slashCommands: [],
        skills: [{ name: "local", path: "/repo/skills/local", enabled: true }],
      },
    ],
  };
  expect(isSkillOffered(inFolder, "local", "/repo")).toBe(true);
  expect(isSkillOffered(inFolder, "local", "/other")).toBe(false);
});
