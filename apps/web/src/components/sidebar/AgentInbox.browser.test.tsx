import "~/index.css";

import {
  BotId,
  BotTaskId,
  EnvironmentId,
  ProviderDriverKind,
  ThreadId,
} from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { SidebarProvider, useSidebar } from "../ui/sidebar";
import { AgentInboxButton, AgentInboxDecisionCue } from "./AgentInbox";
import type { AgentInboxEntry, AgentInboxGroups, AgentInboxRowState } from "./AgentInbox.logic";

const environmentId = EnvironmentId.make("env-one");
const captureReviewScreenshots = Boolean(import.meta.env.VITE_STEGO_INBOX_SCREENSHOTS);

async function captureScreenshot(name: string) {
  if (captureReviewScreenshots) await page.screenshot({ path: `__review__/${name}.png` });
}

type ThreadEntry = Extract<AgentInboxEntry, { readonly kind: "thread" }>;
type BotTaskEntry = Extract<AgentInboxEntry, { readonly kind: "bot-task" }>;

function threadEntry(
  id: string,
  title: string,
  state: AgentInboxRowState,
  group: AgentInboxEntry["group"],
): ThreadEntry {
  return {
    id: `test-thread-${id}`,
    kind: "thread",
    environmentId,
    threadId: ThreadId.make(id),
    provider: { driverKind: ProviderDriverKind.make("codex"), displayName: "Codex main" },
    projectCwd: null,
    title,
    context: "Main project",
    providerName: "Codex main",
    environmentLabel: null,
    group,
    state,
    activityAt: "2026-01-01T10:00:00.000Z",
  };
}

function botTaskEntry(
  id: string,
  title: string,
  state: AgentInboxRowState,
  group: AgentInboxEntry["group"],
): BotTaskEntry {
  return {
    id: `test-bot-task-${id}`,
    kind: "bot-task",
    environmentId,
    botId: BotId.make("bot-nine"),
    taskId: BotTaskId.make(id),
    avatarHue: 210,
    ask: null,
    title,
    context: "Build bot",
    providerName: "Codex main",
    environmentLabel: null,
    group,
    state,
    activityAt: "2026-01-01T10:00:00.000Z",
  };
}

function groups(
  needsYou: ReadonlyArray<AgentInboxEntry>,
  active: ReadonlyArray<AgentInboxEntry>,
): AgentInboxGroups {
  return {
    needsYou,
    active,
    attentionCount: needsYou.length,
    totalCount: needsYou.length + active.length,
    team: [],
  };
}

async function renderInbox(input: AgentInboxGroups) {
  return await render(
    <SidebarProvider>
      <AgentInboxButton groups={input} />
    </SidebarProvider>,
  );
}

function MobileSheetHarness({ input }: { readonly input: AgentInboxGroups }) {
  const { isMobile, openMobile, setOpenMobile } = useSidebar();
  return (
    <>
      <button onClick={() => setOpenMobile(true)} type="button">
        Open mobile sheet
      </button>
      <span>{isMobile ? "Mobile mode on" : "Mobile mode off"}</span>
      <span>{openMobile ? "Mobile sheet open" : "Mobile sheet closed"}</span>
      <AgentInboxButton groups={input} />
    </>
  );
}

