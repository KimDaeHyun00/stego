import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import * as Cause from "effect/Cause";
import {
  BotId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  type Bot,
  type BotSkill,
  type BotSwarmRoute,
  type ServerProvider,
  type ServerSettings,
} from "@stego-dev/contracts";
import type { ReactNode } from "react";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render, type Screen } from "../../../test/render";
import { BotSettingsSheet } from "./BotSettingsSheet";

const environmentId = EnvironmentId.make("env-test");
const botId = BotId.make("bot-master");
const projectId = ProjectId.make("project-test");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const codexDriver = ProviderDriverKind.make("codex");
const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
const codexInstanceId = ProviderInstanceId.make("codex");
const kiroInstanceId = ProviderInstanceId.make("kiro");
const claudePoolId = ProviderPoolId.make("claude-opus-pool");
const codexPoolId = ProviderPoolId.make("codex-pool");

const providersFixture: ReadonlyArray<ServerProvider> = [
  {
    instanceId: claudeInstanceId,
    driver: claudeDriver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      {
        slug: "claude-opus-4-6",
        name: "Claude Opus 4.6",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: codexInstanceId,
    driver: codexDriver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      {
        slug: "gpt-5.4",
        name: "GPT-5.4",
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: kiroInstanceId,
    driver: ProviderDriverKind.make("kiro"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [{ slug: "auto", name: "Auto", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
    supportedRuntimeModes: ["approval-required", "full-access"],
  },
];

const settingsFixture: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  providerPools: {
    [claudePoolId]: {
      driver: claudeDriver,
      displayName: "Claude Opus Pool",
      memberInstanceIds: [claudeInstanceId],
      strategy: "leastUsed",
      autoFailover: true,
      stickyThread: true,
      enabled: true,
    },
    [codexPoolId]: {
      driver: codexDriver,
      displayName: "Team Codex Pool",
      memberInstanceIds: [codexInstanceId],
      strategy: "leastUsed",
      autoFailover: true,
      stickyThread: true,
      enabled: true,
    },
  } as ServerSettings["providerPools"],
};

const skillText = "---\nname: weekly-report\ndescription: The week on a page\n---\n\nRead the log.";

const state = vi.hoisted(() => ({
  learning: false,
  skills: [] as ReadonlyArray<BotSkill>,
  writeCalls: [] as Array<unknown>,
  updateCalls: [] as Array<unknown>,
  updateFail: null as string | null,
  canUpdate: true,
  canWriteFiles: true,
  botPlaces: false,
  projects: [] as ReadonlyArray<unknown>,
  roster: [] as ReadonlyArray<Bot>,
}));

const updatePermissionAtom = Atom.readable(() => state.canUpdate);
const writeFilesPermissionAtom = Atom.readable(() => state.canWriteFiles);
const settingsAtom = Atom.make<ServerSettings | null>(settingsFixture);
const providersAtom = Atom.make<ReadonlyArray<ServerProvider> | null>(providersFixture);
const configAtom = Atom.readable(() => ({
  environment: { capabilities: { botPlaces: state.botPlaces, botLearning: state.learning } },
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      readBotFile: { ...actual.serverEnvironment.readBotFile, __mockKind: "readBotFile" } as never,
      writeBotFile: {
        ...actual.serverEnvironment.writeBotFile,
        __mockKind: "writeBotFile",
        permissionAtom: () => writeFilesPermissionAtom,
      } as never,
      updateBot: {
        ...actual.serverEnvironment.updateBot,
        __mockKind: "updateBot",
        permissionAtom: () => updatePermissionAtom,
      } as never,
      botUsage: { ...actual.serverEnvironment.botUsage, __mockKind: "botUsage" } as never,
      refreshProviders: {
        ...actual.serverEnvironment.refreshProviders,
        __mockKind: "refreshProviders",
      } as never,
      botsLive: (() => Atom.make(AsyncResult.success({ bots: state.roster, tasks: [] }))) as never,
      settingsValueAtom: (() => settingsAtom) as never,
      providersValueAtom: (() => providersAtom) as never,
      configValueAtom: (() => configAtom) as never,
    },
  };
});

vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: { bots: state.roster, tasks: [], routines: [], suggestions: [], skills: state.skills },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));

vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => state.projects) as never,
}));

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: { readonly __mockKind?: string }) =>
    (arg: { readonly input: unknown }) => {
      const kind = command.__mockKind;
      if (kind === "readBotFile") {
        const { file } = arg.input as { readonly file: string };
        return Promise.resolve(AsyncResult.success({ content: file === "skill" ? skillText : "" }));
      }
      if (kind === "writeBotFile") {
        state.writeCalls.push(arg.input);
        return Promise.resolve(AsyncResult.success({ conflict: false }));
      }
      if (kind === "botUsage") {
        const zero = {
          inputTokens: 0,
          cachedInputTokens: 0,
          outputTokens: 0,
          reasoningTokens: 0,
          turnCount: 0,
          unreportedTurnCount: 0,
        };
        return Promise.resolve(
          AsyncResult.success({
            usage: { botId, timeZone: "UTC", today: zero, last7Days: zero, allTime: zero },
            tasks: [],
          }),
        );
      }
      if (kind === "updateBot") {
        state.updateCalls.push(arg.input);
        if (state.updateFail !== null) {
          return Promise.resolve(AsyncResult.failure(Cause.fail(new Error(state.updateFail))));
        }
        return Promise.resolve(AsyncResult.success({ bot: makeBot(arg.input as Partial<Bot>) }));
      }
      return Promise.resolve(AsyncResult.success(undefined));
    }) as never,
}));

