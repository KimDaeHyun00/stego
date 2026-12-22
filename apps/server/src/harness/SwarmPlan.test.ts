import { describe, expect, it } from "@effect/vitest";

import {
  buildSwarmPlan,
  selectReadyWave,
  type SwarmExecutionGates,
  type SwarmJobPlan,
} from "./SwarmPlan.ts";

const job = (
  id: string,
  paths: ReadonlyArray<string>,
  dependsOn: ReadonlyArray<string> = [],
): SwarmJobPlan => ({
  id,
  instruction: `Implement ${id}.`,
  paths,
  acceptanceCriteria: [`${id} meets its acceptance criteria.`],
  dependsOn,
});

const planWith = (jobs: ReadonlyArray<SwarmJobPlan>, concurrency = 2) =>
  buildSwarmPlan({ jobs, concurrency });

describe("buildSwarmPlan", () => {
  it("builds dependency-ordered, conflict-aware, bounded waves deterministically", () => {
    const plan = planWith(
      [
        job("alpha", ["src"]),
        job("beta", ["SRC/feature.ts"]),
        job("gamma", ["docs/readme.md"]),
        job("delta", ["tests/alpha.test.ts"], ["alpha"]),
      ],
      2,
    );

    expect(plan.concurrency).toBe(2);
    expect(plan.jobs.map((entry) => entry.id)).toEqual(["alpha", "beta", "gamma", "delta"]);
    expect(plan.waves.map((wave) => wave.map((entry) => entry.id))).toEqual([
      ["alpha", "gamma"],
      ["beta", "delta"],
    ]);
    for (const wave of plan.waves) expect(wave.length).toBeLessThanOrEqual(plan.concurrency);
  });

  it("normalizes portable relative ownership paths", () => {
    const plan = planWith([job("one", [".\\src//nested\\"], [])], 1);

    expect(plan.jobs[0]?.paths).toEqual(["src/nested"]);
  });

  it("serializes case-alike exact ownership on Windows-safe path semantics", () => {
    const plan = planWith([job("upper", ["src/Same.ts"]), job("lower", ["src/same.ts"])], 2);

    expect(plan.waves.map((wave) => wave.map((entry) => entry.id))).toEqual([["upper"], ["lower"]]);
  });

  it("rejects absolute and escaping ownership paths", () => {
    const escaping = [
      "../outside.ts",
      "src/../../outside.ts",
      "/absolute.ts",
      "C:\\absolute.ts",
      "C:relative.ts",
      "\\\\server\\share\\file.ts",
    ];

    for (const path of escaping) {
      expect(() => planWith([job("escape", [path])], 1)).toThrow(/escapes the project root/);
    }
    expect(() => planWith([job("root", ["."])], 1)).toThrow(/does not name a file or directory/);
  });

  it("rejects duplicate ids, dependencies, and same-job ownership entries", () => {
    expect(() => planWith([job("same", ["src/a.ts"]), job("same", ["src/b.ts"])], 1)).toThrow(
      /job id "same" twice/,
    );
    expect(() =>
      planWith([job("dependent", ["src/a.ts"], ["same", "same"]), job("same", ["src/b.ts"])], 1),
    ).toThrow(/depends on "same" twice/);
    expect(() => planWith([job("owner", ["src/A.ts", "src/a.ts"])], 1)).toThrow(
      /assigned path "src\/a\.ts" twice/,
    );
  });

  it("rejects unknown dependencies, self-dependencies, cycles, and empty criteria", () => {
    expect(() => planWith([job("one", ["src/a.ts"], ["missing"])], 1)).toThrow(
      /depends on unknown job "missing"/,
    );
    expect(() => planWith([job("one", ["src/a.ts"], ["one"])], 1)).toThrow(/depends on itself/);
    expect(() =>
      planWith([job("one", ["src/a.ts"], ["two"]), job("two", ["src/b.ts"], ["one"])], 1),
    ).toThrow(/dependencies form a cycle/);
    expect(() =>
      buildSwarmPlan({
        concurrency: 1,
        jobs: [{ ...job("one", ["src/a.ts"]), acceptanceCriteria: [] }],
      }),
    ).toThrow(/acceptanceCriteria/);
  });

  it("preserves optional trimmed routes, omits route keys when unset, and rejects blank routes", () => {
    const plan = planWith(
      [{ ...job("routed", ["src/a.ts"]), route: "  deep  " }, job("default-model", ["src/b.ts"])],
      2,
    );

    expect(plan.jobs[0]?.route).toBe("deep");
    expect("route" in (plan.jobs[1] ?? {})).toBe(false);
    expect(() => planWith([{ ...job("blank-route", ["src/c.ts"]), route: "   " }], 1)).toThrow(
      /`route` must be a non-empty string/,
    );
  });
});

