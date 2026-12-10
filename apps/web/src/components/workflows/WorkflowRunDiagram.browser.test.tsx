import { buildWorkflowFeed, buildWorkflowTimeline } from "@stego-dev/client-runtime/workflows";
import type { WorkflowQuestion, WorkflowRun, WorkflowStep } from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { WorkflowRunDiagram } from "./WorkflowRunDiagram";

const two = (value: number) => String(value).padStart(2, "0");
const at = (minute: number, second = 0) => `2026-11-01T00:${two(minute)}:${two(second)}.000Z`;
const NOW = Date.parse(at(30));

const run: WorkflowRun = {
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
};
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

const rowsOf = (steps: ReadonlyArray<WorkflowStep>) =>
  buildWorkflowFeed(buildWorkflowTimeline({ run, steps, children: [], nowMs: NOW }));

const diagram = (
  steps: ReadonlyArray<WorkflowStep>,
  fields: {
    readonly focus?: string | null;
    readonly onPick?: (key: string) => void;
    readonly loose?: ReadonlyArray<WorkflowQuestion>;
  } = {},
) => (
  <WorkflowRunDiagram
    rows={rowsOf(steps)}
    loose={fields.loose ?? []}
    questions={(fields.loose ?? []).map((question) => question.name)}
    focus={fields.focus ?? null}
    current={null}
    live
    nowMs={NOW}
    onPick={fields.onPick ?? (() => {})}
  />
);

describe("WorkflowRunDiagram", () => {
  it("lays parallel steps side by side in one wave and picks a step in the feed", async () => {
    const onPick = vi.fn();
    await using screen = await render(
      diagram(
        [
          step("triage", "agent", at(0), at(3), { threadId: "t1" }),
          step("review-a", "agent", at(3), at(5)),
          step("review-b", "agent", at(3), at(6)),
          step("merge", "step", at(6), at(7)),
        ],
        { onPick },
      ),
    );
    // The two reviews share one wave, which says so; the others stand alone.
    expect(document.querySelectorAll("[role=group]")).toHaveLength(1);
    const group = document.querySelector("[role=group]");
    expect(group?.textContent).toContain("review-a");
    expect(group?.textContent).toContain("review-b");
    expect(group?.textContent).not.toContain("merge");
    await expect.element(screen.getByRole("button", { name: /merge/ })).toBeVisible();

    await screen.getByRole("button", { name: /review-a/ }).click();
    expect(onPick).toHaveBeenCalledWith("step:review-a");
  });

  it("marks the picked step and reads a running step's time as it counts", async () => {
    await using screen = await render(
      diagram([step("build", "agent", at(2), null)], { focus: "step:build" }),
    );
    const node = screen.getByRole("button", { name: /build/ });
    await expect.element(node).toBeVisible();
    expect(document.querySelector("[aria-current=true]")?.textContent).toContain("build");
    // Started twenty-eight minutes ago and still under way.
    expect(document.querySelector("[aria-current=true]")?.textContent).toContain("28m");
  });

  it("folds a long run's middle away and opens it again", async () => {
    const steps = Array.from({ length: 20 }, (_, index) =>
      step(`w${index}`, "agent", at(index), at(index + 1)),
    );
    await using screen = await render(diagram(steps));
    await expect.element(screen.getByRole("button", { name: /more steps/ })).toBeVisible();
    // The head and the tail are there; the middle is not.
    expect(document.body.textContent).toContain("w0");
    expect(document.body.textContent).toContain("w19");
    expect(document.querySelector(`nav`)?.textContent).not.toContain("w8");

    await screen.getByRole("button", { name: /more steps/ }).click();
    expect(document.querySelector(`nav`)?.textContent).toContain("w8");
    await expect.element(screen.getByRole("button", { name: /Show fewer/ })).toBeVisible();

    await screen.getByRole("button", { name: /Show fewer/ }).click();
    expect(document.querySelector(`nav`)?.textContent).not.toContain("w8");
  });

  it("closes with a question asked whose step has not reached the rows yet", async () => {
    await using screen = await render(
      diagram([step("triage", "agent", at(0), at(3), { threadId: "t1" })], {
        loose: [
          {
            runId: "r",
            name: "approve",
            request: { title: "Ship?" },
            askedAt: at(29),
            thread: null,
          },
        ],
      }),
    );
    const node = screen.getByRole("button", { name: /approve/ });
    await expect.element(node).toBeVisible();
    expect(document.querySelector("nav")?.textContent).toContain("needs you");
  });
});
