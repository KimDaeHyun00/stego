import {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderPoolId,
  type ResolvedKeybindingsConfig,
  type ServerProvider,
} from "@stego-dev/contracts";
import { useState } from "react";
import { describe, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import type { PoolPickerEntry } from "../../providerPools";
import type { ModelEsque } from "./providerIconUtils";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");

function makeProvider(input: {
  instanceId: string;
  driver: string;
  displayName?: string | undefined;
  accentColor?: string | undefined;
}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver: ProviderDriverKind.make(input.driver),
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.accentColor ? { accentColor: input.accentColor } : {}),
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
}

function Picker({ keybindings = [] }: { keybindings?: ResolvedKeybindingsConfig }) {
  const [model, setModel] = useState("original");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          makeProvider({ instanceId: "codex", driver: "codex" }),
        ])}
        keybindings={keybindings}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "original", name: "Original model" },
                { slug: "target", name: "Target model" },
              ],
            ],
          ])
        }
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

function MultiAccountPicker() {
  const agIds = [1, 2, 3, 4, 5].map((index) => ProviderInstanceId.make(`antigravity_${index}`));
  const claudeIds = [1, 2, 3].map((index) => ProviderInstanceId.make(`claude_${index}`));
  const codexId = ProviderInstanceId.make("codex");
  const agPoolId = ProviderPoolId.make("ag-main-pool");

  const [selection, setSelection] = useState<{
    instanceId: ProviderInstanceId;
    model: string;
    poolId?: ProviderPoolId | undefined;
  }>({
    instanceId: agIds[0]!,
    model: "gemini-3-pro-1",
  });

  const entries = deriveProviderInstanceEntries([
    ...agIds.map((id, index) =>
      makeProvider({
        instanceId: id,
        driver: "antigravity",
        displayName: `Antigravity 계정 ${index + 1}`,
        accentColor: index === 0 ? "#2563eb" : undefined,
      }),
    ),
    ...claudeIds.map((id, index) =>
      makeProvider({
        instanceId: id,
        driver: "claudeAgent",
        displayName: `Claude ${index + 1}`,
      }),
    ),
    makeProvider({
      instanceId: codexId,
      driver: "codex",
      displayName: "Codex",
    }),
  ]);

  const poolEntries: ReadonlyArray<PoolPickerEntry> = [
    {
      poolId: agPoolId,
      driverKind: ProviderDriverKind.make("antigravity"),
      displayName: "Antigravity Pool",
      memberInstanceIds: agIds,
      representativeInstanceId: agIds[0]!,
    },
  ];

  const modelOptionsByInstance = new Map<ProviderInstanceId, ReadonlyArray<ModelEsque>>([
    ...agIds.map((id, index): readonly [ProviderInstanceId, ReadonlyArray<ModelEsque>] => [
      id,
      [{ slug: `gemini-3-pro-${index + 1}`, name: `Gemini 3 Pro (Acct ${index + 1})` }],
    ]),
    ...claudeIds.map((id, index): readonly [ProviderInstanceId, ReadonlyArray<ModelEsque>] => [
      id,
      [{ slug: `claude-opus-${index + 1}`, name: `Claude Opus (Acct ${index + 1})` }],
    ]),
    [codexId, [{ slug: "gpt-5.4", name: "GPT-5.4" }]],
  ]);

  return (
    <>
      <output aria-label="Selected target">
        {`${selection.instanceId}|${selection.model}|${selection.poolId ?? "direct"}`}
      </output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={selection.instanceId}
        {...(selection.poolId !== undefined ? { activePoolId: selection.poolId } : {})}
        model={selection.model}
        lockedProvider={null}
        instanceEntries={entries}
        poolEntries={poolEntries}
        modelOptionsByInstance={modelOptionsByInstance}
        triggerAriaLabel="Choose multi-account model"
        onInstanceModelChange={(nextInstanceId, nextModel, target) =>
          setSelection({
            instanceId: nextInstanceId,
            model: nextModel,
            ...(target?.poolId !== undefined ? { poolId: target.poolId } : {}),
          })
        }
      />
    </>
  );
}

