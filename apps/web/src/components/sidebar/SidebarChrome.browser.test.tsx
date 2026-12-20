import type { EnvironmentIdentificationMode } from "@stego-dev/contracts";
import { useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { applyThemePalette } from "../../themePalette";
import { SidebarProvider } from "../ui/sidebar";
import { GlobalNavigationRail } from "./GlobalNavigationRail";
import { SidebarChromeHeader } from "./SidebarChrome";
import { SidebarThreadHeader } from "./SidebarThreadHeader";

const mocks = vi.hoisted(() => ({
  mode: "artwork" as EnvironmentIdentificationMode,
}));

vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useEnvironmentIdentificationMode: () => mocks.mode,
}));
vi.mock("../SidebarStageBackdrop", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../SidebarStageBackdrop")>()),
  useEnvironmentStageLabel: () => "dev",
}));
vi.mock("../usage/UsageRail", () => ({ UsageRail: () => null }));
vi.mock("./SidebarHostPressureWarning", () => ({ SidebarHostPressureWarning: () => null }));
vi.mock("./SidebarProviderUpdatePill", () => ({ SidebarProviderUpdatePill: () => null }));
vi.mock("./SidebarThreadUndoNotice", () => ({ SidebarThreadUndoNotice: () => null }));
vi.mock("./SidebarUpdatePill", () => ({
  SidebarUpdateArchitectureWarning: () => null,
  SidebarUpdatePill: () => null,
}));

const captureReviewScreenshots = Boolean(import.meta.env.VITE_STEGO_CHROME_SCREENSHOTS);

function setup(mode: EnvironmentIdentificationMode = "artwork") {
  mocks.mode = mode;
}

async function desktopViewport() {
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await page.viewport(1280, 800);
  return {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
}

async function captureScreenshot(name: string) {
  if (captureReviewScreenshots) await page.screenshot({ path: `__review__/${name}.png` });
}

function ChromeHarness() {
  const searchInputRef = useRef<HTMLInputElement>(null);
  return (
    <SidebarProvider defaultOpen>
      <div
        className="flex h-dvh w-screen overflow-hidden bg-sidebar text-sidebar-foreground"
        data-chrome-harness=""
      >
        <GlobalNavigationRail botSection="bots" tasksAvailable onBotSectionChange={() => {}} />
        <div className="flex min-w-0 flex-1 flex-col" data-app-sidebar="">
          <SidebarChromeHeader isElectron={false} />
          <div className="p-2">
            <SidebarThreadHeader
              hasProjects={false}
              projectScope={null}
              onNewThread={() => {}}
              newThreadDisabled={false}
              newThreadShortcutLabel={null}
              newThreadInProjectShortcutLabel={null}
              showNewThreadInProjectHint={false}
              searchInputRef={searchInputRef}
              searchQuery=""
              onSearchQueryChange={() => {}}
              onSearchKeyDown={() => {}}
              isSearching={false}
              searchResultCount={0}
              activeSearchResultIndex={0}
              onClearSearch={() => {}}
            />
          </div>
        </div>
      </div>
    </SidebarProvider>
  );
}

describe("SidebarChromeHeader", () => {
  it("uses clean Stego branding by default while keeping the area and history controls", async () => {
    setup("artwork");
    await using _viewport = await desktopViewport();
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SidebarChromeHeader isElectron />
      </SidebarProvider>,
      { router: "/bots" },
    );

    await expect.element(screen.getByRole("link", { name: "Stego home" })).toBeVisible();
    const brand = screen.container.querySelector<HTMLAnchorElement>('a[aria-label="Stego home"]');
    expect(brand).not.toBeNull();
    expect(brand!.textContent).toContain("Stego");
    expect(brand!.querySelector("svg")).toBeNull();
    await expect.element(screen.getByText("Bots", { exact: true })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Go back" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Go forward" })).toBeVisible();
    const strip = screen.container.querySelector<HTMLElement>('[data-stego-horizon="strip"]');
    expect(strip).not.toBeNull();
    expect(Math.abs(strip!.getBoundingClientRect().height - 52)).toBeLessThanOrEqual(1);
    expect(screen.container.querySelector("[data-stage-art]")).toBeNull();
  });

  it("keeps explicitly selected channel artwork", async () => {
    setup("dev-artwork");
    await using _viewport = await desktopViewport();
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SidebarChromeHeader isElectron={false} />
      </SidebarProvider>,
    );

    await expect.element(screen.getByText("Code", { exact: true })).toBeVisible();
    expect(screen.container.querySelector('[data-stage-art="blueprint"]')).not.toBeNull();
    expect(screen.container.querySelector('[data-stego-horizon="strip"]')).toBeNull();
  });

  it("hides the default horizon for pill and disabled identification", async () => {
    setup("pill");
    await using _viewport = await desktopViewport();
    await using screen = await render(
      <SidebarProvider defaultOpen>
        <SidebarChromeHeader key="pill" isElectron={false} />
      </SidebarProvider>,
    );

    expect(screen.container.querySelector('[data-stego-horizon="strip"]')).toBeNull();
    await expect.element(screen.getByText("Dev", { exact: true })).toBeVisible();

    setup("none");
    await screen.rerender(
      <SidebarProvider defaultOpen>
        <SidebarChromeHeader key="none" isElectron={false} />
      </SidebarProvider>,
    );

    expect(screen.container.querySelector('[data-stego-horizon="strip"]')).toBeNull();
    expect(screen.container.querySelector("[data-environment-identification='pill']")).toBeNull();
  });
});

