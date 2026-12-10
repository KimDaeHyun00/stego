import { buildWorkflowFeed, buildWorkflowTimeline } from "@stego-dev/client-runtime/workflows";
import type { WorkflowRun, WorkflowStep } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { workflowDiagramWaves, workflowDiagramWindow } from "./workflowRunDiagram.logic";

const two = (value: number) => String(value).padStart(2, "0");
const at = (minute: number, second = 0) => `2026-11-01T00:${two(minute)}:${two(second)}.000Z`;
const NOW = Date.parse(at(30));

const run = (fields: Partial<WorkflowRun> = {}): WorkflowRun => ({
  runId: "r",
  workflow: "release",
  version: 1,
  title: "r",
  status: "running",
  detail: null,
  result: null,
  pauses: 0,
  retired: false,
  resumesAt: null,
  parentRunId: null,
  parentStep: null,
  startedAt: at(0),
  updatedAt: at(0),
  endedAt: null,
  ...fields,
});
const step = (
  name: string,
  kind: WorkflowStep["kind"],
  from: string,
  to: string | null,
  fields: Partial<WorkflowStep> = {},
): WorkflowStep => ({
  name,
  kind,
  status: to === null ? "running" : "completed",
  attempts: 1,
  detail: null,
  threadId: null,
  environmentId: null,
  result: null,
  said: null,
  startedAt: from,
  endedAt: to,
  ...fields,
});

const wavesOf = (
  steps: ReadonlyArray<WorkflowStep>,
  extra: {
    readonly questions?: ReadonlyArray<string>;
    readonly loose?: ReadonlyArray<{ readonly name: string; readonly askedAt: string }>;
  } = {},
) =>
  workflowDiagramWaves({
    rows: buildWorkflowFeed(buildWorkflowTimeline({ run: run(), steps, children: [], nowMs: NOW })),
    questions: extra.questions ?? [],
    loose: extra.loose ?? [],
    nowMs: NOW,
  });

describe("workflowDiagramWaves", () => {
  it("lays steps down the time axis, parallel ones side by side in one wave", () => {
    const waves = wavesOf([
      step("triage", "agent", at(0), at(3), { threadId: "t1" }),
      step("review-a", "agent", at(3), at(5)),
      step("review-b", "agent", at(3), at(6)),
      step("merge", "step", at(6), at(7)),
    ]);
    expect(waves.map((wave) => wave.nodes.map((node) => node.name).join("+"))).toEqual([
      "triage",
      "review-a+review-b",
      "merge",
    ]);
    expect(waves[1]?.parallel).toBe(true);
    expect(waves[0]?.parallel).toBe(false);
    // Every node picks its step in the feed by the same key the feed uses.
    expect(waves[1]?.nodes.map((node) => node.key)).toEqual(["step:review-a", "step:review-b"]);
    expect(waves[2]?.nodes[0]).toMatchObject({
      tone: "done",
      live: false,
      durationMs: 60_000,
    });
  });

  it("reads a step's state in the feed's own tones", () => {
    const waves = wavesOf(
      [
        step("lint", "agent", at(0), at(2), { status: "failed", detail: "timed out" }),
        step("build", "agent", at(2), null),
        step("nap", "sleep", at(2), null),
        step("approve", "ask", at(2), null),
      ],
      { questions: [] },
    );
    const tones = waves.flatMap((wave) => wave.nodes.map((node) => `${node.name}:${node.tone}`));
    expect(tones).toEqual(["lint:failed", "build:working", "nap:quiet", "approve:input"]);
    // A running step counts in whole seconds and counts on.
    const build = waves.flatMap((wave) => wave.nodes).find((node) => node.name === "build");
    expect(build?.live).toBe(true);
    expect(build?.durationMs).toBe(28 * 60_000);
  });

  it("marks a beat whose question is open as waiting on a person, however plain its kind", () => {
    const waves = wavesOf([step("human-check", "wait", at(0), null)], {
      questions: ["human-check"],
    });
    expect(waves[0]?.nodes[0]?.tone).toBe("input");
  });

  it("folds quick bookkeeping steps into one quiet node with all their names", () => {
    const waves = wavesOf([
      step("load", "step", at(0), at(0)),
      step("switch", "step", at(0), at(0)),
      step("triage", "agent", at(0), at(3), { threadId: "t1" }),
    ]);
    const quick = waves[0]?.nodes[0];
    expect(quick?.kind).toBe("quick");
    expect(quick?.names).toEqual(["load", "switch"]);
    expect(quick?.key).toBe("quick:load");
    expect(waves).toHaveLength(2);
  });

  it("reads the run a step invoked as the step, with its title and workflow", () => {
    const child = run({ runId: "c", parentRunId: "r", parentStep: "check", title: "Check web" });
    const waves = workflowDiagramWaves({
      rows: buildWorkflowFeed(
        buildWorkflowTimeline({
          run: run(),
          steps: [step("check/start", "step", at(0), at(0)), step("check", "wait", at(0), at(4))],
          children: [child],
          nowMs: NOW,
        }),
      ),
      questions: [],
      loose: [],
      nowMs: NOW,
    });
    const node = waves[0]?.nodes[0];
    expect(node).toMatchObject({
      kind: "run",
      childTitle: "Check web",
      childWorkflow: "release",
    });
  });

  it("closes the diagram with questions whose step has not reached the rows yet", () => {
    const waves = wavesOf([step("triage", "agent", at(0), at(3), { threadId: "t1" })], {
      loose: [{ name: "approve", askedAt: at(29) }],
    });
    const last = waves.at(-1);
    expect(last?.nodes[0]).toMatchObject({
      key: "question:approve",
      kind: "ask",
      tone: "input",
      live: true,
    });
  });

  it("keeps retries on the node", () => {
    const waves = wavesOf([
      step("flake", "step", at(0), at(2), { attempts: 3, status: "completed" }),
    ]);
    expect(waves[0]?.nodes[0]?.attempts).toBe(3);
  });
});