vi.mock("../RightPanelSheet", () => ({
  RightPanelSheet: ({
    open,
    children,
  }: {
    readonly open: boolean;
    readonly children?: ReactNode;
  }) =>
    open ? (
      <div data-testid="settings-sheet" className="h-[720px] w-[384px]">
        {children}
      </div>
    ) : null,
}));

vi.mock(import("../../confirmDialog"), async (original) => ({
  ...(await original()),
  requestConfirmDialog: () => Promise.resolve(true),
}));

vi.mock("../ChatMarkdown", () => ({
  default: ({ text }: { readonly text: string }) => <div>{text}</div>,
}));

function makeBot(overrides: Partial<Bot> = {}): Bot {
  return {
    id: botId,
    name: "마스터",
    purpose: "팀을 이끄는 총괄 봇",
    avatarSeed: botId,
    avatarHue: 210,
    projectId,
    role: "master",
    modelSelection: { instanceId: codexInstanceId, model: "gpt-5.4", poolId: codexPoolId },
    reviewModelSelection: null,
    swarmRoutes: [],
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
    ...overrides,
  };
}

function reset() {
  state.learning = false;
  state.skills = [];
  state.writeCalls = [];
  state.updateCalls = [];
  state.updateFail = null;
  state.canUpdate = true;
  state.canWriteFiles = true;
  state.botPlaces = false;
  state.projects = [];
  state.roster = [];
}

async function mountSheet(
  bot: Bot,
  props: { readonly startsOnName?: boolean } = {},
): Promise<Screen> {
  await page.viewport(500, 900);
  const registry = AtomRegistry.make();
  const screen = await render(
    <RegistryContext.Provider value={registry}>
      <BotSettingsSheet
        environmentId={environmentId}
        bot={bot}
        {...props}
        open
        onClose={vi.fn()}
        animationDurationMs={0}
      />
    </RegistryContext.Provider>,
  );
  const disposeScreen = screen[Symbol.asyncDispose].bind(screen);
  return Object.assign(screen, {
    async [Symbol.asyncDispose]() {
      try {
        await disposeScreen();
      } finally {
        registry.dispose();
      }
    },
  }) as Screen;
}

/** Worker routing is a page of its own, one step into the settings. */
async function mountRoutes(bot: Bot): Promise<Screen> {
  const screen = await mountSheet(bot);
  await userEvent.click(screen.getByRole("button", { name: /^Worker routing/ }));
  return screen;
}

/** The picker stays open for the effort levels; Escape closes it and leaves the form alone. */
async function closePicker() {
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("option").first()).not.toBeInTheDocument();
}

const project = (id: string, title: string) => ({
  environmentId,
  id: ProjectId.make(id),
  title,
  archivedAt: null,
});

