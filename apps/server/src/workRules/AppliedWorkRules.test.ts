import { assert, it } from "@effect/vitest";
import {
  NO_WORK_RULE_GRANTS,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type WorkRuleGrants,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkRecordTestkit from "../workRecord/workRecord.testkit.ts";
import * as AppliedWorkRules from "./AppliedWorkRules.ts";
import * as WorkRules from "./WorkRules.ts";

const claude = ProviderInstanceId.make("claude");
const opus = { instanceId: claude, model: "opus" };
const sonnet = { instanceId: claude, model: "sonnet" };
const model = (slug: string) => ({ slug, name: slug, isCustom: false, capabilities: null });
const provider: ServerProvider = {
  instanceId: claude,
  driver: ProviderDriverKind.make("claudeAgent"),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [model("opus"), model("sonnet")],
  slashCommands: [],
  skills: [{ name: "review", path: "/skills/review", enabled: true }],
};

const layerWith = (offered: ServerProvider) =>
  AppliedWorkRules.layer.pipe(
    Layer.provideMerge(WorkRules.layer),
    Layer.provide(ProviderRegistryMock.layer([offered])),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provideMerge(WorkRecordTestkit.layer),
  );

const remember = (text: string, grants: Partial<WorkRuleGrants>) =>
  Effect.flatMap(WorkRules.WorkRules, (rules) =>
    rules.create({
      text,
      scope: { projectId: null, code: true, bots: true },
      grants: { ...NO_WORK_RULE_GRANTS, ...grants },
    }),
  );

const work = {
  surface: "code",
  projectId: WorkRecordTestkit.projectId,
  prompt: "버그 고쳐줘",
} as const;
const noteFor = (leadsSwarms = false) =>
  Effect.flatMap(AppliedWorkRules.AppliedWorkRules, (applied) =>
    applied.noteFor({ ...work, instanceId: claude, cwd: "/repo", leadsSwarms }),
  );

it.effect("keeps conditional models and delegation out of unrelated bot tasks", () =>
  Effect.gen(function* () {
    const applied = yield* AppliedWorkRules.AppliedWorkRules;
    yield* remember("디자인할 땐 Opus랑 서브에이전트를 써줘", { model: opus, delegation: true });
    const bot = { ...work, surface: "bot", base: sonnet } as const;
    assert.deepEqual(yield* applied.modelFor(bot), sonnet);
    assert.deepEqual(yield* applied.modelFor({ ...bot, prompt: "로그인 화면 디자인해줘" }), opus);
    const turn = { ...work, instanceId: claude, cwd: "/repo", leadsSwarms: false };
    assert.include(yield* applied.noteFor(turn), "They did not agree to helpers");
    // Carrying out an approved plan asks nothing back, and still is the design work it was.
    assert.include(
      yield* applied.noteFor({ ...turn, prompt: "로그인 화면 디자인해줘" }),
      "They agreed to helpers",
    );
  }).pipe(Effect.provide(layerWith(provider))),
);

it.effect("starts new work on the agreed model", () =>
  Effect.gen(function* () {
    const applied = yield* AppliedWorkRules.AppliedWorkRules;
    assert.deepEqual(yield* applied.modelFor({ ...work, base: sonnet }), sonnet);
    // The words name a model, but only the grant sets one.
    yield* remember("Always use Opus for planning", {});
    assert.deepEqual(yield* applied.modelFor({ ...work, base: sonnet }), sonnet);
    yield* remember("Always use Opus", { model: opus });
    assert.deepEqual(yield* applied.modelFor({ ...work, base: sonnet }), opus);
  }).pipe(Effect.provide(layerWith(provider))),
);

it.effect("stops instead of putting another model in the place of a missing one", () =>
  Effect.gen(function* () {
    const applied = yield* AppliedWorkRules.AppliedWorkRules;
    yield* remember("Always use Opus", { model: opus });
    const error = yield* Effect.flip(applied.modelFor({ ...work, base: sonnet }));
    assert.include(error.message, "opus");
    assert.include(error.message, "Always use Opus");
  }).pipe(Effect.provide(layerWith({ ...provider, models: [model("sonnet")] }))),
);

it.effect("tells a turn which helpers, swarms and skills were agreed to", () =>
  Effect.gen(function* () {
    const rules = yield* WorkRules.WorkRules;
    yield* remember("Always split big work over helpers and a swarm", {});
    const refused = yield* noteFor(true);
    assert.include(refused, "They did not agree to helpers");
    assert.include(refused, "They did not agree to a swarm");

    const [rule] = yield* rules.list;
    const grants = { ...NO_WORK_RULE_GRANTS, delegation: true, swarm: true };
    yield* rules.update({ id: rule!.id, grants });
    const agreed = yield* noteFor(true);
    assert.include(agreed, "They agreed to helpers");
    assert.include(agreed, "They agreed to a swarm");
    assert.include(yield* noteFor(false), "Only a captain bot can start a swarm");

    yield* rules.update({ id: rule!.id, enabled: false });
    assert.isUndefined(yield* noteFor());
    yield* remember("Always check with the review skill", { skills: ["review"] });
    assert.notInclude(yield* noteFor(), "finds no skill");
    yield* remember("Always check with the audit skill", { skills: ["audit"] });
    assert.include(yield* noteFor(), 'finds no skill "audit"');
  }).pipe(Effect.provide(layerWith(provider))),
);
