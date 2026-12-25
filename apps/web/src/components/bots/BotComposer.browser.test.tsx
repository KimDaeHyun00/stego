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

import "~/index.css";

import { render } from "../../../test/render";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { toastManager } from "../ui/toast";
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
  slashCommands: [{ name: "compact" }, { name: "goal" }, { name: "feedback" }, { name: "logout" }],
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
      configValueAtom: (() => Atom.make(null)) as never,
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
  // Automatic: the account comes from the machine's settings.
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

it("offers and sends the provider's commands, and holds Stego's old names", async () => {
  await page.viewport(900, 700);
  const registry = AtomRegistry.make();
  const onSend = vi.fn();
  const onStartSwarm = vi.fn(() => Promise.resolve(true));
  await using _screen = await render(
    <RegistryContext.Provider value={registry}>
      <div className="flex min-h-[640px] flex-col justify-end p-6">
        <BotComposer
          bot={bot}
          environmentId={environmentId}
          cwd={null}
          disabled={false}
          canSetModel
          onSetModel={() => Promise.resolve()}
          onSend={onSend}
          onStartSwarm={onStartSwarm}
          runningTask={null}
          onStop={() => {}}
          editorRef={createRef<ComposerPromptEditorHandle>()}
        />
      </div>
    </RegistryContext.Provider>,
  );
  using toast = vi.spyOn(toastManager, "add");
  const editor = page.getByRole("textbox");
  const commandsOf = (group: string) =>
    page
      .getByRole("group", { name: group, exact: true })
      .getByRole("option")
      .elements()
      .map((option) => option.textContent?.match(/^\/\S+?(?=[A-Z])/u)?.[0]);
  const send = async (text: string) => {
    await userEvent.click(editor);
    await userEvent.keyboard(`${text}{Enter}`);
  };

  await userEvent.click(editor);
  await userEvent.keyboard("/");
  await expect.poll(() => commandsOf("Codex")).toEqual(["/goal"]);
  expect(commandsOf("Stego")).toContain("/stgswarm");

  // The plan gate would swallow a command that goes out as a task.
  await userEvent.keyboard("stgtask {Enter}");
  await send("/goal ship it");
  expect(onSend).toHaveBeenLastCalledWith(
    expect.objectContaining({ prompt: "/goal ship it", kind: "chat" }),
  );

  await send("/swarm fix it");
  await expect.element(editor).toHaveTextContent("/stgswarm fix it");
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({ title: "/swarm is now /stgswarm. Send again to run it." }),
  );
  expect(onStartSwarm).not.toHaveBeenCalled();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(onStartSwarm).toHaveBeenCalledWith("fix it", []));

  await send("/stgchat hello");
  expect(onSend).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: "hello", prompt: "hello", kind: "chat" }),
  );
  expect(onSend).toHaveBeenCalledTimes(2);
});
