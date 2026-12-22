import type { WorkflowRun } from "@stego-dev/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  isMasterSwarmRunOfBot,
  masterSwarmBotTag,
  masterSwarmDisplayTitle,
  masterSwarmQuestionBotId,
  masterSwarmRunsOfBot,
  masterSwarmStepRole,
  readBotDetailSurface,
  readRecordedSwarmRunIds,
  readSelectedSwarmRunId,
  readSwarmPlanData,
  readSwarmRunIntegration,
  readSwarmRunJobCounts,
  readSwarmRunResult,
  recordSwarmRunId,
  rememberBotDetailSurface,
  rememberSelectedSwarmRunId,
  swarmJobIdFromStepName,
} from "./masterSwarm.logic";

// Node has no web storage; the logic only needs its four methods, so the fixture is a map.
const shim = () => {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (key: string) => store.get(key) ?? null,
    key: (index: number) => [...store.keys()][index] ?? null,
    removeItem: (key: string) => void store.delete(key),
    setItem: (key: string, value: string) => void store.set(key, value),
  } as Storage;
};
beforeEach(() => {
  globalThis.sessionStorage = shim();
  globalThis.localStorage = shim();
});

const run = (runId: string, tags?: ReadonlyArray<string>): WorkflowRun => ({
  runId,
  workflow: "stego-master-swarm",
  version: 1,
  title: `run ${runId}`,
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  ...(tags === undefined ? {} : { tags }),
  startedAt: "2026-12-01T10:00:00.000Z",
  updatedAt: "2026-12-01T10:00:00.000Z",
  endedAt: null,
});

describe("masterSwarm run scoping", () => {
  it("matches runs carrying the bot's tag or a recorded run id, never a bare name", () => {
    const recorded = new Set(["recorded-run"]);
    expect(isMasterSwarmRunOfBot(run("a", ["bot:bot-1"]), "bot-1", recorded)).toBe(true);
    expect(isMasterSwarmRunOfBot(run("recorded-run"), "bot-1", recorded)).toBe(true);
    expect(isMasterSwarmRunOfBot(run("a", ["bot:bot-2"]), "bot-1", recorded)).toBe(false);
    expect(isMasterSwarmRunOfBot(run("a"), "bot-1", recorded)).toBe(false);
    expect(isMasterSwarmRunOfBot(run("a", []), "bot-1", recorded)).toBe(false);
    expect(isMasterSwarmRunOfBot(run("a", ["bot-1"]), "bot-1", recorded)).toBe(false);
    expect(isMasterSwarmRunOfBot(run("other-run"), "bot-1", recorded)).toBe(false);
    expect(
      isMasterSwarmRunOfBot({ ...run("a", ["bot:bot-1"]), workflow: "other" }, "bot-1", recorded),
    ).toBe(false);
  });

  it("keeps the server's newest-first order in the filtered list, including proven runs", () => {
    const runs = [
      run("newest", ["bot:bot-1"]),
      run("foreign", ["bot:bot-2"]),
      run("older", ["bot:bot-1", "extra"]),
      run("proven"),
      run("unknown"),
    ];
    expect(
      masterSwarmRunsOfBot(runs, "bot-1", new Set(), new Set(["proven"])).map(
        (entry) => entry.runId,
      ),
    ).toEqual(["newest", "older", "proven"]);
  });

  it("tags with a prefix so a bare bot id never collides with a word of the workflow", () => {
    expect(masterSwarmBotTag("bot-1")).toBe("bot:bot-1");
  });

  it("reads the bot id out of an approval question's data, defensively", () => {
    expect(
      masterSwarmQuestionBotId({
        request: { title: "t", choices: [], data: { bot: { id: "bot-1", name: "n" } } },
      }),
    ).toBe("bot-1");
    expect(masterSwarmQuestionBotId({ request: { data: { bot: { name: "n" } } } })).toBeNull();
    expect(masterSwarmQuestionBotId({ request: { data: {} } })).toBeNull();
    expect(masterSwarmQuestionBotId({ request: null })).toBeNull();
    expect(masterSwarmQuestionBotId({ request: "junk" })).toBeNull();
  });

  it("records run ids newest first, deduplicated, scoped per bot and environment", () => {
    recordSwarmRunId("env-1", "bot-1", "run-1");
    recordSwarmRunId("env-1", "bot-1", "run-2");
    recordSwarmRunId("env-1", "bot-1", "run-1");
    expect([...readRecordedSwarmRunIds("env-1", "bot-1")]).toEqual(["run-1", "run-2"]);
    expect(readRecordedSwarmRunIds("env-1", "bot-2").size).toBe(0);
    expect(readRecordedSwarmRunIds("env-2", "bot-1").size).toBe(0);
  });
});