describe("selectReadyWave", () => {
  it("never reselects running or terminal jobs and counts running work toward the limit", () => {
    const plan = planWith(
      [
        job("running", ["src/running.ts"]),
        job("completed", ["src/completed.ts"]),
        job("failed", ["src/failed.ts"]),
        job("pending", ["src/pending.ts"]),
      ],
      2,
    );

    const wave = selectReadyWave({
      plan,
      statuses: { running: "running", completed: "completed", failed: "failed" },
    });

    expect(wave.jobs.map((entry) => entry.id)).toEqual(["pending"]);
    expect(wave.running.map((entry) => entry.id)).toEqual(["running"]);
    expect(wave.runningCount).toBe(1);
    expect(wave.availableSlots).toBe(1);
  });

  it("blocks only dependents of a failure while independent branches continue", () => {
    const plan = planWith(
      [
        job("failed-base", ["src/base.ts"]),
        job("dependent", ["src/dependent.ts"], ["failed-base"]),
        job("independent", ["src/independent.ts"]),
      ],
      2,
    );

    const wave = selectReadyWave({ plan, statuses: { "failed-base": "failed" } });

    expect(wave.jobs.map((entry) => entry.id)).toEqual(["independent"]);
    expect(wave.blocked).toEqual([
      { id: "dependent", dependency: "failed-base", reason: "dependency-failed" },
    ]);
  });

  it("does not overlap ownership with running work even when a slot is open", () => {
    const plan = planWith(
      [
        job("running", ["src"]),
        job("descendant", ["SRC/nested.ts"]),
        job("separate", ["docs/readme.md"]),
      ],
      2,
    );

    const wave = selectReadyWave({ plan, statuses: { running: "running" } });

    expect(wave.jobs.map((entry) => entry.id)).toEqual(["separate"]);
  });

  it("keeps input priority while skipping conflicts and filling bounded slots", () => {
    const plan = planWith(
      [
        job("first", ["src/a.ts"]),
        job("conflicting", ["src/A.ts"]),
        job("second", ["src/b.ts"]),
        job("third", ["src/c.ts"]),
      ],
      2,
    );

    const wave = selectReadyWave({ plan });

    expect(wave.jobs.map((entry) => entry.id)).toEqual(["first", "second"]);
  });

  it("cancel, budget, and approval gates stop every new dispatch without hiding running work", () => {
    const plan = planWith(
      [job("running", ["src/running.ts"]), job("pending", ["src/pending.ts"])],
      2,
    );
    const scenarios: ReadonlyArray<readonly [SwarmExecutionGates, ReadonlyArray<string>]> = [
      [{ cancelled: true }, ["cancelled"]],
      [{ budgetExhausted: true }, ["budget-exhausted"]],
      [{ approval: "pending" }, ["approval-pending"]],
      [{ approval: "rejected" }, ["approval-rejected"]],
    ];

    for (const [gates, expected] of scenarios) {
      const wave = selectReadyWave({ plan, statuses: { running: "running" }, gates });
      expect(wave.jobs).toEqual([]);
      expect(wave.gateBlocks).toEqual(expected);
      expect(wave.running.map((entry) => entry.id)).toEqual(["running"]);
    }
  });

  it("schedules dependents only after every dependency completes", () => {
    const plan = planWith(
      [
        job("one", ["src/one.ts"]),
        job("two", ["src/two.ts"]),
        job("join", ["src/join.ts"], ["one", "two"]),
      ],
      2,
    );

    expect(
      selectReadyWave({ plan, statuses: { one: "completed" } }).jobs.map((entry) => entry.id),
    ).toEqual(["two"]);
    expect(
      selectReadyWave({ plan, statuses: { one: "completed", two: "completed" } }).jobs.map(
        (entry) => entry.id,
      ),
    ).toEqual(["join"]);
  });
});
