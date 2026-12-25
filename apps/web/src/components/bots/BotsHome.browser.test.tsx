import {
  BotId,
  BotSuggestionId,
  BotTaskId,
  EnvironmentId,
  ProjectId,
  type Bot,
  type BotSuggestion,
} from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { BotsHome } from "./BotsHome";

vi.mock("~/state/entities", () => ({
  useProjects: () => [],
  useQuietThreadShells: () => [],
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (_command: unknown, options?: { readonly label?: string }) => async () => ({
    _tag: "Success",
    value:
      options?.label === "bots home usage board"
        ? { timeZone: "UTC", days: [], bots: [] }
        : undefined,
  }),
}));
vi.mock("./BotHomeComposer", () => ({
  BotHomeComposer: ({ bot }: { readonly bot: Bot }) => (
    <div data-testid="composer-stub" className="h-28 bg-background">
      {bot.name}
    </div>
  ),
}));

const environmentId = EnvironmentId.make("env-test");

function makeBot(name: string): Bot {
  const id = BotId.make(`bot-${name.toLowerCase()}`);
  return {
    id,
    name,
    purpose: `${name} assistant`,
    avatarSeed: id,
    avatarHue: 210,
    projectId: ProjectId.make("project-test"),
    role: "teammate",
    modelSelection: null,
    planGate: false,
    reviewGate: false,
    runtimeMode: "full-access",
    lookAround: {
      enabled: false,
      every: "every-4h",
      weekdaysOnly: true,
      focus: "",
      lastRunAt: null,
      nextRunAt: null,
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    archivedAt: null,
  };
}

function makeSuggestion(
  name: string,
  createdAt: string,
  overrides: Partial<BotSuggestion>,
): BotSuggestion {
  return {
    id: BotSuggestionId.make(`suggestion-${createdAt}`),
    botId: BotId.make(`bot-${name.toLowerCase()}`),
    title: "Answers stay short",
    why: "It came up today.",
    ask: "Look into it.",
    link: null,
    status: "pending",
    createdAt,
    decidedAt: null,
    ...overrides,
  };
}

function renderHome(names: ReadonlyArray<string>, suggestions: ReadonlyArray<BotSuggestion> = []) {
  localStorage.clear();
  return render(
    <SidebarProvider>
      <div className="flex min-h-screen min-w-0 flex-1 flex-col">
        <BotsHome
          environmentId={environmentId}
          bots={names.map(makeBot)}
          tasks={[]}
          suggestions={suggestions}
        />
      </div>
    </SidebarProvider>,
    { router: "/bots" },
  );
}

function measureCssLength(length: string): number {
  const probe = document.createElement("div");
  probe.style.height = length;
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  document.body.append(probe);
  try {
    return probe.getBoundingClientRect().height;
  } finally {
    probe.remove();
  }
}

describe("BotsHome", () => {
  it("clears the phone's toolbar and stays inside a narrow screen", async () => {
    await page.viewport(320, 700);
    await using screen = await renderHome(["Alpha", "Beta", "Gamma", "Delta", "Epsilon", "Zeta"]);

    await expect
      .element(screen.getByRole("heading", { level: 1, name: "What should Alpha work on?" }))
      .toBeVisible();
    const scroller = screen.container.querySelector<HTMLElement>(
      "[data-bots-home] [data-slot=scroll-area-viewport]",
    );
    if (scroller === null) throw new Error("the home has no scroller");
    const toolbarHeight = measureCssLength("var(--workspace-topbar-height)");
    expect(toolbarHeight).toBeGreaterThan(0);
    // Only the sky runs up behind the toolbar's buttons.
    const team = screen.getByRole("group", { name: "Choose the bot to assign" });
    expect(team.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(toolbarHeight);
    expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth);
  });

  it("hands the work to the bot that was picked", async () => {
    await page.viewport(800, 700);
    await using screen = await renderHome(["Alpha", "Beta"]);

    await expect.element(screen.getByTestId("composer-stub")).toHaveTextContent("Alpha");
    await userEvent.click(screen.getByRole("button", { name: "Beta", exact: true }));
    await expect
      .element(screen.getByRole("heading", { level: 1, name: "What should Beta work on?" }))
      .toBeVisible();
    await expect.element(screen.getByTestId("composer-stub")).toHaveTextContent("Beta");
  });

  it("lists what a bot wants to keep below what blocks work, and not as a next step", async () => {
    await page.viewport(800, 700);
    const forTaskId = BotTaskId.make("task-test");
    await using screen = await renderHome(
      ["Alpha", "Beta"],
      [
        makeSuggestion("Alpha", "2026-01-01T09:00:00.000Z", {
          hire: {
            name: "Tester",
            purpose: "Tests the app",
            projectId: ProjectId.make("project-test"),
            modelSelection: null,
            forTaskId,
          },
        }),
        makeSuggestion("Beta", "2026-01-01T10:00:00.000Z", {
          learn: { file: "memory", before: null, after: "Answers stay short", forTaskId },
        }),
      ],
    );

    const rows = screen.getByRole("listitem");
    await expect.element(rows.nth(0)).toMatchTextContent("Wants to add Tester");
    await expect.element(rows.nth(1)).toMatchTextContent("Beta wants to remember this");
    expect(rows.elements()).toHaveLength(2);
  });
});