describe("masterSwarmDisplayTitle", () => {
  it("strips only this bot's repetitive server prefix", () => {
    expect(masterSwarmDisplayTitle("Master swarm for 마스터: 결제 모듈 리팩터링", "마스터")).toBe(
      "결제 모듈 리팩터링",
    );
    expect(masterSwarmDisplayTitle("Master swarm for 다른 봇: 작업", "마스터")).toBe(
      "Master swarm for 다른 봇: 작업",
    );
    expect(masterSwarmDisplayTitle("Master swarm for 마스터: ", "마스터")).toBe(
      "Master swarm for 마스터: ",
    );
  });
});

describe("swarmJobIdFromStepName", () => {
  it("decodes the uri-encoded job id", () => {
    expect(swarmJobIdFromStepName("dispatch/job/api")).toBe("api");
    expect(swarmJobIdFromStepName(`dispatch/job/${encodeURIComponent("한글 작업")}`)).toBe(
      "한글 작업",
    );
    expect(swarmJobIdFromStepName("dispatch/job/a%2Fb")).toBe("a/b");
  });

  it("reads nothing from other steps", () => {
    expect(swarmJobIdFromStepName("dispatch")).toBeNull();
    expect(swarmJobIdFromStepName("dispatch/job/")).toBeNull();
    expect(swarmJobIdFromStepName("plan")).toBeNull();
  });
});

describe("masterSwarmStepRole", () => {
  it("names the builtin's own steps", () => {
    expect(masterSwarmStepRole("plan")).toBe("planner");
    expect(masterSwarmStepRole("approve-plan")).toBe("approval");
    expect(masterSwarmStepRole("dispatch")).toBe("dispatch");
    expect(masterSwarmStepRole("dispatch/job/web")).toBe("job");
    expect(masterSwarmStepRole("something-else")).toBe("step");
  });
});

