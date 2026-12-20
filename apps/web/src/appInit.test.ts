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

function setFrostedWorkspace(enabled: boolean): void {
  settingsHarness.settings = { ...DEFAULT_CLIENT_SETTINGS, frostedWorkspace: enabled };
  emitSettingsChange();
}

function setDuskLandscape(enabled: boolean): void {
  settingsHarness.settings = { ...DEFAULT_CLIENT_SETTINGS, duskLandscape: enabled };
  emitSettingsChange();
}

afterEach(() => {
  settingsHarness.listeners.clear();
  settingsHarness.settings = null;
  vi.unstubAllGlobals();
});

describe("startClientAppearance frosted workspace", () => {
  it("applies the initial opt-in and removes it when settings change back", () => {
    const root = createRoot();
    vi.stubGlobal("document", { documentElement: root });
    settingsHarness.settings = { ...DEFAULT_CLIENT_SETTINGS, frostedWorkspace: true };

    startClientAppearance();
    expect(root.dataset.stegoFrosted).toBe("true");

    setFrostedWorkspace(false);
    expect(root.dataset.stegoFrosted).toBeUndefined();
  });

  it("starts without the attribute by default and applies it reactively", () => {
    const root = createRoot();
    vi.stubGlobal("document", { documentElement: root });
    settingsHarness.settings = DEFAULT_CLIENT_SETTINGS;

    startClientAppearance();
    expect(root.dataset.stegoFrosted).toBeUndefined();

    setFrostedWorkspace(true);
    expect(root.dataset.stegoFrosted).toBe("true");
  });
});

describe("startClientAppearance dusk landscape", () => {
  it("applies the initial opt-in and removes it when settings change back", () => {
    const root = createRoot();
    vi.stubGlobal("document", { documentElement: root });
    settingsHarness.settings = { ...DEFAULT_CLIENT_SETTINGS, duskLandscape: true };

    startClientAppearance();
    expect(root.dataset.stegoDusk).toBe("true");

    setDuskLandscape(false);
    expect(root.dataset.stegoDusk).toBeUndefined();
  });

  it("starts without the attribute by default and applies it reactively", () => {
    const root = createRoot();
    vi.stubGlobal("document", { documentElement: root });
    settingsHarness.settings = DEFAULT_CLIENT_SETTINGS;

    startClientAppearance();
    expect(root.dataset.stegoDusk).toBeUndefined();

    setDuskLandscape(true);
    expect(root.dataset.stegoDusk).toBe("true");
  });
});