describe("workflowDiagramWindow", () => {
  const wave = (
    name: string,
    fields: { readonly live?: boolean; readonly quick?: number } = {},
  ) => ({
    key: name,
    parallel: false,
    nodes: [
      {
        key: `step:${name}`,
        kind: fields.quick === undefined ? ("step" as const) : ("quick" as const),
        name,
        names: Array.from({ length: fields.quick ?? 1 }, (_, index) => `${name}:${index}`),
        tone: "done" as const,
        attempts: 1,
        durationMs: 1000,
        startMs: 0,
        live: fields.live ?? false,
        childTitle: null,
        childWorkflow: null,
      },
    ],
  });
  const manyWaves = (count: number, liveAt: number | null = null) =>
    Array.from({ length: count }, (_, index) => wave(`w${index}`, { live: index === liveAt }));

  it("hides nothing of a short run", () => {
    expect(workflowDiagramWindow(manyWaves(8))).toEqual({
      hiddenStart: 8,
      hiddenCount: 0,
      hiddenSteps: 0,
    });
    expect(workflowDiagramWindow(manyWaves(12))).toMatchObject({ hiddenCount: 0 });
  });

  it("folds the middle of a long run, keeping both ends of the story", () => {
    const window = workflowDiagramWindow(manyWaves(20));
    expect(window.hiddenStart).toBe(4);
    // Twenty waves less the four of the head and the six of the tail.
    expect(window.hiddenCount).toBe(10);
    expect(window.hiddenSteps).toBe(10);
  });

  it("never hides a wave still under way", () => {
    const waves = manyWaves(20, 8);
    const window = workflowDiagramWindow(waves);
    const hidden = waves.slice(window.hiddenStart, window.hiddenStart + window.hiddenCount);
    expect(hidden.flatMap((entry) => entry.nodes).some((node) => node.live)).toBe(false);
    expect(waves[8]?.nodes[0]?.live).toBe(true);
    // The fold closed ahead of it instead: the live wave and the tail are all shown.
    expect(window.hiddenCount).toBeLessThan(10);
    expect(window.hiddenCount).toBeGreaterThan(0);
  });

  it("counts the steps folded quick rows hold, not their nodes", () => {
    const waves = [...manyWaves(4), wave("quickies", { quick: 3 }), ...manyWaves(11)];
    const window = workflowDiagramWindow(waves);
    expect(window.hiddenCount).toBeGreaterThan(0);
    const hidden = waves.slice(window.hiddenStart, window.hiddenStart + window.hiddenCount);
    expect(hidden.some((entry) => entry.key === "quickies")).toBe(true);
    // The quick row's node is one of the hidden waves but counts as its three steps.
    expect(window.hiddenSteps).toBe(
      hidden.reduce((count, entry) => count + entry.nodes.length, 0) + 2,
    );
  });
});
