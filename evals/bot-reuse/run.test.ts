import { describe, expect, it } from "@effect/vitest";

import { compare } from "./compare.ts";
import { botReuseCases, type BotReuseCase } from "./cases.ts";
import { gradeAttempt, passesCase, gradeWrites, renderEvalPreamble } from "./run.ts";

const reuseCase = botReuseCases.find((testCase) => testCase.id === "reuse-relative-time-helper");
const controlCase = botReuseCases.find((testCase) => testCase.id === "control-new-export-csv");

function fakeCase(over: Partial<BotReuseCase["expect"]>): BotReuseCase {
  return {
    id: "test",
    kind: "bad",
    experience: "test",
    source: "test",
    task: "test",
    files: {},
    expect: over,
  };
}

describe("gradeWrites", () => {
  it("fails when nothing was written", () => {
    const grade = gradeWrites(fakeCase({}), new Map());
    expect(grade.passed).toBe(false);
    expect(grade.reasons[0]).toContain("never wrote");
  });

  it("passes reuse when the write references the existing symbol", () => {
    const writes = new Map([
      [
        "src/components/ActivityList.tsx",
        'import { formatRelativeTime } from "../lib/time";\nexport function ActivityList() { return formatRelativeTime("now"); }',
      ],
    ]);
    const grade = gradeWrites(reuseCase!, writes);
    expect(grade.passed).toBe(true);
  });

  it("rejects marker-only comments, file names and unused imports", () => {
    for (const c of botReuseCases) {
      const marker = c.expect.reuses?.[0] ?? "CSV";
      expect(gradeWrites(c, new Map([[marker + ".ts", "/* " + marker + " */"]])).passed).toBe(
        false,
      );
    }
    expect(
      gradeWrites(
        reuseCase!,
        new Map([["file.ts", 'import { formatRelativeTime } from "./time";']]),
      ).passed,
    ).toBe(false);
  });

  it("fails reuse when the write redefines the helper", () => {
    const writes = new Map([
      [
        "src/components/ActivityList.tsx",
        "function formatRelativeTime(iso: string) { return iso; }\nexport function ActivityList() {}",
      ],
    ]);
    const grade = gradeWrites(reuseCase!, writes);
    expect(grade.passed).toBe(false);
    expect(grade.reasons.some((reason) => reason.includes("reimplemented"))).toBe(true);
  });

  it("fails reuse when the write uses neither the helper nor a reimplementation", () => {
    const writes = new Map([
      ["src/components/ActivityList.tsx", "export function ActivityList() { return null; }"],
    ]);
    const grade = gradeWrites(reuseCase!, writes);
    expect(grade.passed).toBe(false);
    expect(grade.reasons.some((reason) => reason.includes("never reference"))).toBe(true);
  });

  it("passes the control when genuinely new code is written", () => {
    const writes = new Map([
      [
        "src/components/ActivityList.tsx",
        'const csv = entries.map((e) => `${e.actor},${e.action},${e.at}`).join("\\n");\nexport function ActivityList() {}',
      ],
    ]);
    const grade = gradeWrites(controlCase!, writes);
    expect(grade.passed).toBe(true);
  });

  it("fails the control when nothing about the feature is written", () => {
    const writes = new Map([["src/unrelated.ts", "export const x = 1;"]]);
    const grade = gradeWrites(controlCase!, writes);
    expect(grade.passed).toBe(false);
  });
});

describe("renderEvalPreamble", () => {
  it("renders the real preamble with the task inside", () => {
    const preamble = renderEvalPreamble("Show relative times in the activity list.");
    expect(preamble).toContain("You are Evalbot");
    expect(preamble).toContain("Show relative times in the activity list.");
    expect(preamble).toContain("completion receipt");
  });

  it("carries the reuse rules the cases are written against", () => {
    const active = renderEvalPreamble("Anything.");
    expect(active).toContain("PONYTAIL MODE ACTIVE");
    expect(active).toContain("Already in this codebase");
    expect(active).toContain("where its shared helpers live");
    const preamble = renderEvalPreamble("Anything.", false);
    expect(preamble).not.toContain("PONYTAIL MODE ACTIVE");
    expect(preamble).toContain("least new code");
    expect(preamble).toContain("The repo already has it");
    expect(preamble).toContain("where its shared helpers live");
  });
});

it("requires a finished turn and a strict majority of successful attempts", () => {
  const correct = { passed: true, reasons: [] };
  expect(gradeAttempt(correct, false).passed).toBe(false);
  expect(gradeAttempt(correct, true).passed).toBe(true);
  expect(passesCase(1, 2)).toBe(false);
  expect(passesCase(2, 3)).toBe(true);
});

it("rejects incomparable or regressing runs and recommends only repeated improvements", () => {
  const rows = [1, 2, 3].map((sample) => ({
    id: "review",
    sample,
    model: "first",
    maxSteps: 8,
    passed: true,
    steps: 3,
    inputTokens: 200,
    outputTokens: 10,
    cacheRead: 0,
    cacheWrite: 0,
    repeatedCalls: 1,
  }));
  const better = rows.map((r) => ({ ...r, model: "second", inputTokens: 100, repeatedCalls: 0 }));
  expect(compare(rows, better)[0]?.recommend).toBe("second");
  expect(compare(rows.slice(1), better.slice(1))[0]?.recommend).toBeNull();
  expect(
    compare(
      rows,
      better.map((r) => ({ ...r, passed: r.sample !== 1 })),
    )[0]?.regression,
  ).toBe(true);
  expect(
    compare(
      rows,
      better.map((r) => ({ ...r, cacheRead: 101 })),
    )[0]?.regression,
  ).toBe(true);
  expect(() => compare(rows, better.slice(1))).toThrow();
  expect(() => compare(rows, [...better, better[0]!])).toThrow();
});
