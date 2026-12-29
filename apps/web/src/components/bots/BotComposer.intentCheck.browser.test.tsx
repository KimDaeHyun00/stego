import { RegistryContext } from "@effect/atom-react";
import {
  BotId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type Bot,
  type ServerProvider,
} from "@stego-dev/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { BotComposer } from "./BotComposer";

const environmentId = EnvironmentId.make("env-test");

const codex: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex"),
  driver: ProviderDriverKind.make("codex"),
  displayName: "Codex",
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: (() => Atom.make(DEFAULT_SERVER_SETTINGS)) as never,
      providersValueAtom: (() => Atom.make([codex])) as never,
      configValueAtom: (() =>
        Atom.make({
          settings: DEFAULT_SERVER_SETTINGS,
          keybindings: [],
          providers: [codex],
          issues: [],
          availableEditors: [],
          environment: { capabilities: { workRecord: true } },
        })) as never,
    },
  };
});

vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  usePrimaryEnvironmentId: () => null,
  useEnvironment: () => null,
}));

const bot: Bot = {
  id: BotId.make("bot-captain"),
  name: "Ada",
  purpose: "",
  avatarSeed: "seed",
  avatarHue: 210,
  projectId: ProjectId.make("project-test"),
  role: "master",
  modelSelection: null,
  planGate: true,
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

async function openComposer(props: { readonly opensWork?: boolean } = {}) {
  // What a test picked for its conversation is kept on the device.
  localStorage.clear();
  const onSend = vi.fn();
  const screen = await render(
    <RegistryContext.Provider value={AtomRegistry.make()}>
      <BotComposer
        bot={bot}
        defaultKind="task"
        environmentId={environmentId}
        cwd={null}
        disabled={false}
        canSetModel
        onSetModel={() => Promise.resolve()}
        onSend={onSend}
        onStartSwarm={() => Promise.resolve(true)}
        runningTask={null}
        onStop={() => {}}
        editorRef={createRef<ComposerPromptEditorHandle>()}
        {...props}
      />
    </RegistryContext.Provider>,
  );
  return { onSend, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
}

async function sendMessage(text: string) {
  await userEvent.click(page.getByRole("textbox"));
  await userEvent.keyboard(`${text}{Enter}`);
}

it("holds a new task that leaves a deletion open, and sends it with the answer", async () => {
  await using composer = await openComposer();
  await sendMessage("Delete all the old branches");
  await expect
    .element(page.getByRole("group", { name: "What exactly should go away?" }))
    .toHaveFocus();
  expect(composer.onSend).not.toHaveBeenCalled();

  await userEvent.keyboard("2");
  await vi.waitFor(() =>
    expect(composer.onSend.mock.calls).toEqual([
      [
        expect.objectContaining({
          kind: "task",
          text: "Delete all the old branches\n\nOnly what nothing uses. Leave out anything another part refers to.",
          intentCheck: { mode: "smart", settled: true },
        }),
      ],
    ]),
  );
});

it("sends the same words at once where the conversation may already say what they mean", async () => {
  await using composer = await openComposer({ opensWork: false });
  await sendMessage("Delete all the old branches");
  await vi.waitFor(() => expect(composer.onSend).toHaveBeenCalledOnce());
  expect(composer.onSend.mock.calls[0]?.[0]).not.toHaveProperty("intentCheck");
});

it("leaves the questions to the bot under Grill Me, until that is taken back", async () => {
  await using composer = await openComposer();
  await page.getByRole("button", { name: "Add to message" }).click();
  await page.getByRole("menuitem", { name: /Questions before work/ }).click();
  await page.getByRole("menuitemradio", { name: /Grill Me/ }).click();
  await sendMessage("Delete all the old branches");
  await vi.waitFor(() =>
    expect(composer.onSend).toHaveBeenCalledWith(
      expect.objectContaining({ intentCheck: { mode: "grill" } }),
    ),
  );

  await page.getByRole("button", { name: "Questions before work: Grill Me" }).click();
  await page.getByRole("menuitemradio", { name: /Smart/ }).click();
  await sendMessage("Delete all the old branches");
  await expect.element(page.getByText("What exactly should go away?")).toBeVisible();
  expect(composer.onSend).toHaveBeenCalledOnce();
});