describe("AgentInboxButton", () => {
  it("prioritizes decision rows and keeps active work behind an explicit toggle", async () => {
    await using screen = await renderInbox(
      groups(
        [
          threadEntry("thread-approval", "Approve deploy", "approval", "needsYou"),
          botTaskEntry("task-question", "Answer rollout question", "answer", "needsYou"),
        ],
        [
          threadEntry("thread-active", "Build feature", "working", "active"),
          botTaskEntry("task-queued", "Queued cleanup", "queued", "active"),
        ],
      ),
    );

    const trigger = screen.getByRole("button", {
      name: "Agent inbox, 2 items need attention",
    });
    await expect.element(trigger).toBeVisible();
    // Messages keep landing in the tray only while an agent is at work.
    expect(trigger.element().querySelector('[data-rail-icon="inbox"][data-live]')).not.toBeNull();
    expect(trigger.element().textContent).toContain("2");

    await userEvent.hover(trigger);
    await expect.element(page.getByText("Agent inbox", { exact: true })).toBeVisible();
    await userEvent.click(trigger);

    await expect.element(page.getByText("Agent inbox", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Needs you", { exact: true })).toBeVisible();
    const activeToggle = page.getByRole("button", { name: /Active and queued/ });
    await expect.element(activeToggle).toBeVisible();
    expect(activeToggle.element().getAttribute("aria-expanded")).toBe("false");
    const approvalRow = page.getByRole("button", { name: /Approve deploy/ });
    await expect.element(approvalRow).toBeVisible();
    await expect.element(approvalRow.getByText("Needs approval", { exact: true })).toBeVisible();
    await expect
      .element(approvalRow.getByText("Main project · Codex main", { exact: true }))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: /Build feature/ }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: /Queued cleanup/ }))
      .not.toBeInTheDocument();
    await captureScreenshot("agent-inbox-populated");

    await userEvent.click(activeToggle);
    await expect.element(activeToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(page.getByRole("button", { name: /Build feature/ })).toBeVisible();
    await expect.element(page.getByRole("button", { name: /Queued cleanup/ })).toBeVisible();
  });

  it("keeps active rows visible without a disclosure when no decisions are pending", async () => {
    await using screen = await renderInbox(
      groups([], [threadEntry("thread-active", "Build feature", "working", "active")]),
    );

    await userEvent.click(screen.getByRole("button", { name: "Agent inbox", exact: true }));

    await expect.element(page.getByText("Active and queued", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: /Build feature/ })).toBeVisible();
    expect(document.querySelector("[data-agent-inbox-active-toggle]")).toBeNull();
  });

  it("opens a code thread in its own environment and closes the popover", async () => {
    await using screen = await renderInbox(
      groups([threadEntry("thread-one", "Review migrations", "approval", "needsYou")], []),
    );

    await userEvent.click(screen.getByRole("button", { name: /Agent inbox/ }));
    await userEvent.click(page.getByRole("button", { name: /Review migrations/ }));

    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe("/env-one/thread-one"),
    );
    await expect
      .element(page.getByRole("button", { name: /Review migrations/ }))
      .not.toBeInTheDocument();
  });

  it("opens a bot task through the existing bots destination without changing its environment", async () => {
    await using screen = await renderInbox(
      groups([botTaskEntry("task-seven", "Approve release plan", "approval", "needsYou")], []),
    );

    await userEvent.click(screen.getByRole("button", { name: /Agent inbox/ }));
    await userEvent.click(page.getByRole("button", { name: /Approve release plan/ }));

    await vi.waitFor(() => {
      expect(screen.router?.state.location.pathname).toBe("/bots");
      expect(screen.router?.state.location.search).toEqual({
        environment: "env-one",
        bot: "bot-nine",
        task: "task-seven",
      });
    });
  });

  it("closes the mobile sheet when a row opens its destination", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 700);
    try {
      await using screen = await render(
        <SidebarProvider>
          <MobileSheetHarness
            input={groups([threadEntry("thread-mobile", "Mobile row", "approval", "needsYou")], [])}
          />
        </SidebarProvider>,
      );

      await expect.element(screen.getByText("Mobile mode on", { exact: true })).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: "Open mobile sheet" }));
      await expect.element(screen.getByText("Mobile sheet open", { exact: true })).toBeVisible();
      await userEvent.click(screen.getByRole("button", { name: /Agent inbox/ }));
      await userEvent.click(page.getByRole("button", { name: /Mobile row/ }));

      await expect.element(screen.getByText("Mobile sheet closed", { exact: true })).toBeVisible();
      await vi.waitFor(() =>
        expect(screen.router?.state.location.pathname).toBe("/env-one/thread-mobile"),
      );
    } finally {
      await page.viewport(viewport.width, viewport.height);
    }
  });

  it("moves across rows with arrow, Home, and End keys", async () => {
    await using screen = await renderInbox(
      groups(
        [threadEntry("thread-one", "First row", "approval", "needsYou")],
        [
          threadEntry("thread-two", "Second row", "working", "active"),
          threadEntry("thread-three", "Third row", "queued", "active"),
        ],
      ),
    );

    const trigger = screen.getByRole("button", { name: /Agent inbox/ });
    await act(() => (trigger.element() as HTMLElement).focus());
    await userEvent.keyboard("{Enter}");
    const first = page.getByRole("button", { name: /First row/ });
    await expect.element(first).toBeVisible();
    await expect.element(first).toHaveFocus();
    await userEvent.click(page.getByRole("button", { name: /Active and queued/ }));
    const second = page.getByRole("button", { name: /Second row/ });
    const third = page.getByRole("button", { name: /Third row/ });
    await expect.element(second).toBeVisible();
    await act(() => (first.element() as HTMLElement).focus());

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(second).toHaveFocus();
    await userEvent.keyboard("{End}");
    await expect.element(third).toHaveFocus();
    await userEvent.keyboard("{Home}");
    await expect.element(first).toHaveFocus();
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(third).toHaveFocus();
  });

  it("opens from the keyboard with no bots or work and explains the empty state", async () => {
    await using screen = await renderInbox(groups([], []));
    const trigger = screen.getByRole("button", { name: "Agent inbox", exact: true });

    await act(() => (trigger.element() as HTMLElement).focus());
    await userEvent.keyboard("{Enter}");

    await expect
      .element(page.getByText("Nothing needs you right now.", { exact: true }))
      .toBeVisible();
    await expect
      .element(
        page.getByText("Approvals, questions, and active agent work will appear here.", {
          exact: true,
        }),
      )
      .toBeVisible();
    await captureScreenshot("agent-inbox-empty");

    await userEvent.keyboard("{Escape}");
    await expect
      .element(page.getByText("Nothing needs you right now.", { exact: true }))
      .not.toBeInTheDocument();
  });
});

