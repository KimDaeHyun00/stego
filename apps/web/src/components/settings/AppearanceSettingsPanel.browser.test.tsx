import { DEFAULT_CLIENT_SETTINGS } from "@stego-dev/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { readBrowserClientSettings } from "../../clientPersistenceStorage";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { AppearanceSettingsPanel } from "./AppearanceSettingsPanel";
import { SettingsScopeProvider } from "./SettingsScopeContext";

vi.mock(import("./ThemeSettings"), async (original) => ({
  ...(await original()),
  ThemeLibrary: () => <div />,
}));
vi.mock(import("./TypographySettings"), async (original) => ({
  ...(await original()),
  TypographySection: () => <div />,
}));
vi.mock(import("./AdvancedSettings"), async (original) => ({
  ...(await original()),
  AdvancedSettings: () => <div />,
}));
vi.mock(import("./ThreadDetailsItemsRow"), async (original) => ({
  ...(await original()),
  ThreadDetailsItemsRow: () => <div />,
}));
vi.mock(import("./SidebarRowLayoutRow"), async (original) => ({
  ...(await original()),
  SidebarRowLayoutRow: () => <div />,
}));

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";

function useRealClientSettings(): Disposable {
  const previousSettings = getClientSettings();
  const previousStoredSettings = window.localStorage.getItem(CLIENT_SETTINGS_STORAGE_KEY);
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  return {
    [Symbol.dispose]() {
      __setClientSettingsForTests(previousSettings);
      if (previousStoredSettings === null) {
        window.localStorage.removeItem(CLIENT_SETTINGS_STORAGE_KEY);
      } else {
        window.localStorage.setItem(CLIENT_SETTINGS_STORAGE_KEY, previousStoredSettings);
      }
    },
  };
}

function appearancePanel() {
  return (
    <SettingsScopeProvider search={{}} deviceOnly onChange={() => {}}>
      <AppearanceSettingsPanel />
    </SettingsScopeProvider>
  );
}

it("toggles Frosted workspace from the keyboard, previews the state, and resets it", async () => {
  using _settings = useRealClientSettings();
  await page.viewport(320, 720);
  await using screen = await render(appearancePanel());

  const toggle = screen.getByRole("switch", { name: "Frosted workspace" });
  const preview = () => screen.container.querySelector("[data-frosted-workspace-preview]");
  const pane = () => screen.container.querySelector("[data-frosted-workspace-pane]");
  await expect.element(screen.getByRole("heading", { name: "Frosted workspace" })).toBeVisible();
  expect(screen.container.textContent).not.toContain("100% is fully opaque");
  expect(screen.container.textContent).not.toContain("100% stays fully opaque");
  await expect.element(toggle).not.toBeChecked();
  expect(preview()?.getAttribute("data-frosted-workspace-preview")).toBe("off");
  expect(getComputedStyle(pane()!).backdropFilter).toBe("none");

  const row = screen.container.querySelector<HTMLElement>("#frosted-workspace");
  expect(row).not.toBeNull();
  expect(row!.getBoundingClientRect().width).toBeLessThanOrEqual(320);
  expect(row!.scrollWidth).toBeLessThanOrEqual(row!.clientWidth + 1);
  const titleBox = screen
    .getByRole("heading", { name: "Frosted workspace" })
    .element()
    .getBoundingClientRect();
  const toggleBox = toggle.element().getBoundingClientRect();
  expect(toggleBox.left).toBeGreaterThan(titleBox.left);
  expect(Math.abs(toggleBox.top - titleBox.top)).toBeLessThan(24);

  toggle.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(toggle).toBeChecked();
  expect(preview()?.getAttribute("data-frosted-workspace-preview")).toBe("on");
  expect(getComputedStyle(pane()!).backdropFilter).toContain("blur");
  await vi.waitFor(() => expect(readBrowserClientSettings()?.frostedWorkspace).toBe(true));

  const reset = screen.getByRole("button", { name: "Reset frosted workspace to default" });
  await expect.element(reset).toBeVisible();
  await userEvent.click(reset);
  await expect.element(toggle).not.toBeChecked();
  expect(preview()?.getAttribute("data-frosted-workspace-preview")).toBe("off");
  await vi.waitFor(() => expect(readBrowserClientSettings()?.frostedWorkspace).toBe(false));
  await expect.element(reset).not.toBeInTheDocument();

  const details = screen.getByRole("button", { name: "Frosted workspace details" });
  details.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/100% stays fully opaque/)).toBeVisible();
});