describe("readSwarmPlanData", () => {
  const canonicalData = () => ({
    body: "## Master swarm plan",
    approvalVersion: 1,
    autoIntegrate: false,
    request: "split the feature",
    project: "project-one",
    baseRef: "main",
    model: {
      instanceId: "devin",
      model: "swe-2-1-max",
      options: [{ id: "reasoning", value: "high" }],
    },
    concurrency: 2,
    jobs: [
      {
        id: "api",
        instruction: "build the api",
        paths: ["apps/server"],
        acceptanceCriteria: ["tests pass"],
        dependsOn: [],
      },
      {
        id: "web",
        instruction: "build the web ui",
        paths: ["apps/web"],
        acceptanceCriteria: ["browser tests pass"],
        dependsOn: ["api"],
      },
    ],
    waves: [["api"], ["web"]],
  });

  it("reads the workflow's complete canonical approval payload", () => {
    expect(readSwarmPlanData(canonicalData())).toEqual({
      complete: true,
      body: "## Master swarm plan",
      autoIntegrate: false,
      request: "split the feature",
      project: "project-one",
      baseRef: "main",
      model: {
        instanceId: "devin",
        model: "swe-2-1-max",
        options: [{ id: "reasoning", value: "high" }],
      },
      concurrency: 2,
      jobs: [
        {
          id: "api",
          instruction: "build the api",
          paths: ["apps/server"],
          acceptanceCriteria: ["tests pass"],
          dependsOn: [],
        },
        {
          id: "web",
          instruction: "build the web ui",
          paths: ["apps/web"],
          acceptanceCriteria: ["browser tests pass"],
          dependsOn: ["api"],
        },
      ],
      waves: [["api"], ["web"]],
      fallbackJson: null,
    });
  });

  it("carries the server's explicit auto-integrate approval fact", () => {
    expect(
      readSwarmPlanData({ ...canonicalData(), approvalVersion: 2, autoIntegrate: true })
        ?.autoIntegrate,
    ).toBe(true);
    const legacy = canonicalData() as Partial<ReturnType<typeof canonicalData>>;
    delete legacy.autoIntegrate;
    expect(readSwarmPlanData(legacy)?.autoIntegrate).toBe(false);
  });

  it("marks incomplete data as a fallback case while keeping its full preview", () => {
    const view = readSwarmPlanData({ ...canonicalData(), waves: undefined });
    expect(view?.complete).toBe(false);
    expect(view?.body).toBe("## Master swarm plan");
    expect(view?.fallbackJson).toBeNull();
  });

  it("drops misshapen jobs and tolerates missing parts", () => {
    const view = readSwarmPlanData({
      jobs: [{ id: "x" }, { id: "ok", instruction: "do" }, "junk", null],
    });
    expect(view?.complete).toBe(false);
    expect(view?.jobs).toEqual([
      { id: "ok", instruction: "do", paths: [], acceptanceCriteria: [], dependsOn: [] },
    ]);
    expect(view?.body).toBeNull();
    expect(readSwarmPlanData(null)).toBeNull();
    expect(readSwarmPlanData("string")).toBeNull();
  });

  it("falls back to verbatim json when an incomplete payload has no preview", () => {
    const view = readSwarmPlanData({ unexpected: true });
    expect(view?.fallbackJson).toBe('{\n  "unexpected": true\n}');
    expect(readSwarmPlanData({ body: "plan" })?.fallbackJson).toBeNull();
  });

  it("preserves optional pool and failover chain routing fields on model and reviewModel", () => {
    const view = readSwarmPlanData({
      ...canonicalData(),
      model: {
        instanceId: "codex",
        model: "gpt-5.4",
        poolId: "pool-team",
        chainId: "chain-primary",
        chainHopIndex: 0,
        options: [{ id: "reasoning", value: "high" }],
      },
      reviewModel: {
        instanceId: "claude",
        model: "claude-sonnet-4",
        poolId: "pool-review",
      },
    });
    expect(view?.complete).toBe(true);
    if (view?.complete) {
      expect(view.model).toEqual({
        instanceId: "codex",
        model: "gpt-5.4",
        poolId: "pool-team",
        chainId: "chain-primary",
        chainHopIndex: 0,
        options: [{ id: "reasoning", value: "high" }],
      });
      expect(view.reviewModel).toEqual({
        instanceId: "claude",
        model: "claude-sonnet-4",
        poolId: "pool-review",
        options: [],
      });
    }
  });

  it("ignores blank or invalid optional routing metadata on plan models", () => {
    const view = readSwarmPlanData({
      ...canonicalData(),
      model: {
        instanceId: "codex",
        model: "gpt-5.4",
        poolId: "   ",
        chainId: 42,
        chainHopIndex: -1,
      },
    });
    expect(view?.complete).toBe(true);
    if (view?.complete) {
      expect(view.model).toEqual({
        instanceId: "codex",
        model: "gpt-5.4",
        options: [],
      });
    }
  });

  it("preserves optional workerRoutes and per-job route/model assignments", () => {
    const view = readSwarmPlanData({
      ...canonicalData(),
      workerRoutes: [
        {
          id: "deep-arch",
          label: "Deep architecture",
          description: "Complex refactoring and design",
          model: {
            instanceId: "claude",
            model: "claude-opus-4-6",
            poolId: "claude-opus-pool",
            options: [{ id: "effort", value: "high" }],
          },
        },
        {
          id: "backend",
          label: "Backend coding",
          model: {
            instanceId: "codex",
            model: "gpt-5.4",
            poolId: "codex-pool",
            chainId: "chain-primary",
            chainHopIndex: 0,
          },
        },
        // Duplicate id and malformed entries are ignored cleanly.
        {
          id: "deep-arch",
          label: "Duplicate ignored",
          model: { instanceId: "claude", model: "claude-sonnet-4" },
        },
        { id: "missing-model", label: "Broken" },
        null,
      ],
      jobs: [
        {
          id: "api",
          instruction: "build the api",
          paths: ["apps/server"],
          acceptanceCriteria: ["tests pass"],
          dependsOn: [],
          route: "deep-arch",
          model: {
            instanceId: "claude",
            model: "claude-opus-4-6",
            poolId: "claude-opus-pool",
            options: [{ id: "effort", value: "high" }],
          },
        },
        {
          id: "web",
          instruction: "build the web ui",
          paths: ["apps/web"],
          acceptanceCriteria: ["browser tests pass"],
          dependsOn: ["api"],
          route: "backend",
          model: {
            instanceId: "codex",
            model: "gpt-5.4",
            poolId: "codex-pool",
          },
        },
      ],
    });

    expect(view?.complete).toBe(true);
    if (view?.complete) {
      expect(view.workerRoutes).toEqual([
        {
          id: "deep-arch",
          label: "Deep architecture",
          description: "Complex refactoring and design",
          model: {
            instanceId: "claude",
            model: "claude-opus-4-6",
            poolId: "claude-opus-pool",
            options: [{ id: "effort", value: "high" }],
          },
        },
        {
          id: "backend",
          label: "Backend coding",
          model: {
            instanceId: "codex",
            model: "gpt-5.4",
            poolId: "codex-pool",
            chainId: "chain-primary",
            chainHopIndex: 0,
            options: [],
          },
        },
      ]);
      expect(view.jobs[0]).toEqual({
        id: "api",
        instruction: "build the api",
        paths: ["apps/server"],
        acceptanceCriteria: ["tests pass"],
        dependsOn: [],
        route: "deep-arch",
        model: {
          instanceId: "claude",
          model: "claude-opus-4-6",
          poolId: "claude-opus-pool",
          options: [{ id: "effort", value: "high" }],
        },
      });
      expect(view.jobs[1]).toEqual({
        id: "web",
        instruction: "build the web ui",
        paths: ["apps/web"],
        acceptanceCriteria: ["browser tests pass"],
        dependsOn: ["api"],
        route: "backend",
        model: {
          instanceId: "codex",
          model: "gpt-5.4",
          poolId: "codex-pool",
          options: [],
        },
      });
    }
  });

  it("omits route, job model, and workerRoutes keys when absent or invalid", () => {
    const view = readSwarmPlanData({
      ...canonicalData(),
      workerRoutes: [{ id: "   ", label: "Blank", model: { instanceId: "a", model: "b" } }],
      jobs: [
        {
          id: "api",
          instruction: "build the api",
          paths: ["apps/server"],
          acceptanceCriteria: ["tests pass"],
          dependsOn: [],
          route: "   ",
          model: { instanceId: "only-instance" },
        },
        {
          id: "web",
          instruction: "build the web ui",
          paths: ["apps/web"],
          acceptanceCriteria: ["browser tests pass"],
          dependsOn: ["api"],
        },
      ],
    });

    expect(view?.complete).toBe(true);
    if (view?.complete) {
      expect("workerRoutes" in view).toBe(false);
      expect("route" in view.jobs[0]!).toBe(false);
      expect("model" in view.jobs[0]!).toBe(false);
    }
  });
});