describe("BotSettingsSheet project", () => {
  it("lists the other projects with what the bot becomes there and moves it to one", async () => {
    reset();
    state.botPlaces = true;
    const bot = makeBot();
    state.projects = [
      project(projectId, "Stego"),
      project("shop", "Shop"),
      project("blog", "Blog"),
    ];
    state.roster = [
      bot,
      makeBot({ id: BotId.make("bot-nova"), name: "Nova", projectId: ProjectId.make("shop") }),
      makeBot({
        id: BotId.make("bot-gone"),
        name: "Gone",
        projectId: ProjectId.make("blog"),
        archivedAt: "2026-01-01T00:00:00.000Z",
      }),
    ];
    await using screen = await mountSheet(bot);

    await userEvent.click(screen.getByRole("button", { name: "Project: Stego" }));
    const places = page.getByRole("menuitemradio");
    await expect.element(places.first()).toHaveAttribute("aria-checked", "true");
    expect(places.elements().map((place) => place.textContent)).toEqual([
      "Stego",
      "Blogas captain",
      "Shopunder Nova",
    ]);

    await userEvent.click(places.nth(2));
    expect(state.updateCalls).toEqual([
      { id: botId, role: "teammate", projectId: ProjectId.make("shop") },
    ]);
  });

  it.each<[string, Partial<Bot>, { readonly botPlaces: boolean; readonly projects: number }]>([
    [
      "an archived bot",
      { archivedAt: "2026-01-01T00:00:00.000Z" },
      { botPlaces: true, projects: 2 },
    ],
    ["a server that cannot move bots", {}, { botPlaces: false, projects: 2 }],
    ["the only project", {}, { botPlaces: true, projects: 1 }],
  ])("names the project without a choice for %s", async (_case, overrides, server) => {
    reset();
    state.botPlaces = server.botPlaces;
    state.projects = [project(projectId, "Stego"), project("shop", "Shop")].slice(
      0,
      server.projects,
    );
    await using screen = await mountSheet(makeBot(overrides));
    await expect.element(screen.getByRole("button", { name: "Project: Stego" })).toBeDisabled();
    expect(screen.getByText("Add another project to move it").query() !== null).toBe(
      server.projects === 1,
    );
  });

  it("has no single project for the master", async () => {
    reset();
    state.botPlaces = true;
    state.projects = [project(projectId, "Stego"), project("shop", "Shop")];
    await using screen = await mountSheet(makeBot({ role: "chief" }));
    await expect.element(screen.getByText("All projects")).toBeVisible();
    expect(screen.getByRole("button", { name: /^Project/ }).query()).toBeNull();
  });
});

describe("BotSettingsSheet name", () => {
  it("opens on the name, takes a half-typed one back on Escape and saves it on Enter", async () => {
    reset();
    await using screen = await mountSheet(makeBot(), { startsOnName: true });
    const name = screen.getByRole("textbox", { name: "Name", exact: true });
    await expect.element(name).toHaveFocus();
    // The panel closes, and saves, on an Escape that gets this far.
    const closes = vi.fn();
    document.addEventListener("keydown", closes);
    onTestFinished(() => document.removeEventListener("keydown", closes));
    await userEvent.keyboard("새");
    await expect.element(name).toHaveValue("새");
    closes.mockClear();
    await userEvent.keyboard("{Escape}");
    await expect.element(name).toHaveValue("마스터");
    expect(closes).not.toHaveBeenCalled();
    expect(state.updateCalls).toEqual([]);

    await userEvent.fill(name, "새 이름");
    await userEvent.keyboard("{Enter}");
    await expect.element(name).not.toHaveFocus();
    expect(state.updateCalls).toEqual([{ id: botId, name: "새 이름" }]);
  });
});

describe("BotSettingsSheet knowledge", () => {
  it("writes a changed skill under its name and deletes one only by its button", async () => {
    reset();
    state.learning = true;
    state.skills = [
      {
        botId,
        name: "weekly-report",
        description: "The week on a page",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    await using screen = await mountSheet(makeBot());
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: /^Skills/ }));
    await user.click(screen.getByRole("button", { name: /^weekly-report/ }));
    await expect.element(screen.getByText("Read the log.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole("textbox", { name: "Edit weekly-report" });
    await user.clear(editor);
    await user.click(screen.getByRole("button", { name: "Read" }));
    expect(state.writeCalls).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.fill(editor, `${skillText} Write.`);
    await user.click(screen.getByRole("button", { name: "Back to skills" }));
    await user.click(screen.getByRole("button", { name: "Delete the skill weekly-report" }));

    await expect
      .poll(() => state.writeCalls)
      .toEqual([
        {
          id: botId,
          file: "skill",
          skill: "weekly-report",
          content: `${skillText} Write.`,
          baseContent: skillText,
        },
        { id: botId, file: "skill", skill: "weekly-report", content: "" },
      ]);
  });

  it("offers no skills on a server that keeps none", async () => {
    reset();
    await using screen = await mountSheet(makeBot());

    await expect.element(screen.getByRole("button", { name: /^Memory/ })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Skills/ }).query()).toBeNull();
    expect(screen.getByRole("button", { name: /^What it learned/ }).query()).toBeNull();
  });
});