it("toggles Dusk landscape from the keyboard, previews the state, and resets it", async () => {
  using _settings = useRealClientSettings();
  await page.viewport(390, 720);
  await using screen = await render(appearancePanel());

  const toggle = screen.getByRole("switch", { name: "Dusk landscape" });
  const preview = () => screen.container.querySelector("[data-dusk-landscape-preview]");
  const moon = () => screen.container.querySelector("[data-dusk-landscape-moon]");
  await expect.element(screen.getByRole("heading", { name: "Dusk landscape" })).toBeVisible();
  expect(screen.container.textContent).not.toContain("Dotted blue moon landscape");
  expect(screen.container.textContent).not.toContain("Works with glass");
  await expect.element(toggle).not.toBeChecked();
  expect(toggle.element().getAttribute("data-dusk-setting")).toBe("");
  expect(preview()?.getAttribute("data-dusk-landscape-preview")).toBe("off");
  expect(moon()?.getAttribute("opacity")).toBe("0.34");

  const row = screen.container.querySelector<HTMLElement>("#dusk-landscape");
  expect(row).not.toBeNull();
  expect(row!.getBoundingClientRect().width).toBeLessThanOrEqual(390);
  expect(row!.scrollWidth).toBeLessThanOrEqual(row!.clientWidth + 1);
  const titleBox = screen
    .getByRole("heading", { name: "Dusk landscape" })
    .element()
    .getBoundingClientRect();
  const toggleBox = toggle.element().getBoundingClientRect();
  expect(toggleBox.left).toBeGreaterThan(titleBox.left);
  expect(Math.abs(toggleBox.top - titleBox.top)).toBeLessThan(24);

  toggle.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(toggle).toBeChecked();
  expect(preview()?.getAttribute("data-dusk-landscape-preview")).toBe("on");
  expect(moon()?.getAttribute("opacity")).toBe("0.95");
  await vi.waitFor(() => expect(readBrowserClientSettings()?.duskLandscape).toBe(true));

  const reset = screen.getByRole("button", { name: "Reset dusk landscape to default" });
  await expect.element(reset).toBeVisible();
  await userEvent.click(reset);
  await expect.element(toggle).not.toBeChecked();
  expect(preview()?.getAttribute("data-dusk-landscape-preview")).toBe("off");
  await vi.waitFor(() => expect(readBrowserClientSettings()?.duskLandscape).toBe(false));
  await expect.element(reset).not.toBeInTheDocument();

  const details = screen.getByRole("button", { name: "Dusk landscape details" });
  details.element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByText(/Dotted blue moon landscape/)).toBeVisible();
  await expect.element(page.getByText(/Works with glass/)).toBeVisible();
});

it("opens math rendering details from the keyboard", async () => {
  using _settings = useRealClientSettings();
  await page.viewport(320, 720);
  await using screen = await render(appearancePanel());

  const disclosure = screen.getByRole("button", { name: "Render math details" });
  await expect.element(disclosure).toBeVisible();
  expect(screen.container.textContent).not.toContain("Typeset LaTeX math");
  disclosure.element().focus();
  await userEvent.keyboard("{Enter}");

  await expect.element(page.getByText(/Typeset LaTeX math/)).toBeVisible();
  await expect.element(page.getByText(/composer keeps TeX source editable/)).toBeVisible();
});

it("toggles Conversation minimap and resets it to default", async () => {
  using _settings = useRealClientSettings();
  await page.viewport(390, 720);
  await using screen = await render(appearancePanel());

  const toggle = screen.getByRole("switch", { name: "Conversation minimap" });
  await expect.element(screen.getByRole("heading", { name: "Conversation minimap" })).toBeVisible();
  await expect.element(toggle).toBeChecked();

  toggle.element().focus();
  await userEvent.keyboard(" ");
  await expect.element(toggle).not.toBeChecked();
  await vi.waitFor(() => expect(readBrowserClientSettings()?.showTimelineMinimap).toBe(false));

  const reset = screen.getByRole("button", { name: "Reset conversation minimap to default" });
  await expect.element(reset).toBeVisible();
  await userEvent.click(reset);
  await expect.element(toggle).toBeChecked();
  await vi.waitFor(() => expect(readBrowserClientSettings()?.showTimelineMinimap).toBe(true));
  await expect.element(reset).not.toBeInTheDocument();
});