describe("ProviderModelPicker", () => {
  it("keeps composition keys out of model selection and dismissal", async () => {
    await using screen = await render(<Picker />);
    await page.getByRole("button", { name: "Choose model" }).click();
    const search = page.getByPlaceholder("Search models...");
    await search.fill("Target");
    await expect.element(page.getByRole("option", { name: /Target model/ })).toBeVisible();

    for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ["Enter", "Escape"]) {
        const event = new KeyboardEvent("keydown", {
          key,
          ...nativeEvent,
          bubbles: true,
          cancelable: true,
        });
        await act(() => search.element().dispatchEvent(event));
        expect(event.defaultPrevented).toBe(false);
        await expect.element(search).toBeVisible();
        await expect
          .element(screen.getByRole("status", { name: "Selected model" }))
          .toHaveTextContent("original");
      }
    }

    await userEvent.keyboard("{Enter}");
    await expect.element(search).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("status", { name: "Selected model" }))
      .toHaveTextContent("target");
    await page.getByRole("button", { name: "Choose model" }).click();
    await expect.element(search).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(search).not.toBeInTheDocument();
  });

  it("groups multi-account providers into one rail icon each and switches pools/accounts via the top strip", async () => {
    await using screen = await render(<MultiAccountPicker />);
    const user = userEvent.setup();

    await user.click(page.getByRole("button", { name: "Choose multi-account model" }));

    // Left rail has Favorites + exactly 3 provider groups (Antigravity, Claude, Codex) instead of 10 icons.
    const sidebar = document.querySelector("[data-model-picker-sidebar='true']");
    expect(sidebar).not.toBeNull();
    const railItems = sidebar?.querySelectorAll("[data-model-picker-provider]") ?? [];
    expect(
      Array.from(railItems).map((el) => el.getAttribute("data-model-picker-provider")),
    ).toEqual(["favorites", "antigravity", "claudeAgent", "codex"]);

    // Claude has 3 accounts and no pool, so its rail icon shows the numeric count badge "3".
    const claudeCountBadge = sidebar?.querySelector("[data-model-picker-group-count='3']");
    expect(claudeCountBadge).not.toBeNull();
    expect(claudeCountBadge?.textContent).toBe("3");

    // Top switcher strip appears for Antigravity with the pool chip first, followed by 5 accounts.
    const strip = document.querySelector("[data-model-picker-account-strip='true']");
    expect(strip).not.toBeNull();
    const stripTargets = Array.from(strip?.querySelectorAll("[data-model-picker-target]") ?? []);
    expect(stripTargets.map((el) => el.getAttribute("data-model-picker-target"))).toEqual([
      "pool:ag-main-pool",
      "antigravity_1",
      "antigravity_2",
      "antigravity_3",
      "antigravity_4",
      "antigravity_5",
    ]);

    // Switching to Account 3 updates the model list immediately.
    await user.click(page.getByRole("button", { name: "Antigravity 계정 3" }));
    await expect
      .element(page.getByRole("option", { name: /Gemini 3 Pro \(Acct 3\)/ }))
      .toBeVisible();

    // Switching to the single-account Codex provider hides the account strip.
    await user.click(page.getByRole("button", { name: "Codex" }));
    expect(document.querySelector("[data-model-picker-account-strip='true']")).toBeNull();
    await expect.element(page.getByRole("option", { name: /GPT-5\.4/ })).toBeVisible();

    // Returning to Antigravity remembers Account 3, and selecting the pool picks with poolId.
    await user.click(page.getByRole("button", { name: "Antigravity" }));
    await expect
      .element(page.getByRole("option", { name: /Gemini 3 Pro \(Acct 3\)/ }))
      .toBeVisible();
    await user.click(page.getByRole("button", { name: "Antigravity Pool" }));
    await user.click(page.getByRole("option", { name: /Gemini 3 Pro \(Acct 1\)/ }));

    await expect
      .element(screen.getByRole("status", { name: "Selected target" }))
      .toHaveTextContent("antigravity_1|gemini-3-pro-1|ag-main-pool");
  });
});