describe("AgentInboxDecisionCue", () => {
  it("summarizes the next decision without taking focus and opens it in its environment", async () => {
    await using screen = await render(
      <AgentInboxDecisionCue
        groups={groups(
          [
            threadEntry("thread-approval", "Approve deploy", "approval", "needsYou"),
            botTaskEntry("task-question", "Answer rollout question", "answer", "needsYou"),
          ],
          [threadEntry("thread-active", "Build feature", "working", "active")],
        )}
      />,
    );

    const cue = screen.getByRole("button", { name: /Open next decision: Needs approval/ });
    await expect.element(cue).toBeVisible();
    expect(document.activeElement).not.toBe(cue.element());
    await expect.element(cue.getByText("and 1 more", { exact: true })).toBeVisible();
    await expect.element(cue.getByText("Needs approval", { exact: true })).toBeVisible();
    await expect
      .element(cue.getByText("Approve deploy · Main project", { exact: true }))
      .toBeVisible();
    await captureScreenshot("agent-inbox-decision-cue-populated");

    await userEvent.click(cue);
    await vi.waitFor(() =>
      expect(screen.router?.state.location.pathname).toBe("/env-one/thread-approval"),
    );
  });

  it("renders nothing when only active work or no work is present", async () => {
    await using screen = await render(
      <div>
        <span>Home content</span>
        <AgentInboxDecisionCue
          groups={groups([], [threadEntry("thread-active", "Build feature", "working", "active")])}
        />
        <span>Composer</span>
      </div>,
    );

    expect(screen.container.querySelector("[data-agent-inbox-decision-cue]")).toBeNull();
    await expect.element(screen.getByText("Home content", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Composer", { exact: true })).toBeVisible();
  });

  it("stays inside a 390px viewport and hides on a short viewport", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 700);
    try {
      await using screen = await render(
        <div className="mx-auto w-full max-w-md px-4">
          <AgentInboxDecisionCue
            groups={groups(
              [threadEntry("thread-approval", "Approve deploy", "approval", "needsYou")],
              [],
            )}
          />
        </div>,
      );

      const cue = screen.getByRole("button", { name: /Open next decision/ });
      await expect.element(cue).toBeVisible();
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);

      await page.viewport(390, 420);
      await expect.element(cue).not.toBeInTheDocument();
    } finally {
      await page.viewport(viewport.width, viewport.height);
    }
  });
});