describe("readSwarmRunResult", () => {
  it("reads each job outcome with its text", () => {
    expect(
      readSwarmRunResult({
        jobs: [
          { id: "a", outcome: "done", value: "shipped" },
          { id: "b", outcome: "failed", reason: "no start" },
          { id: "c", outcome: "blocked", reason: "dependency failed" },
          { id: "d", outcome: "unknown" },
          { outcome: "done" },
        ],
      }),
    ).toEqual([
      { id: "a", outcome: "done", text: "shipped" },
      { id: "b", outcome: "failed", text: "no start" },
      { id: "c", outcome: "blocked", text: "dependency failed" },
    ]);
    expect(readSwarmRunResult(null)).toEqual([]);
    expect(readSwarmRunResult({})).toEqual([]);
  });
});

describe("readSwarmRunJobCounts", () => {
  it("counts done, failed and blocked jobs without treating completion as success", () => {
    expect(
      readSwarmRunJobCounts({
        jobs: [
          { id: "a", outcome: "done", value: "shipped" },
          { id: "b", outcome: "failed", reason: "no start" },
          { id: "c", outcome: "blocked", reason: 'dependency "b" failed' },
        ],
        integration: "not started: review each worktree and resolve conflicts manually",
      }),
    ).toEqual({ total: 3, done: 1, failed: 1, blocked: 1 });
  });

  it("refuses malformed or partial result data rather than inventing a count", () => {
    expect(readSwarmRunJobCounts(null)).toBeNull();
    expect(readSwarmRunJobCounts({})).toBeNull();
    expect(readSwarmRunJobCounts({ jobs: [] })).toBeNull();
    expect(readSwarmRunJobCounts({ jobs: [{ id: "a", outcome: "mystery" }] })).toBeNull();
    expect(
      readSwarmRunJobCounts({
        jobs: [{ id: "a", outcome: "done", value: "ok" }, { outcome: "failed" }],
      }),
    ).toBeNull();
  });
});

