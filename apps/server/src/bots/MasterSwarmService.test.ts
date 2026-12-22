import { assert, it } from "@effect/vitest";
import {
  BOT_LOOK_AROUND_DEFAULT,
  BotId,
  type Bot,
  type ModelSelection,
  ProviderFailoverChainId,
  ProviderInstanceId,
  ProviderPoolId,
  ProjectId,
  type WorkflowStartMasterSwarmInput,
} from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BotService from "./BotService.ts";
import { MASTER_SWARM_VERSION, MASTER_SWARM_WORKFLOW } from "../workflows/masterSwarm.ts";
import * as Workflows from "../workflows/Workflows.ts";
import { startMasterSwarm } from "./MasterSwarmService.ts";

type StartOptions = Parameters<Workflows.Workflows["Service"]["start"]>[2];
type StartCall = {
  readonly workflow: string;
  readonly input: unknown;
  readonly options: StartOptions;
};

const concreteModel = {
  instanceId: ProviderInstanceId.make("devin"),
  model: "swe-2-1-max",
  options: [{ id: "reasoning", value: "high" }],
} satisfies ModelSelection;

const makeBot = (overrides: Partial<Bot> = {}): Bot => ({
  id: BotId.make("bot:master"),
  name: "Master",
  purpose: "Coordinate the project",
  avatarSeed: "master",
  avatarHue: 20,
  projectId: ProjectId.make("project:trusted"),
  role: "master",
  modelSelection: concreteModel,
  reviewModelSelection: null,
  planGate: false,
  reviewGate: false,
  runtimeMode: "full-access",
  lookAround: BOT_LOOK_AROUND_DEFAULT,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  archivedAt: null,
  ...overrides,
});

const inputFor = (bot: Bot, idempotencyKey = "request-1"): WorkflowStartMasterSwarmInput => ({
  botId: bot.id,
  request: "Split and dispatch the migration.",
  baseRef: "main",
  idempotencyKey,
});

const makeHarness = (bots: ReadonlyArray<Bot>) => {
  const starts: Array<StartCall> = [];
  const runIds = new Map<string, string>();
  const layer = Layer.mergeAll(
    Layer.mock(BotService.BotService)({
      list: () => Effect.succeed({ bots: [...bots] }),
    }),
    Layer.mock(Workflows.Workflows)({
      start: (workflow, input, options) =>
        Effect.sync(() => {
          starts.push({ workflow, input, options });
          const known = runIds.get(options.idempotencyKey);
          if (known !== undefined) return { runId: known };
          const runId = `run-${runIds.size + 1}`;
          runIds.set(options.idempotencyKey, runId);
          return { runId };
        }),
    }),
  );
  return {
    starts,
    start: (input: WorkflowStartMasterSwarmInput) =>
      startMasterSwarm(input).pipe(Effect.provide(layer)),
  };
};

it.effect(
  "starts the fixed builtin workflow with server-derived project and concrete bot model",
  () =>
    Effect.gen(function* () {
      const bot = makeBot();
      const harness = makeHarness([bot]);

      const result = yield* harness.start(inputFor(bot));

      assert.deepStrictEqual(result, { runId: "run-1" });
      assert.lengthOf(harness.starts, 1);
      const [started] = harness.starts;
      assert.strictEqual(started?.workflow, MASTER_SWARM_WORKFLOW);
      assert.deepStrictEqual(started?.input, {
        botId: bot.id,
        botName: bot.name,
        request: "Split and dispatch the migration.",
        project: bot.projectId,
        baseRef: "main",
        model: concreteModel,
      });
      assert.deepStrictEqual(started?.options, {
        version: MASTER_SWARM_VERSION,
        idempotencyKey: `master-bot:${encodeURIComponent(bot.id)}:request-1`,
      });
    }),
);

it.effect("rejects missing, teammate, and archived bots before touching workflows", () =>
  Effect.gen(function* () {
    const master = makeBot();
    for (const bots of [
      [],
      [makeBot({ role: "teammate" })],
      [makeBot({ archivedAt: "2026-01-02T00:00:00.000Z" })],
    ]) {
      const harness = makeHarness(bots);
      const error = yield* Effect.flip(harness.start(inputFor(master)));
      assert.strictEqual(error._tag, "WorkflowRequestError");
      assert.include(error.message, "active master bot");
      assert.lengthOf(harness.starts, 0);
    }
  }),
);

