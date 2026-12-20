import { DEFAULT_CLIENT_SETTINGS } from "@stego-dev/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

function getTestWindow(): Window & typeof globalThis {
  const localStorage = createLocalStorageStub();
  const testWindow = {
    localStorage,
  } as Window & typeof globalThis;
  vi.stubGlobal("window", testWindow);
  vi.stubGlobal("localStorage", localStorage);
  return testWindow;
}

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("clientPersistenceStorage", () => {
  it.each(['{"wordWrap":"invalid"}'])(
    "does not treat invalid saved settings as absent: %s",
    async (value) => {
      const testWindow = getTestWindow();
      testWindow.localStorage.setItem("t3code:client-settings:v1", value);
      const { readBrowserClientSettings } = await import("./clientPersistenceStorage");

      expect(() => readBrowserClientSettings()).toThrow(
        expect.objectContaining({
          _tag: "LocalStorageOperationError",
          operation: "decode",
          storageKey: "t3code:client-settings:v1",
        }),
      );
      expect(testWindow.localStorage.getItem("t3code:client-settings:v1")).toBe(value);
    },
  );

  it("decodes settings saved before frostedWorkspace existed as off", async () => {
    const testWindow = getTestWindow();
    testWindow.localStorage.setItem("t3code:client-settings:v1", '{"wordWrap":false}');
    const { readBrowserClientSettings } = await import("./clientPersistenceStorage");

    expect(readBrowserClientSettings()?.frostedWorkspace).toBe(false);
  });

  it("round-trips frostedWorkspace through browser persistence", async () => {
    const testWindow = getTestWindow();
    const { readBrowserClientSettings, writeBrowserClientSettings } =
      await import("./clientPersistenceStorage");

    writeBrowserClientSettings({ ...DEFAULT_CLIENT_SETTINGS, frostedWorkspace: true });

    expect(readBrowserClientSettings()?.frostedWorkspace).toBe(true);
    expect(
      JSON.parse(testWindow.localStorage.getItem("t3code:client-settings:v1") ?? "{}"),
    ).toMatchObject({ frostedWorkspace: true });
  });

  it("decodes settings saved before duskLandscape existed as off", async () => {
    const testWindow = getTestWindow();
    testWindow.localStorage.setItem("t3code:client-settings:v1", '{"wordWrap":false}');
    const { readBrowserClientSettings } = await import("./clientPersistenceStorage");

    expect(readBrowserClientSettings()?.duskLandscape).toBe(false);
  });

  it("round-trips duskLandscape through browser persistence", async () => {
    const testWindow = getTestWindow();
    const { readBrowserClientSettings, writeBrowserClientSettings } =
      await import("./clientPersistenceStorage");

    writeBrowserClientSettings({ ...DEFAULT_CLIENT_SETTINGS, duskLandscape: true });

    expect(readBrowserClientSettings()?.duskLandscape).toBe(true);
    expect(
      JSON.parse(testWindow.localStorage.getItem("t3code:client-settings:v1") ?? "{}"),
    ).toMatchObject({ duskLandscape: true });
  });
});