describe("GlobalNavigationRail", () => {
  it("places the agent inbox directly above Code and keeps it reachable with no work", async () => {
    setup();
    await using _viewport = await desktopViewport();
    await using screen = await render(
      <SidebarProvider defaultOpen={false}>
        <GlobalNavigationRail botSection="bots" tasksAvailable onBotSectionChange={() => {}} />
      </SidebarProvider>,
    );

    const rail = screen.container.querySelector<HTMLElement>("[data-global-navigation-rail]");
    expect(rail).not.toBeNull();
    const inbox = rail!.querySelector<HTMLElement>("[data-agent-inbox-trigger]");
    const code = screen.getByRole("button", { name: "Code", exact: true }).element();
    expect(inbox).not.toBeNull();
    expect(inbox!.nextElementSibling).toBe(code);

    await userEvent.click(screen.getByRole("button", { name: "Agent inbox", exact: true }));
    await expect
      .element(page.getByText("Nothing needs you right now.", { exact: true }))
      .toBeVisible();
  });

  it("marks the active bot section and preserves bot context when returning to Bots", async () => {
    setup();
    await using _viewport = await desktopViewport();
    const onBotSectionChange = vi.fn();
    await using screen = await render(
      <SidebarProvider defaultOpen={false}>
        <GlobalNavigationRail
          botSection="tasks"
          tasksAvailable
          onBotSectionChange={onBotSectionChange}
        />
      </SidebarProvider>,
      {
        router:
          "/bots?environment=env-one&bot=bot-one&task=task-one&panel=work&create=true&settings=true",
      },
    );

    await expect
      .element(screen.getByRole("button", { name: "Tasks" }))
      .toHaveAttribute("aria-current", "page");
    await expect
      .element(screen.getByRole("button", { name: "Bots" }))
      .not.toHaveAttribute("aria-current", "page");

    await userEvent.click(screen.getByRole("button", { name: "Bots" }));

    expect(onBotSectionChange).toHaveBeenCalledWith("bots");
    await vi.waitFor(() =>
      expect(screen.router?.state.location.search).toEqual({
        environment: "env-one",
        bot: "bot-one",
        task: "task-one",
        create: true,
        settings: true,
      }),
    );
  });

  it("keeps utility destinations reachable from the rail", async () => {
    setup();
    await using _viewport = await desktopViewport();
    await using screen = await render(
      <SidebarProvider defaultOpen={false}>
        <GlobalNavigationRail
          botSection="bots"
          tasksAvailable={false}
          onBotSectionChange={() => {}}
        />
      </SidebarProvider>,
    );

    await userEvent.click(screen.getByRole("button", { name: "Usage" }));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/usage"));
    await expect
      .element(screen.getByRole("button", { name: "Usage" }))
      .toHaveAttribute("aria-current", "page");

    await userEvent.click(screen.getByRole("button", { name: "Marketplace" }));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/marketplace"));
    await expect
      .element(screen.getByRole("button", { name: "Marketplace" }))
      .toHaveAttribute("aria-current", "page");

    await userEvent.click(screen.getByRole("button", { name: "Settings" }));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/settings"));
    await expect
      .element(screen.getByRole("button", { name: "Settings" }))
      .toHaveAttribute("aria-current", "page");

    await userEvent.click(screen.getByRole("button", { name: "Code" }));
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/"));
    await expect
      .element(screen.getByRole("button", { name: "Code" }))
      .toHaveAttribute("aria-current", "page");
  });

  it("keeps the compact chrome usable in narrow Korean and captures review evidence", async () => {
    setup();
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 700);
    try {
      await using screen = await render(<ChromeHarness />, { locale: "ko" });

      await expect.element(screen.getByText("Stego", { exact: true })).toBeVisible();
      const rail = screen.container.querySelector<HTMLElement>("[data-global-navigation-rail]");
      expect(rail).not.toBeNull();
      expect(Math.round(rail!.getBoundingClientRect().width)).toBe(48);
      const activeRailButton = rail!.querySelector<HTMLElement>('[aria-current="page"]');
      expect(activeRailButton).not.toBeNull();
      expect(getComputedStyle(activeRailButton!).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(getComputedStyle(activeRailButton!).color).toBe(getComputedStyle(rail!).color);
      const search = screen.container.querySelector('input[type="search"]');
      expect(search).not.toBeNull();
      const chrome = screen.container.querySelector<HTMLElement>("[data-chrome-harness]");
      expect(chrome).not.toBeNull();
      const lightBackground = getComputedStyle(chrome!).backgroundColor;
      await captureScreenshot("chrome-390-ko");
      const root = document.documentElement;
      const previousStyle = root.getAttribute("style");
      const previousThemeId = root.dataset.themeId;
      const wasDark = root.classList.contains("dark");
      try {
        applyThemePalette("system", "dark");
        root.classList.add("dark");
        await vi.waitFor(() =>
          expect(getComputedStyle(chrome!).backgroundColor).not.toBe(lightBackground),
        );
        await vi.waitFor(() =>
          expect(getComputedStyle(activeRailButton!).color).toBe(getComputedStyle(rail!).color),
        );
        await captureScreenshot("chrome-390-ko-dark");
      } finally {
        if (previousStyle === null) root.removeAttribute("style");
        else root.setAttribute("style", previousStyle);
        if (previousThemeId === undefined) delete root.dataset.themeId;
        else root.dataset.themeId = previousThemeId;
        root.classList.toggle("dark", wasDark);
      }
    } finally {
      await page.viewport(viewport.width, viewport.height);
    }
  });
});