describe("BotSettingsSheet worker routing", () => {
  it("adds a worker route with a pool selection and sends swarmRoutes to updateBot", async () => {
    reset();
    await using screen = await mountRoutes(makeBot());
    const user = userEvent.setup();

    await expect.element(screen.getByRole("heading", { name: "Worker routing" })).toBeVisible();
    expect(screen.container.textContent).toContain(
      "Active teammate bots in the same project with a model selection are also included automatically.",
    );

    await user.click(screen.getByRole("button", { name: "Add route" }));
    const form = screen.getByRole("form", { name: "Add worker route" });
    await expect.element(form).toBeVisible();

    // Missing fields block save and surface guidance.
    await user.click(screen.getByRole("button", { name: "Save route" }));
    await expect.element(screen.getByText("Enter a route name.")).toBeVisible();
    await expect
      .element(screen.getByText("Choose a model, account pool, or fallback chain for this route."))
      .toBeVisible();
    expect(state.updateCalls).toHaveLength(0);

    await user.type(screen.getByLabelText("Route name"), "Deep architecture");
    // Route ID stays tucked inside Advanced settings until expanded.
    expect(screen.getByLabelText("Route ID").query()).toBeNull();
    await user.type(
      screen.getByLabelText("Description (optional)"),
      "Complex refactoring and design",
    );

    // Pick Claude Opus Pool + Claude Opus 4.6 through the reused BotModelPicker inside the form.
    const pickerTrigger = form
      .element()
      .querySelector<HTMLButtonElement>("[data-chat-provider-model-picker='true']");
    if (pickerTrigger === null) throw new Error("route model picker trigger is missing");
    await user.click(pickerTrigger);

    const poolTab = page.getByRole("button", { name: "Claude Opus Pool" });
    await expect.element(poolTab).toBeVisible();
    await user.click(poolTab);

    const modelOption = page.getByRole("option", { name: /Claude Opus 4\.6/ });
    await expect.element(modelOption).toBeVisible();
    await user.click(modelOption);
    await closePicker();

    await user.click(screen.getByRole("button", { name: "Save route" }));

    await expect.poll(() => state.updateCalls.length, { timeout: 3000 }).toBe(1);
    expect(state.updateCalls[0]).toEqual({
      id: botId,
      swarmRoutes: [
        {
          id: "deep-architecture",
          label: "Deep architecture",
          description: "Complex refactoring and design",
          modelSelection: {
            instanceId: claudeInstanceId,
            model: "claude-opus-4-6",
            poolId: claudePoolId,
          },
        },
      ],
    });
  });

  it("auto-generates a valid route ID for non-Latin names without opening Advanced settings", async () => {
    reset();
    await using screen = await mountRoutes(makeBot());
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Add route" }));
    const form = screen.getByRole("form", { name: "Add worker route" });
    await user.type(screen.getByLabelText("Route name"), "화면 디자인");
    expect(screen.getByLabelText("Route ID").query()).toBeNull();

    const pickerTrigger = form
      .element()
      .querySelector<HTMLButtonElement>("[data-chat-provider-model-picker='true']");
    if (pickerTrigger === null) throw new Error("route model picker trigger is missing");
    await user.click(pickerTrigger);
    await user.click(page.getByRole("button", { name: "Claude Opus Pool" }));
    await user.click(page.getByRole("option", { name: /Claude Opus 4\.6/ }));
    await closePicker();

    await user.click(screen.getByRole("button", { name: "Save route" }));

    await expect.poll(() => state.updateCalls.length, { timeout: 3000 }).toBe(1);
    expect(state.updateCalls[0]).toEqual({
      id: botId,
      swarmRoutes: [
        {
          id: "route-1",
          label: "화면 디자인",
          modelSelection: {
            instanceId: claudeInstanceId,
            model: "claude-opus-4-6",
            poolId: claudePoolId,
          },
        },
      ],
    });
  });

  it("rejects duplicate route IDs with an error and does not call updateBot", async () => {
    reset();
    const existing: BotSwarmRoute = {
      id: "deep-arch",
      label: "Deep architecture",
      modelSelection: {
        instanceId: claudeInstanceId,
        model: "claude-opus-4-6",
        poolId: claudePoolId,
      },
    };
    await using screen = await mountRoutes(makeBot({ swarmRoutes: [existing] }));
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Add route" }));
    await user.type(screen.getByLabelText("Route name"), "Another architect");
    await user.click(screen.getByRole("button", { name: "Advanced settings" }));
    const routeIdInput = screen.getByLabelText("Route ID");
    await user.clear(routeIdInput);
    await user.type(routeIdInput, "deep-arch");

    await expect
      .element(screen.getByText('A route with ID "deep-arch" already exists.'))
      .toBeVisible();

    const form = screen.getByRole("form", { name: "Add worker route" });
    const pickerTrigger = form
      .element()
      .querySelector<HTMLButtonElement>("[data-chat-provider-model-picker='true']");
    if (pickerTrigger === null) throw new Error("route model picker trigger is missing");
    await user.click(pickerTrigger);
    await user.click(page.getByRole("button", { name: "Codex" }));
    await user.click(page.getByRole("button", { name: "Team Codex Pool" }));
    await user.click(page.getByRole("option", { name: /GPT-5\.4/ }));
    await closePicker();

    await user.click(screen.getByRole("button", { name: "Save route" }));
    expect(state.updateCalls).toHaveLength(0);
  });

  it("removes a route and sends the remaining routes to updateBot", async () => {
    reset();
    const routes: ReadonlyArray<BotSwarmRoute> = [
      {
        id: "deep-arch",
        label: "Deep architecture",
        description: "Complex refactoring and design",
        modelSelection: {
          instanceId: claudeInstanceId,
          model: "claude-opus-4-6",
          poolId: claudePoolId,
        },
      },
      {
        id: "backend",
        label: "Backend coding",
        modelSelection: {
          instanceId: codexInstanceId,
          model: "gpt-5.4",
          poolId: codexPoolId,
        },
      },
    ];
    await using screen = await mountRoutes(makeBot({ swarmRoutes: [...routes] }));
    const user = userEvent.setup();

    await expect.element(screen.getByText("Deep architecture")).toBeVisible();
    await expect.element(screen.getByText("deep-arch")).toBeVisible();
    await expect.element(screen.getByText("Complex refactoring and design")).toBeVisible();

    await user.click(screen.getByRole("button", { name: "Remove route Deep architecture" }));

    await expect.poll(() => state.updateCalls.length, { timeout: 3000 }).toBe(1);
    expect(state.updateCalls[0]).toEqual({
      id: botId,
      swarmRoutes: [routes[1]!],
    });
  });

  it("disables route controls when the bot is not editable", async () => {
    reset();
    const existing: BotSwarmRoute = {
      id: "backend",
      label: "Backend coding",
      modelSelection: {
        instanceId: codexInstanceId,
        model: "gpt-5.4",
        poolId: codexPoolId,
      },
    };
    await using screen = await mountRoutes(
      makeBot({ swarmRoutes: [existing], archivedAt: "2026-02-01T00:00:00.000Z" }),
    );

    expect(screen.getByRole("button", { name: "Add route" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Remove route Backend coding" })).toBeDisabled();
    const routeRow = screen.container.querySelector("[data-swarm-route-id='backend']");
    const routePicker = routeRow?.querySelector<HTMLButtonElement>(
      "[data-chat-provider-model-picker='true']",
    );
    expect(routePicker).not.toBeNull();
    expect(routePicker?.disabled).toBe(true);
  });

  it("does not offer worker routing to teammate bots", async () => {
    reset();
    await using screen = await mountSheet(makeBot({ role: "teammate" }));

    await expect.element(screen.getByRole("heading", { name: "Brain" })).toBeVisible();
    expect(screen.getByRole("button", { name: /^Worker routing/ }).query()).toBeNull();
  });
});

describe("BotSettingsSheet permission mode", () => {
  it("shows the mode the bot runs in on its provider, and only the modes that provider has", async () => {
    reset();
    await using screen = await mountSheet(
      makeBot({
        runtimeMode: "auto",
        modelSelection: { instanceId: kiroInstanceId, model: "auto" },
      }),
    );

    await userEvent.click(screen.getByRole("button", { name: "Permission mode: Supervised" }));
    await expect.element(page.getByRole("menuitemradio", { name: /^Supervised/ })).toBeChecked();
    await userEvent.click(page.getByRole("menuitemradio", { name: /^Full access/ }));
    expect(state.updateCalls).toEqual([{ id: botId, runtimeMode: "full-access" }]);

    await userEvent.click(screen.getByRole("button", { name: "Permission mode: Supervised" }));
    await expect.element(page.getByRole("menuitemradio").first()).toBeVisible();
    expect(page.getByRole("menuitemradio").elements()).toHaveLength(2);
  });
});
