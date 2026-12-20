import "~/index.css";

import { EnvironmentId, ThreadId } from "@stego-dev/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../test/render";
import { NoProjectsHero } from "./NoProjectsHero";
import type { AgentInboxGroups } from "./sidebar/AgentInbox.logic";

const environmentId = EnvironmentId.make("env-one");

const mocks = vi.hoisted(() => ({
  groups: null as AgentInboxGroups | null,
}));

vi.mock("./sidebar/AgentInboxData", () => ({
  useAgentInboxGroups: () => mocks.groups,
}));

vi.mock("../hooks/useScratchProject", () => ({
  useScratchProject: () => ({
    scratchEnvironmentId: () => null,
    startScratchThread: vi.fn(),
  }),
}));

vi.mock("../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../state/environments")>()),
  usePrimaryEnvironmentId: () => null,
}));

function groups(
  needsYou: AgentInboxGroups["needsYou"],
  active: AgentInboxGroups["active"] = [],
): AgentInboxGroups {
  return {
    needsYou,
    active,
    attentionCount: needsYou.length,
    totalCount: needsYou.length + active.length,
  };
}

function approvalEntry(): AgentInboxGroups["needsYou"][number] {
  return {
    id: "test-thread-approval",
    kind: "thread",
    environmentId,
    threadId: ThreadId.make("thread-approval"),
    title: "Approve deploy",
    context: "Main project",
    providerName: "Codex main",
    environmentLabel: null,
    group: "needsYou",
    state: "approval",
    activityAt: "2026-01-01T10:00:00.000Z",
  };
}

it("shows the compact decision cue on the no-project home and opens its thread", async () => {
  mocks.groups = groups([approvalEntry()]);
  await using screen = await render(<NoProjectsHero />);

  const cue = screen.getByRole("button", { name: /Open next decision: Needs approval/ });
  await expect.element(cue).toBeVisible();
  expect(document.activeElement).not.toBe(cue.element());
  await expect.element(cue.getByText("1 decision", { exact: true })).toBeVisible();
  await expect.element(cue.getByText("Needs approval", { exact: true })).toBeVisible();
  await expect
    .element(cue.getByText("Approve deploy · Main project", { exact: true }))
    .toBeVisible();

  await userEvent.click(cue);
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/env-one/thread-approval"),
  );
});

it("leaves the no-project home unchanged when no decision is pending", async () => {
  mocks.groups = groups([]);
  await using screen = await render(<NoProjectsHero />);

  expect(screen.container.querySelector("[data-agent-inbox-decision-cue]")).toBeNull();
  await expect.element(screen.getByText("What should we work on?", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Add a project to start your first thread.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Add project" })).toBeVisible();
});
