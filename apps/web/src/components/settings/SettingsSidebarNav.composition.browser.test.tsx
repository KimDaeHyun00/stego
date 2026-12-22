import type { EnvironmentIdentificationMode } from "@stego-dev/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SettingsSidebarNav } from "./SettingsSidebarNav";
import { settingsNavGroups, type SettingsSearchItem } from "./settingsSearch";

const THEME_ITEM: SettingsSearchItem = { id: "theme", title: "Theme", to: "/settings/appearance" };
const settingsSearch = vi.hoisted(
  (): {
    items: ReadonlyArray<SettingsSearchItem>;
    identificationMode: EnvironmentIdentificationMode;
  } => ({
    items: [],
    identificationMode: "artwork",
  }),
);

function setup(
  items: ReadonlyArray<SettingsSearchItem> = [THEME_ITEM],
  identificationMode: EnvironmentIdentificationMode = "artwork",
) {
  settingsSearch.items = items;
  settingsSearch.identificationMode = identificationMode;
}

vi.mock("./useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => settingsSearch.items,
  useHasSecretProvidersEnvironment: () => true,
  useHasMcpGatewayEnvironment: () => true,
}));
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useEnvironmentIdentificationMode: () => settingsSearch.identificationMode,
}));
vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

it("ignores composing keys in the search", async () => {
  await page.viewport(1024, 700);
  setup();
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
  const search = page.getByRole("combobox", { name: "Search settings" });
  const strip = screen.container.querySelector<HTMLElement>('[data-stego-horizon="strip"]');
  expect(strip).not.toBeNull();
  expect(Math.abs(strip!.getBoundingClientRect().height - 52)).toBeLessThanOrEqual(1);
  await search.fill("theme");
  await expect.element(page.getByRole("option", { name: /Theme/ })).toBeVisible();

  for (const composition of [
    { key: "Enter", isComposing: true, keyCode: 13 },
    { key: "Enter", isComposing: false, keyCode: 229 },
    { key: "Escape", isComposing: true, keyCode: 27 },
    { key: "Escape", isComposing: false, keyCode: 229 },
    { key: "ArrowDown", isComposing: true, keyCode: 40 },
    { key: "ArrowUp", isComposing: true, keyCode: 38 },
  ]) {
    const event = new KeyboardEvent("keydown", { ...composition, bubbles: true, cancelable: true });
    await act(() => search.element().dispatchEvent(event));
    expect(event.defaultPrevented, JSON.stringify(composition)).toBe(false);
    expect(screen.router?.state.location.pathname).toBe("/settings/general");
    await expect.element(search).toHaveValue("theme");
  }

  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/appearance"),
  );
});

it("omits the wide navigation strip when artwork is disabled", async () => {
  await page.viewport(1024, 700);
  setup([], "none");
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" />
    </SidebarProvider>,
    { router: "/settings/general" },
  );

  expect(screen.container.querySelector('[data-stego-horizon="strip"]')).toBeNull();
  await expect.element(screen.getByRole("combobox", { name: "Search settings" })).toBeVisible();
});

it("reveals the active advanced section without forcing it open", async () => {
  await page.viewport(1024, 700);
  setup([]);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/labs" />
    </SidebarProvider>,
    { router: "/settings/labs" },
  );
  const labs = screen.getByRole("button", { name: "Labs" });
  await expect.element(labs).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Advanced" }));
  await expect.element(labs).not.toBeInTheDocument();
});

