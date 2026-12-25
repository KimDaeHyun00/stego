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
import { Atom } from "effect/reactivity";
import { createRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { botComposerDraftKey, getBotDraft } from "~/state/bots";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { BotComposer } from "./BotComposer";

const environmentId = EnvironmentId.make("env-test");
const instanceId = ProviderInstanceId.make("claudeAgent");

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [
      { slug: "claude-opus-4-6", name: "Claude Opus 4.6", isCustom: false, capabilities: null },
    ],
    slashCommands: [],
    skills: [],
  },
];
const providersAtom = Atom.make(providers);
const settingsAtom = Atom.make(DEFAULT_SERVER_SETTINGS);
const configAtom = Atom.make({
  providers,
  settings: DEFAULT_SERVER_SETTINGS,
  environment: { capabilities: {} },
});

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      settingsValueAtom: (() => settingsAtom) as never,
      providersValueAtom: (() => providersAtom) as never,
      configValueAtom: (() => configAtom) as never,
    },
  };
});

const chief: Bot = {
  id: BotId.make("bot-chief"),
  name: "Master",
  purpose: "",
  avatarSeed: "bot-chief",
  avatarHue: 210,
  projectId: ProjectId.make("project-scratch"),
  role: "chief",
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

describe("BotComposer", () => {
  it("names a model exactly with @, also for a bot without a folder", async () => {
    await page.viewport(900, 700);
    await using screen = await render(
      <div className="flex min-h-[560px] flex-col justify-end p-8">
        <BotComposer
          bot={chief}
          environmentId={environmentId}
          cwd={null}
          disabled={false}
          canSetModel={false}
          onSetModel={() => Promise.resolve()}
          onSend={() => {}}
          runningTask={null}
          onStop={() => {}}
          editorRef={createRef<ComposerPromptEditorHandle>()}
        />
      </div>,
    );

    await userEvent.click(screen.getByRole("textbox"));
    await userEvent.keyboard("Typos go to @opus");
    await userEvent.click(page.getByRole("option", { name: /Claude Opus 4\.6/ }));

    await expect
      .poll(() => getBotDraft(botComposerDraftKey(environmentId, chief.id, "chat")).text)
      .toBe("Typos go to model:claudeAgent/claude-opus-4-6 ");
    await expect
      .element(screen.getByRole("button", { name: /^Model Claude Opus 4\.6/ }))
      .toBeVisible();
  });
});
