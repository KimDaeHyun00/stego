import { RegistryContext } from "@effect/atom-react";
import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUsageWindow,
} from "@stego-dev/contracts";
import type { LimitPresentations } from "@stego-dev/shared/usageLimits";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../../test/render";

const FIXED_NOW_ISO = "2026-09-03T12:00:00.000Z";
const FIXED_NOW_MS = Date.parse(FIXED_NOW_ISO);
const FRESH_CHECKED_AT = "2026-09-03T11:55:00.000Z";
const STALE_CHECKED_AT = "2026-09-03T11:35:00.000Z";

const state = vi.hoisted(() => ({
  presentationsAtom: null as unknown as Atom.Writable<LimitPresentations>,
}));

vi.mock("../../state/presentation", () => ({
  environmentPresentations: {
    get presentationsWithProvidersAtom() {
      return state.presentationsAtom;
    },
  },
}));

import { appAtomRegistry } from "../../rpc/atomRegistry";
import { UsageRail } from "./UsageRail";

const envPrimary = EnvironmentId.make("env-primary");
const envRemote = EnvironmentId.make("env-remote");

function makeWindow(
  overrides: Partial<ServerProviderUsageWindow> & Pick<ServerProviderUsageWindow, "id" | "label">,
): ServerProviderUsageWindow {
  return {
    kind: "session",
    usedPercent: 40,
    windowDurationMins: 300,
    resetsAt: "2026-09-03T14:00:00.000Z",
    ...overrides,
  };
}

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("claude-primary"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: FRESH_CHECKED_AT,
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makePresentations(
  entries: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly providers: readonly ServerProvider[];
  }>,
): LimitPresentations {
  return new Map(
    entries.map((entry) => [
      entry.environmentId,
      {
        entry: { target: { label: entry.label } },
        serverConfig: { providers: entry.providers },
      },
    ]),
  );
}

function setupPresentations(presentations: LimitPresentations) {
  const atom = Atom.make<LimitPresentations>(presentations);
  state.presentationsAtom = atom;
  return atom;
}

