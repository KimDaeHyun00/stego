import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  ProviderFailoverChainId,
  ProviderInstanceId,
  ProviderPoolId,
  type ModelSelection,
  type ServerProvider,
  type ServerSettings,
} from "@stego-dev/contracts";
import { createModelCapabilities } from "@stego-dev/shared/model";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render, type Screen } from "../../../test/render";
import { BotModelPicker } from "./BotModelPicker";

const environmentId = EnvironmentId.make("env-test");
const projectId = ProjectId.make("project-test");
const claudeDriver = ProviderDriverKind.make("claudeAgent");
const codexDriver = ProviderDriverKind.make("codex");
const claudeInstanceId = ProviderInstanceId.make("claudeAgent");
const claudeWorkInstanceId = ProviderInstanceId.make("claude_work");
const codexInstanceId = ProviderInstanceId.make("codex");
const claudePoolId = ProviderPoolId.make("claude-team-pool");
const failoverChainId = ProviderFailoverChainId.make("primary-chain");

const providersFixture: ReadonlyArray<ServerProvider> = [
  {
    instanceId: claudeInstanceId,
    driver: claudeDriver,
    displayName: "Claude 계정 1",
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
        capabilities: createModelCapabilities({
          optionDescriptors: [
            {
              id: "effort",
              label: "Reasoning",
              type: "select",
              role: "reasoning",
              currentValue: "medium",
              options: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
                { id: "max", label: "Max" },
              ],
            },
            {
              id: "fastMode",
              label: "Fast mode",
              type: "boolean",
              currentValue: false,
            },
          ],
        }),
      },
    ],
    slashCommands: [],
    skills: [],
  },
  {
    instanceId: claudeWorkInstanceId,
    driver: claudeDriver,
    displayName: "Claude 계정 2",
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
    displayName: "Codex",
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
        capabilities: createModelCapabilities({
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning effort",
              type: "select",
              role: "reasoning",
              currentValue: "medium",
              options: [
                { id: "low", label: "Low" },
                { id: "medium", label: "Medium", isDefault: true },
                { id: "high", label: "High" },
                { id: "xhigh", label: "Extra High" },
              ],
            },
            {
              id: "serviceTier",
              label: "Speed",
              type: "select",
              currentValue: "standard",
              options: [
                { id: "standard", label: "Standard" },
                { id: "fast", label: "Fast" },
              ],
            },
          ],
        }),
      },
    ],
    slashCommands: [],
    skills: [],
  },
];

const settingsFixture: ServerSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  providerPools: {
    [claudePoolId]: {
      driver: claudeDriver,
      displayName: "Claude Team Pool",
      memberInstanceIds: [claudeInstanceId, claudeWorkInstanceId],
      strategy: "leastUsed",
      autoFailover: true,
      stickyThread: true,
      enabled: true,
    },
  } as ServerSettings["providerPools"],
  providerFailoverChains: {
    [failoverChainId]: {
      displayName: "Primary Fallback",
      enabled: true,
      returnToPreferred: false,
      hops: [{ instanceId: codexInstanceId, model: "gpt-5.4" }],
    },
  } as ServerSettings["providerFailoverChains"],
};

const settingsAtom = Atom.make<ServerSettings | null>(settingsFixture);
const providersAtom = Atom.make<ReadonlyArray<ServerProvider> | null>(providersFixture);
const configAtom = Atom.make<null>(null);

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      refreshProviders: {
        ...actual.serverEnvironment.refreshProviders,
        __mockKind: "refreshProviders",
      } as never,
      settingsValueAtom: (() => settingsAtom) as never,
      providersValueAtom: (() => providersAtom) as never,
      configValueAtom: (() => configAtom) as never,
    },
  };
});

vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => () => Promise.resolve({ _tag: "Success", value: undefined })) as never,
}));

function Harness({ initialValue }: { readonly initialValue: ModelSelection | null }) {
  const [value, setValue] = useState<ModelSelection | null>(initialValue);
  return (
    <div className="flex min-h-[560px] items-end justify-end p-8">
      <output aria-label="Stored selection">{JSON.stringify(value)}</output>
      <BotModelPicker
        environmentId={environmentId}
        projectId={projectId}
        value={value}
        onChange={setValue}
      />
    </div>
  );
}

async function mountPicker(initialValue: ModelSelection | null): Promise<Screen> {
  await page.viewport(900, 700);
  const registry = AtomRegistry.make();
  const screen = await render(
    <RegistryContext.Provider value={registry}>
      <Harness initialValue={initialValue} />
    </RegistryContext.Provider>,
  );
  const disposeScreen = screen[Symbol.asyncDispose].bind(screen);
  return Object.assign(screen, {
    async [Symbol.asyncDispose]() {
      await Promise.resolve(disposeScreen()).finally(() => {
        registry.dispose();
      });
    },
  }) as Screen;
}