it.effect("ignores spoofed project, bot, and model fields in the caller input", () =>
  Effect.gen(function* () {
    const bot = makeBot();
    const harness = makeHarness([bot]);
    const spoofed = {
      ...inputFor(bot),
      project: "project:spoofed",
      botName: "Spoofed master",
      model: { instanceId: "spoofed", model: "spoofed-model" },
    };

    yield* harness.start(spoofed);

    assert.deepStrictEqual(harness.starts[0]?.input, {
      botId: bot.id,
      botName: bot.name,
      request: "Split and dispatch the migration.",
      project: bot.projectId,
      baseRef: "main",
      model: concreteModel,
    });
  }),
);

it.effect("scopes duplicate idempotency keys by bot", () =>
  Effect.gen(function* () {
    const master = makeBot();
    const other = makeBot({
      id: BotId.make("bot:other"),
      name: "Other master",
      projectId: ProjectId.make("project:other"),
    });
    const harness = makeHarness([master, other]);

    const first = yield* harness.start(inputFor(master, "same-key"));
    const duplicate = yield* harness.start(inputFor(master, "same-key"));
    const otherBot = yield* harness.start(inputFor(other, "same-key"));

    assert.deepStrictEqual(duplicate, first);
    assert.notDeepEqual(otherBot, first);
    const keys = harness.starts.map(({ options }) => options.idempotencyKey);
    assert.lengthOf(harness.starts, 3);
    assert.strictEqual(keys[0], keys[1]);
    assert.notStrictEqual(keys[2], keys[0]);
    assert.include(keys[2], encodeURIComponent(other.id));
  }),
);

it.effect("rejects a master bot without a model selection", () =>
  Effect.gen(function* () {
    const bot = makeBot({ modelSelection: null });
    const harness = makeHarness([bot]);
    const error = yield* Effect.flip(harness.start(inputFor(bot)));
    assert.strictEqual(error._tag, "WorkflowRequestError");
    assert.include(error.message, "model selection");
    assert.lengthOf(harness.starts, 0);
  }),
);

it.effect("allows pooled and chained model selections for master and reviewer bots", () =>
  Effect.gen(function* () {
    const pooledModel = {
      ...concreteModel,
      poolId: ProviderPoolId.make("workers"),
    } satisfies ModelSelection;
    const chainedModel = {
      ...concreteModel,
      chainId: ProviderFailoverChainId.make("careful"),
      chainHopIndex: 0,
    } satisfies ModelSelection;
    const pooledAndChainedReviewer = {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      options: [{ id: "reasoning", value: "medium" }],
      poolId: ProviderPoolId.make("reviewers"),
      chainId: ProviderFailoverChainId.make("review-chain"),
      chainHopIndex: 1,
    } satisfies ModelSelection;

    for (const [index, selection] of [
      pooledModel,
      chainedModel,
      { ...pooledModel, chainId: ProviderFailoverChainId.make("careful"), chainHopIndex: 2 },
    ].entries()) {
      const bot = makeBot({
        modelSelection: selection,
        reviewGate: true,
        reviewModelSelection: null,
      });
      const harness = makeHarness([bot]);
      yield* harness.start(inputFor(bot, `inherited-${index}`));
      assert.lengthOf(harness.starts, 1);
      assert.deepStrictEqual(harness.starts[0]?.input, {
        botId: bot.id,
        botName: bot.name,
        reviewModel: selection,
        request: "Split and dispatch the migration.",
        project: bot.projectId,
        baseRef: "main",
        model: selection,
      });
    }

    const botWithSeparateReviewer = makeBot({
      modelSelection: pooledModel,
      reviewGate: true,
      reviewModelSelection: pooledAndChainedReviewer,
    });
    const harness = makeHarness([botWithSeparateReviewer]);
    yield* harness.start(inputFor(botWithSeparateReviewer, "separate-reviewer"));
    assert.lengthOf(harness.starts, 1);
    assert.deepStrictEqual(harness.starts[0]?.input, {
      botId: botWithSeparateReviewer.id,
      botName: botWithSeparateReviewer.name,
      reviewModel: pooledAndChainedReviewer,
      request: "Split and dispatch the migration.",
      project: botWithSeparateReviewer.projectId,
      baseRef: "main",
      model: pooledModel,
    });
  }),
);