describe("readSwarmRunIntegration", () => {
  it("reads each structured integration status with its exact fields", () => {
    const fixtures = [
      {
        status: "merged",
        branch: "swarm/integration/run-1",
        commit: "a94a8fe5ccb19ba61c4c0873d391e987982fbbd3",
        paths: ["src/one.ts", "src/두 번째.ts"],
        reason: null,
      },
      { status: "unchanged", branch: null, commit: null, paths: [], reason: null },
      {
        status: "conflict",
        branch: null,
        commit: null,
        paths: ["src/shared.ts"],
        reason: "overlapping worker edits",
      },
      {
        status: "blocked",
        branch: null,
        commit: null,
        paths: [],
        reason: 'job "api" ended as failed',
      },
    ] as const;

    for (const integration of fixtures) {
      expect(readSwarmRunIntegration({ integration })).toEqual(integration);
    }
  });

  it("leaves legacy text and malformed integration data unrendered", () => {
    expect(readSwarmRunIntegration(null)).toBeNull();
    expect(readSwarmRunIntegration({})).toBeNull();
    expect(
      readSwarmRunIntegration({
        integration: "not started: review each worktree and resolve conflicts manually",
      }),
    ).toBeNull();
    expect(
      readSwarmRunIntegration({
        integration: { status: "merged", branch: null, commit: null, paths: [] },
      }),
    ).toBeNull();
    expect(
      readSwarmRunIntegration({
        integration: { status: "unknown", branch: null, commit: null, paths: [], reason: null },
      }),
    ).toBeNull();
  });

  it("refuses integration data whose paths are not safe repository-relative text", () => {
    const integration = {
      status: "conflict",
      branch: null,
      commit: null,
      paths: ["src/shared.ts"],
      reason: "overlap",
    } as const;
    for (const path of [
      "../outside.ts",
      "src/../../outside.ts",
      "/tmp/outside.ts",
      "\\tmp\\outside.ts",
      "C:\\tmp\\outside.ts",
      "src/control\n.ts",
      "",
    ]) {
      expect(
        readSwarmRunIntegration({ integration: { ...integration, paths: [path] } }),
      ).toBeNull();
    }
    expect(
      readSwarmRunIntegration({ integration: { ...integration, paths: ["src/ok.ts", 3] } }),
    ).toBeNull();
    expect(
      readSwarmRunIntegration({
        integration: { ...integration, paths: ["src/ok.ts", "src/ok.ts"] },
      }),
    ).toBeNull();
  });
});

describe("scoped selection storage", () => {
  it("keeps and recovers the selection per environment and bot without leaks", () => {
    rememberSelectedSwarmRunId("env-1", "bot-1", "run-1");
    rememberSelectedSwarmRunId("env-1", "bot-2", "run-2");
    expect(readSelectedSwarmRunId("env-1", "bot-1")).toBe("run-1");
    expect(readSelectedSwarmRunId("env-1", "bot-2")).toBe("run-2");
    expect(readSelectedSwarmRunId("env-2", "bot-1")).toBeNull();
    rememberSelectedSwarmRunId("env-1", "bot-1", null);
    expect(readSelectedSwarmRunId("env-1", "bot-1")).toBeNull();
  });

  it("keeps the surface choice per bot", () => {
    expect(readBotDetailSurface("env-1", "bot-1")).toBeNull();
    rememberBotDetailSurface("env-1", "bot-1", "swarm");
    expect(readBotDetailSurface("env-1", "bot-1")).toBe("swarm");
    expect(readBotDetailSurface("env-1", "bot-2")).toBeNull();
    rememberBotDetailSurface("env-1", "bot-1", "chat");
    expect(readBotDetailSurface("env-1", "bot-1")).toBe("chat");
  });
});