describe("BotModelPicker", () => {
  it("renders a single unified trigger without an external overflow button and edits reasoning/speed/chains/automatic inside the docked picker", async () => {
    await using screen = await mountPicker({
      instanceId: claudeInstanceId,
      model: "claude-opus-4-6",
      poolId: claudePoolId,
    });
    const user = userEvent.setup();

    // Only one trigger button exists outside the popup (no separate Fallback chains icon button).
    const externalButtons = screen.container.querySelectorAll("button");
    expect(externalButtons).toHaveLength(1);
    const trigger = screen.container.querySelector<HTMLButtonElement>(
      "[data-chat-provider-model-picker='true']",
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain("Opus 4.6");
    expect(trigger?.textContent).toContain("Medium");
    // The pool shows as the badge on the icon; its name would take the room to write.
    expect(trigger?.textContent).not.toContain("Claude Team Pool");
    expect(trigger?.ariaLabel).toContain("Claude Team Pool");

    // Open the docked picker and verify both the effort column and integrated footer.
    await user.click(trigger!);
    await expect.element(page.getByRole("radiogroup", { name: "Reasoning" })).toBeVisible();

    // Selecting "High" reasoning updates options immediately while preserving poolId.
    await user.click(page.getByRole("radio", { name: "High" }));
    await expect
      .poll(() => screen.getByRole("status", { name: "Stored selection" }).element().textContent)
      .toContain('"value":"high"');
    expect(
      JSON.parse(
        screen.getByRole("status", { name: "Stored selection" }).element().textContent ?? "null",
      ),
    ).toMatchObject({
      instanceId: claudeInstanceId,
      model: "claude-opus-4-6",
      poolId: claudePoolId,
      options: expect.arrayContaining([{ id: "effort", value: "high" }]),
    });
    expect(trigger?.textContent).toContain("High");

    // Toggling Fast mode in the footer saves alongside reasoning.
    await user.click(page.getByRole("radio", { name: "Fast" }));
    expect(
      JSON.parse(
        screen.getByRole("status", { name: "Stored selection" }).element().textContent ?? "null",
      ),
    ).toMatchObject({
      instanceId: claudeInstanceId,
      model: "claude-opus-4-6",
      poolId: claudePoolId,
      options: expect.arrayContaining([
        { id: "effort", value: "high" },
        { id: "fastMode", value: true },
      ]),
    });

    // Picking a fallback chain from the footer menu updates the selection and trigger.
    await user.click(page.getByRole("button", { name: "Fallback chains" }));
    await user.click(page.getByRole("menuitem", { name: /Primary Fallback/ }));
    expect(
      JSON.parse(
        screen.getByRole("status", { name: "Stored selection" }).element().textContent ?? "null",
      ),
    ).toMatchObject({
      instanceId: codexInstanceId,
      model: "gpt-5.4",
      chainId: failoverChainId,
      chainHopIndex: 0,
    });
    expect(trigger?.ariaLabel).toContain("Primary Fallback");

    // Codex effort levels ("Extra High") are editable right inside the same docked picker.
    await expect.element(page.getByRole("radiogroup", { name: "Reasoning effort" })).toBeVisible();
    await user.click(page.getByRole("radio", { name: "Extra High" }));
    expect(
      JSON.parse(
        screen.getByRole("status", { name: "Stored selection" }).element().textContent ?? "null",
      ),
    ).toMatchObject({
      instanceId: codexInstanceId,
      model: "gpt-5.4",
      chainId: failoverChainId,
      chainHopIndex: 0,
      options: expect.arrayContaining([{ id: "reasoningEffort", value: "xhigh" }]),
    });

    // Clicking "Use automatic" in the footer resets to null and closes the picker.
    await user.click(page.getByRole("button", { name: "Use automatic" }));
    await expect
      .element(screen.getByRole("status", { name: "Stored selection" }))
      .toHaveTextContent("null");
    expect(trigger?.textContent).toContain("Automatic");
    await expect.element(page.getByPlaceholder("Search models...")).not.toBeInTheDocument();
  });

  it("starts from Automatic, switches accounts/pools, and edits effort after picking a model", async () => {
    await using screen = await mountPicker(null);
    const user = userEvent.setup();

    const trigger = screen.container.querySelector<HTMLButtonElement>(
      "[data-chat-provider-model-picker='true']",
    );
    expect(trigger).not.toBeNull();
    expect(trigger?.textContent).toContain("Automatic");

    await user.click(trigger!);
    const effortColumn = document.querySelector("[data-model-picker-effort]");
    expect(effortColumn?.textContent).toContain("Automatic");
    expect(effortColumn?.textContent).toContain("No effort levels");

    // Pick Codex -> GPT-5.4, keep the docked picker open, then choose High reasoning immediately.
    await user.click(page.getByRole("button", { name: "Codex" }));
    await user.click(page.getByRole("option", { name: /GPT-5\.4/ }));
    await expect.element(page.getByRole("radiogroup", { name: "Reasoning effort" })).toBeVisible();
    await user.click(page.getByRole("radio", { name: "High" }));

    expect(
      JSON.parse(
        screen.getByRole("status", { name: "Stored selection" }).element().textContent ?? "null",
      ),
    ).toMatchObject({
      instanceId: codexInstanceId,
      model: "gpt-5.4",
      options: expect.arrayContaining([{ id: "reasoningEffort", value: "high" }]),
    });
    expect(trigger?.textContent).toContain("GPT-5.4");
    expect(trigger?.textContent).toContain("High");
  });
});
