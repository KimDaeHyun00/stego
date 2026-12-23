import { DEFAULT_CLIENT_SETTINGS } from "@stego-dev/contracts/settings";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const settingsHarness = vi.hoisted(() => ({
  settings: null as unknown,
  listeners: new Set<() => void>(),
}));

vi.mock("./hooks/useSettings", () => ({
  getClientSettings: () => settingsHarness.settings,
  startModelPreferencesMigration: vi.fn(),
  subscribeClientSettings: (listener: () => void) => {
    settingsHarness.listeners.add(listener);
    return () => {
      settingsHarness.listeners.delete(listener);
    };
  },
}));

vi.mock("./hooks/useLocalStorage", () => ({
  readLocalStorageValue: () => false,
  subscribeLocalStorageKey: () => () => undefined,
}));

vi.mock("./appearanceContrast", () => ({ applyAppearanceContrast: vi.fn() }));
vi.mock("./appearanceFonts", () => ({
  applyAppearanceFontVariables: vi.fn(),
  TYPOGRAPHY_ADVANCED_STORAGE_KEY: "test-typography-advanced",
}));

import { startClientAppearance } from "./appInit";

function createRoot(): HTMLElement {
  return {
    dataset: {},
    style: {
      setProperty: vi.fn(),
      removeProperty: vi.fn(),
    },
  } as unknown as HTMLElement;
}

function emitSettingsChange(): void {
  for (const listener of settingsHarness.listeners) {
    listener();
  }
}

function setGlassWorkspace(enabled: boolean): void {
  settingsHarness.settings = { ...DEFAULT_CLIENT_SETTINGS, glassWorkspace: enabled };
  emitSettingsChange();
}

afterEach(() => {
  settingsHarness.listeners.clear();
  settingsHarness.settings = null;
  vi.unstubAllGlobals();
});

describe("startClientAppearance glass workspace", () => {
  it("starts with glass by default and removes it when the person turns it off", () => {
    const root = createRoot();
    vi.stubGlobal("document", { documentElement: root });
    settingsHarness.settings = DEFAULT_CLIENT_SETTINGS;

    startClientAppearance();
    expect(root.dataset.stegoFrosted).toBe("true");

    setGlassWorkspace(false);
    expect(root.dataset.stegoFrosted).toBeUndefined();
  });

  it("starts without the attribute after an opt-out and applies it reactively", () => {
    const root = createRoot();
    vi.stubGlobal("document", { documentElement: root });
    settingsHarness.settings = { ...DEFAULT_CLIENT_SETTINGS, glassWorkspace: false };

    startClientAppearance();
    expect(root.dataset.stegoFrosted).toBeUndefined();

    setGlassWorkspace(true);
    expect(root.dataset.stegoFrosted).toBe("true");
  });
});