it("keeps Korean settings navigation discoverable at narrow widths", async () => {
  await page.viewport(320, 700);
  setup([]);
  const narrowContainer = document.createElement("div");
  narrowContainer.className = "flex h-screen w-screen flex-col overflow-hidden";
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <div className="flex min-h-0 w-full min-w-0 flex-1 flex-col">
        <SettingsSidebarNav pathname="/settings/general" />
      </div>
    </SidebarProvider>,
    { container: narrowContainer, router: "/settings/general", locale: "ko" },
  );
  const search = screen.getByRole("combobox", { name: "설정 검색" });
  await expect.element(search).toBeVisible();
  const sectionsToggle = screen.getByRole("button", { name: "설정 섹션" });
  expect(screen.container.querySelector('[data-stego-horizon="strip"]')).toBeNull();
  const nav = screen.container.querySelector("nav");
  const navBounds = nav?.getBoundingClientRect();
  const toggleBounds = (sectionsToggle.element() as HTMLElement).getBoundingClientRect();
  expect(nav?.scrollWidth).toBeLessThanOrEqual((nav?.clientWidth ?? 0) + 1);
  expect(navBounds?.left ?? 0).toBeGreaterThanOrEqual(-1);
  expect(navBounds?.right ?? 0).toBeLessThanOrEqual(window.innerWidth + 1);
  expect(toggleBounds.right).toBeLessThanOrEqual((navBounds?.right ?? 0) + 1);

  await userEvent.keyboard("/");
  expect(document.activeElement).toBe(search.element());

  await userEvent.click(screen.getByRole("button", { name: "설정 섹션" }));
  const general = screen.getByRole("button", { name: "일반" });
  await expect.element(general).toBeVisible();
  expect(screen.container.querySelector("[data-settings-section='/settings/labs']")).toBeNull();

  await act(() => (general.element() as HTMLElement).focus());
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "모양" }).element());

  await userEvent.click(screen.getByRole("button", { name: "고급" }));
  await expect.element(screen.getByRole("button", { name: "실험 기능" })).toBeVisible();
  const sectionButtons = Array.from(
    screen.container.querySelectorAll<HTMLElement>("[data-settings-section]"),
  );
  expect(sectionButtons.length).toBeGreaterThan(0);
  const expectedPaths = settingsNavGroups(true, true)
    .flatMap((group) => group.paths)
    .sort();
  const actualPaths = sectionButtons.map((button) => button.dataset.settingsSection).sort();
  expect(actualPaths).toEqual(expectedPaths);
  for (const button of sectionButtons) {
    expect(button.scrollWidth, button.textContent ?? undefined).toBeLessThanOrEqual(
      button.clientWidth + 1,
    );
    const label = button.querySelector<HTMLElement>("span:last-child");
    expect(label?.scrollWidth, button.textContent ?? undefined).toBeLessThanOrEqual(
      (label?.clientWidth ?? 0) + 1,
    );
  }

  await search.fill("없는 설정");
  await expect.element(screen.getByText("일치하는 설정이 없습니다")).toBeVisible();
  await userEvent.click(screen.getByText("모든 탐색 항목 표시"));
  await expect.element(search).toHaveValue("");
  expect(document.activeElement).toBe(search.element());
  await expect.element(screen.getByRole("button", { name: "일반" })).toBeVisible();
});

it("renders AI Provider Accounts with an Optional badge above Providers", async () => {
  await page.viewport(1024, 700);
  setup([]);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/accounts" />
    </SidebarProvider>,
    { router: "/settings/accounts" },
  );

  const accountsButton = screen.container.querySelector<HTMLElement>(
    "[data-settings-section='/settings/accounts']",
  );
  const providersButton = screen.container.querySelector<HTMLElement>(
    "[data-settings-section='/settings/providers']",
  );
  expect(accountsButton).not.toBeNull();
  expect(providersButton).not.toBeNull();
  expect(accountsButton?.textContent).toContain("AI Provider Accounts");
  expect(accountsButton?.textContent).toContain("Optional");
  expect(accountsButton?.getAttribute("aria-current")).toBe("page");
  expect(
    Boolean(
      accountsButton &&
      providersButton &&
      (accountsButton.compareDocumentPosition(providersButton) &
        Node.DOCUMENT_POSITION_FOLLOWING) !==
        0,
    ),
  ).toBe(true);
  expect(accountsButton!.scrollWidth).toBeLessThanOrEqual(accountsButton!.clientWidth + 1);
});