describe("UsageRail", () => {
  it("renders concentric rings for multi-window accounts and a single ring without fabricating missing windows", async () => {
    using _timers = fakeTimers({ now: FIXED_NOW_MS });
    setupPresentations(
      makePresentations([
        {
          environmentId: envPrimary,
          label: "Laptop",
          providers: [
            makeProvider({
              instanceId: ProviderInstanceId.make("claude-work"),
              driver: ProviderDriverKind.make("claudeAgent"),
              displayName: "Claude Work",
              auth: {
                status: "authenticated",
                email: "work@example.com",
                label: "Max",
              },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [
                  makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 40 }),
                  makeWindow({
                    id: "seven_day",
                    kind: "weekly",
                    label: "7d",
                    usedPercent: 20,
                    windowDurationMins: 7 * 24 * 60,
                    resetsAt: "2026-09-08T12:00:00.000Z",
                  }),
                ],
              },
            }),
            makeProvider({
              instanceId: ProviderInstanceId.make("codex-solo"),
              driver: ProviderDriverKind.make("codex"),
              displayName: "Codex Solo",
              auth: { status: "authenticated", email: "solo@example.com" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [
                  makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 25 }),
                ],
              },
            }),
          ],
        },
      ]),
    );

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageRail />
      </RegistryContext.Provider>,
    );

    const dualButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:claude-work"]',
    );
    expect(dualButton).not.toBeNull();
    expect(dualButton?.getAttribute("aria-label")).toBe(
      "Claude Work (work@example.com) usage limits: 5h: 60% remaining, 7d: 80% remaining",
    );
    const dualTracks = dualButton!.querySelectorAll<SVGCircleElement>("[data-ring-track]");
    const dualProgress = dualButton!.querySelectorAll<SVGCircleElement>("[data-ring-progress]");
    expect(dualTracks).toHaveLength(2);
    expect(dualProgress).toHaveLength(2);
    expect(dualTracks[0]?.getAttribute("r")).toBe("14");
    expect(dualTracks[1]?.getAttribute("r")).toBe("10");
    expect(dualTracks[0]?.getAttribute("stroke-dasharray")).toBeNull();
    expect(dualTracks[1]?.getAttribute("stroke-dasharray")).toBeNull();

    const singleButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:codex-solo"]',
    );
    expect(singleButton).not.toBeNull();
    expect(singleButton?.getAttribute("aria-label")).toBe(
      "Codex Solo (solo@example.com) usage limits: 5h: 75% remaining",
    );
    const singleTracks = singleButton!.querySelectorAll<SVGCircleElement>("[data-ring-track]");
    const singleProgress = singleButton!.querySelectorAll<SVGCircleElement>("[data-ring-progress]");
    expect(singleTracks).toHaveLength(1);
    expect(singleProgress).toHaveLength(1);
    expect(singleTracks[0]?.getAttribute("r")).toBe("14");
    expect(singleButton?.getAttribute("aria-label")).not.toContain("7d");

    await userEvent.click(dualButton!);
    await expect.element(page.getByText("Claude Work", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Claude", { exact: true })).toBeVisible();
    await expect.element(page.getByText("work@example.com", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Max", { exact: true })).toBeVisible();
    await expect.element(page.getByText("60% left", { exact: true })).toBeVisible();
    await expect.element(page.getByText("80% left", { exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "View usage details" })).toBeVisible();
  });

  it("distinguishes real 0% exhaustion from unavailable, unchecked, and unauthenticated accounts", async () => {
    using _timers = fakeTimers({ now: FIXED_NOW_MS });
    setupPresentations(
      makePresentations([
        {
          environmentId: envPrimary,
          label: "Laptop",
          providers: [
            makeProvider({
              instanceId: ProviderInstanceId.make("exhausted"),
              driver: ProviderDriverKind.make("claudeAgent"),
              displayName: "Exhausted Claude",
              auth: { status: "authenticated", email: "zero@example.com" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [
                  makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 100 }),
                ],
              },
            }),
            makeProvider({
              instanceId: ProviderInstanceId.make("failed"),
              driver: ProviderDriverKind.make("codex"),
              displayName: "Failed Codex",
              auth: { status: "authenticated", email: "failed@example.com" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [],
                unavailable: {
                  reason: "probeFailed",
                  message: "Rate limit endpoint returned 503.",
                },
              },
            }),
            makeProvider({
              instanceId: ProviderInstanceId.make("unchecked"),
              driver: ProviderDriverKind.make("antigravity"),
              displayName: "Unchecked Antigravity",
              auth: { status: "authenticated", email: "empty@example.com" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [],
              },
            }),
            makeProvider({
              instanceId: ProviderInstanceId.make("expired"),
              driver: ProviderDriverKind.make("claudeAgent"),
              displayName: "Expired Claude",
              auth: { status: "unauthenticated", email: "expired@example.com" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [],
              },
            }),
          ],
        },
      ]),
    );

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageRail />
      </RegistryContext.Provider>,
    );

    const exhaustedButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:exhausted"]',
    );
    expect(exhaustedButton).not.toBeNull();
    expect(exhaustedButton?.dataset.usageStatus).toBe("ready");
    expect(exhaustedButton?.getAttribute("aria-label")).toBe(
      "Exhausted Claude (zero@example.com) usage limits: 5h: 0% remaining",
    );
    const exhaustedTrack = exhaustedButton!.querySelector<SVGCircleElement>("[data-ring-track]");
    expect(exhaustedTrack).not.toBeNull();
    expect(exhaustedTrack?.getAttribute("stroke-dasharray")).toBeNull();
    expect(exhaustedTrack?.dataset.ringState).toBe("exhausted");
    expect(exhaustedTrack?.getAttribute("class")).toContain("text-destructive");

    await userEvent.click(exhaustedButton!);
    await expect.element(page.getByText("Limit reached", { exact: true })).toBeVisible();
    await expect.element(page.getByText("0% left", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Usage limit reached. Waiting for reset.", { exact: true }))
      .toBeVisible();
    await userEvent.click(exhaustedButton!);

    const failedButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:failed"]',
    );
    expect(failedButton).not.toBeNull();
    expect(failedButton?.dataset.usageStatus).toBe("unavailable");
    expect(failedButton?.getAttribute("aria-label")).toBe(
      "Failed Codex (failed@example.com) usage limits: Usage unavailable",
    );
    const failedTrack = failedButton!.querySelector<SVGCircleElement>("[data-ring-track]");
    expect(failedTrack?.getAttribute("stroke-dasharray")).toBe("2 3");
    expect(failedTrack?.dataset.ringState).toBe("unknown");
    expect(failedButton!.querySelectorAll("[data-ring-progress]")).toHaveLength(0);

    await userEvent.click(failedButton!);
    await expect.element(page.getByText("Usage unavailable", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Rate limit endpoint returned 503.", { exact: true }))
      .toBeVisible();
    await userEvent.click(failedButton!);

    const uncheckedButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:unchecked"]',
    );
    expect(uncheckedButton).not.toBeNull();
    expect(uncheckedButton?.dataset.usageStatus).toBe("unavailable");
    expect(uncheckedButton?.getAttribute("aria-label")).toBe(
      "Unchecked Antigravity (empty@example.com) usage limits: Usage not checked yet",
    );
    expect(
      uncheckedButton!
        .querySelector<SVGCircleElement>("[data-ring-track]")
        ?.getAttribute("stroke-dasharray"),
    ).toBe("2 3");

    await userEvent.click(uncheckedButton!);
    await expect.element(page.getByText("Usage not checked yet", { exact: true })).toBeVisible();
    await userEvent.click(uncheckedButton!);

    const expiredButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:expired"]',
    );
    expect(expiredButton).not.toBeNull();
    expect(expiredButton?.dataset.usageStatus).toBe("unauthenticated");
    expect(expiredButton?.getAttribute("aria-label")).toBe(
      "Expired Claude (expired@example.com) usage limits: Authentication expired",
    );
    const expiredTrack = expiredButton!.querySelector<SVGCircleElement>("[data-ring-track]");
    expect(expiredTrack?.getAttribute("stroke-dasharray")).toBe("2 3");
    expect(expiredTrack?.dataset.ringState).toBe("unknown");

    await userEvent.click(expiredButton!);
    await expect.element(page.getByText("Authentication expired", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Sign in again to check usage limits.", { exact: true }))
      .toBeVisible();
  });

  it("marks snapshots older than 15 minutes as stale while keeping measured numbers", async () => {
    using _timers = fakeTimers({ now: FIXED_NOW_MS });
    setupPresentations(
      makePresentations([
        {
          environmentId: envPrimary,
          label: "Laptop",
          providers: [
            makeProvider({
              instanceId: ProviderInstanceId.make("stale-claude"),
              driver: ProviderDriverKind.make("claudeAgent"),
              displayName: "Stale Claude",
              auth: { status: "authenticated", email: "stale@example.com" },
              usageLimits: {
                checkedAt: STALE_CHECKED_AT,
                windows: [
                  makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 45 }),
                ],
              },
            }),
          ],
        },
      ]),
    );

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageRail />
      </RegistryContext.Provider>,
    );

    const staleButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:stale-claude"]',
    );
    expect(staleButton).not.toBeNull();
    expect(staleButton?.dataset.usageStatus).toBe("stale");
    expect(staleButton?.getAttribute("aria-label")).toBe(
      "Stale Claude (stale@example.com) usage limits (stale): 5h: 55% remaining",
    );
    expect(staleButton?.querySelector("[data-stale-indicator]")).not.toBeNull();
    expect(staleButton?.querySelector("svg")?.getAttribute("class")).toContain("opacity-65");

    await userEvent.click(staleButton!);
    await expect.element(page.getByText("Stale", { exact: true })).toBeVisible();
    await expect.element(page.getByText("55% left", { exact: true })).toBeVisible();
    await expect
      .element(page.getByText("Updated 25m ago. Usage data may be outdated.", { exact: true }))
      .toBeVisible();
  });

  it("renders multiple accounts across environments without duplicates and navigates to /usage from the popover", async () => {
    using _timers = fakeTimers({ now: FIXED_NOW_MS });
    setupPresentations(
      makePresentations([
        {
          environmentId: envPrimary,
          label: "Laptop",
          providers: [
            makeProvider({
              instanceId: ProviderInstanceId.make("claude-shared"),
              driver: ProviderDriverKind.make("claudeAgent"),
              displayName: "Shared Claude",
              auth: { status: "authenticated", email: "shared@example.com", label: "Pro" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [
                  makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 30 }),
                ],
              },
            }),
            makeProvider({
              instanceId: ProviderInstanceId.make("codex-local"),
              driver: ProviderDriverKind.make("codex"),
              displayName: "Local Codex",
              auth: { status: "authenticated", email: "local@example.com" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [
                  makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 10 }),
                ],
              },
            }),
          ],
        },
        {
          environmentId: envRemote,
          label: "Desktop",
          providers: [
            makeProvider({
              instanceId: ProviderInstanceId.make("claude-shared"),
              driver: ProviderDriverKind.make("claudeAgent"),
              displayName: "Shared Claude",
              auth: { status: "authenticated", email: "shared@example.com", label: "Pro" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [],
                unavailable: { reason: "probeFailed", message: "Transient read failure." },
              },
            }),
            makeProvider({
              instanceId: ProviderInstanceId.make("codex-local"),
              driver: ProviderDriverKind.make("codex"),
              displayName: "Local Codex",
              auth: { status: "authenticated", email: "local@example.com" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [
                  makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 10 }),
                ],
              },
            }),
            makeProvider({
              instanceId: ProviderInstanceId.make("antigravity-remote"),
              driver: ProviderDriverKind.make("antigravity"),
              displayName: "Remote Antigravity",
              auth: { status: "unauthenticated", email: "remote@example.com" },
            }),
          ],
        },
      ]),
    );

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageRail />
      </RegistryContext.Provider>,
      { router: "/" },
    );

    const triggers = screen.container.querySelectorAll<HTMLButtonElement>(
      "[data-usage-account-key]",
    );
    expect(triggers).toHaveLength(3);

    const remoteExpiredButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-remote:antigravity-remote"]',
    );
    expect(remoteExpiredButton?.dataset.usageStatus).toBe("unauthenticated");
    expect(
      remoteExpiredButton
        ?.querySelector<SVGCircleElement>("[data-ring-track]")
        ?.getAttribute("stroke-dasharray"),
    ).toBe("2 3");

    const codexButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:codex-local"]',
    );
    expect(codexButton).not.toBeNull();
    await userEvent.click(codexButton!);
    await expect.element(page.getByText("Laptop, Desktop", { exact: true })).toBeVisible();
    await userEvent.click(codexButton!);

    const sharedButton = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:claude-shared"]',
    );
    expect(sharedButton).not.toBeNull();
    await userEvent.click(sharedButton!);
    await expect.element(page.getByText("Laptop", { exact: true })).toBeVisible();
    await expect.element(page.getByText("Pro", { exact: true })).toBeVisible();

    await userEvent.click(page.getByRole("button", { name: "View usage details" }));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/usage"));
  });

  it("clears previous account email and remaining percent without ghost values when accounts or snapshots change", async () => {
    using _timers = fakeTimers({ now: FIXED_NOW_MS });
    const presentationsAtom = setupPresentations(
      makePresentations([
        {
          environmentId: envPrimary,
          label: "Laptop",
          providers: [
            makeProvider({
              instanceId: ProviderInstanceId.make("claude-main"),
              driver: ProviderDriverKind.make("claudeAgent"),
              displayName: "Claude Alpha",
              auth: { status: "authenticated", email: "alpha@example.com", label: "Max" },
              usageLimits: {
                checkedAt: FRESH_CHECKED_AT,
                windows: [
                  makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 18 }),
                ],
              },
            }),
          ],
        },
      ]),
    );

    await using screen = await render(
      <RegistryContext.Provider value={appAtomRegistry}>
        <UsageRail />
      </RegistryContext.Provider>,
    );

    const initialTrigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:claude-main"]',
    );
    expect(initialTrigger).not.toBeNull();
    await userEvent.click(initialTrigger!);
    await expect.element(page.getByText("alpha@example.com", { exact: true })).toBeVisible();
    await expect.element(page.getByText("82% left", { exact: true })).toBeVisible();

    await act(() => {
      appAtomRegistry.set(
        presentationsAtom,
        makePresentations([
          {
            environmentId: envPrimary,
            label: "Laptop",
            providers: [
              makeProvider({
                instanceId: ProviderInstanceId.make("claude-main"),
                driver: ProviderDriverKind.make("claudeAgent"),
                displayName: "Claude Beta",
                auth: { status: "authenticated", email: "beta@example.com", label: "Pro" },
                usageLimits: {
                  checkedAt: FRESH_CHECKED_AT,
                  windows: [
                    makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 82 }),
                  ],
                },
              }),
            ],
          },
        ]),
      );
    });

    await expect.element(page.getByText("beta@example.com", { exact: true })).toBeVisible();
    await expect.element(page.getByText("18% left", { exact: true })).toBeVisible();
    expect(document.body.textContent).not.toContain("alpha@example.com");
    expect(document.body.textContent).not.toContain("82% left");
    expect(
      screen.container
        .querySelector<HTMLButtonElement>('[data-usage-account-key="env-primary:claude-main"]')
        ?.getAttribute("aria-label"),
    ).toBe("Claude Beta (beta@example.com) usage limits: 5h: 18% remaining");

    await act(() => {
      appAtomRegistry.set(
        presentationsAtom,
        makePresentations([
          {
            environmentId: envPrimary,
            label: "Laptop",
            providers: [
              makeProvider({
                instanceId: ProviderInstanceId.make("codex-gamma"),
                driver: ProviderDriverKind.make("codex"),
                displayName: "Codex Gamma",
                auth: { status: "authenticated", email: "gamma@example.com" },
                usageLimits: {
                  checkedAt: FRESH_CHECKED_AT,
                  windows: [
                    makeWindow({ id: "five_hour", kind: "session", label: "5h", usedPercent: 9 }),
                  ],
                },
              }),
            ],
          },
        ]),
      );
    });

    expect(
      screen.container.querySelector('[data-usage-account-key="env-primary:claude-main"]'),
    ).toBeNull();
    expect(document.body.textContent).not.toContain("beta@example.com");
    expect(document.body.textContent).not.toContain("18% left");

    const gammaTrigger = screen.container.querySelector<HTMLButtonElement>(
      '[data-usage-account-key="env-primary:codex-gamma"]',
    );
    expect(gammaTrigger).not.toBeNull();
    await userEvent.click(gammaTrigger!);
    await expect.element(page.getByText("gamma@example.com", { exact: true })).toBeVisible();
    await expect.element(page.getByText("91% left", { exact: true })).toBeVisible();
  });
});