it.effect(
  "synthesizes workerRoutes from explicit bot swarmRoutes and eligible same-project teammates",
  () =>
    Effect.gen(function* () {
      const claudePool = {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-4-6",
        options: [{ id: "reasoning", value: "high" }],
        poolId: ProviderPoolId.make("claude-opus-pool"),
        chainId: ProviderFailoverChainId.make("deep-chain"),
        chainHopIndex: 0,
      } satisfies ModelSelection;
      const codexPool = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
        poolId: ProviderPoolId.make("codex-pool"),
      } satisfies ModelSelection;
      const geminiPool = {
        instanceId: ProviderInstanceId.make("gemini"),
        model: "gemini-2.5-pro",
        poolId: ProviderPoolId.make("gemini-pool"),
      } satisfies ModelSelection;
      const overrideModel = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4-mini",
        poolId: ProviderPoolId.make("override-pool"),
      } satisfies ModelSelection;

      const collidingTeammateId = BotId.make("bot:colliding");
      const master = makeBot({
        swarmRoutes: [
          {
            id: "deep",
            label: "Deep Opus",
            description: "Complex architecture work",
            modelSelection: claudePool,
          },
          {
            id: `teammate:${collidingTeammateId}`,
            label: "Explicit override",
            description: "Takes precedence over auto-synthesized teammate route",
            modelSelection: overrideModel,
          },
        ],
      });
      const activeBackendTeammate = makeBot({
        id: BotId.make("bot:backend"),
        name: "Backend Engineer",
        purpose: "Server APIs and SQL migrations",
        role: "teammate",
        modelSelection: codexPool,
      });
      const collidingTeammate = makeBot({
        id: collidingTeammateId,
        name: "Colliding Teammate",
        purpose: "Should yield to explicit route with the same id",
        role: "teammate",
        modelSelection: geminiPool,
      });
      const archivedTeammate = makeBot({
        id: BotId.make("bot:archived"),
        name: "Archived Worker",
        purpose: "Must be excluded",
        role: "teammate",
        modelSelection: geminiPool,
        archivedAt: "2026-01-03T00:00:00.000Z",
      });
      const otherProjectTeammate = makeBot({
        id: BotId.make("bot:other-project"),
        name: "Other Project Worker",
        purpose: "Must be excluded",
        projectId: ProjectId.make("project:other"),
        role: "teammate",
        modelSelection: geminiPool,
      });
      const automaticTeammate = makeBot({
        id: BotId.make("bot:auto"),
        name: "Automatic Worker",
        purpose: "Has no pinned model",
        role: "teammate",
        modelSelection: null,
      });

      const harness = makeHarness([
        master,
        activeBackendTeammate,
        collidingTeammate,
        archivedTeammate,
        otherProjectTeammate,
        automaticTeammate,
      ]);
      yield* harness.start(inputFor(master, "routes-synthesis"));

      assert.lengthOf(harness.starts, 1);
      assert.deepStrictEqual(harness.starts[0]?.input, {
        botId: master.id,
        botName: master.name,
        workerRoutes: [
          {
            id: "deep",
            label: "Deep Opus",
            description: "Complex architecture work",
            model: claudePool,
          },
          {
            id: `teammate:${collidingTeammateId}`,
            label: "Explicit override",
            description: "Takes precedence over auto-synthesized teammate route",
            model: overrideModel,
          },
          {
            id: `teammate:${activeBackendTeammate.id}`,
            label: "Backend Engineer",
            description: "Server APIs and SQL migrations",
            model: codexPool,
          },
        ],
        request: "Split and dispatch the migration.",
        project: master.projectId,
        baseRef: "main",
        model: concreteModel,
      });
    }),
);
