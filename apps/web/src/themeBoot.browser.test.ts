import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import {
  STEGO_DARK_THEME_COLORS,
  STEGO_LIGHT_THEME_COLORS,
  type ThemeAppearance,
  type ThemeColorRole,
} from "@stego-dev/shared/themePalettes";

import "~/index.css";

vi.mock(import("./state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return { ...actual, themeServerEnvironmentThemesAtom: Atom.make([]) } as never;
});
vi.mock(import("./state/primaryEnvironment"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return { ...actual, localEnvironmentIdAtom: Atom.make(null) } as never;
});

import { applyThemePalette, themeColorToHex } from "./themePalette";

const captureReviewScreenshots = Boolean(import.meta.env.VITE_STEGO_BOOT_SCREENSHOTS);
const screenshotRoot = "__screenshots__";

const STATIC_TOKEN_ROLES: ReadonlyArray<readonly [string, ThemeColorRole]> = [
  ["--background", "canvas"],
  ["--app-chrome-background", "chrome"],
  ["--toolbar-background", "toolbar"],
  ["--toolbar-foreground", "toolbarForeground"],
  ["--toolbar-border", "toolbarBorder"],
  ["--toolbar-control", "toolbarControl"],
  ["--toolbar-control-foreground", "toolbarControlForeground"],
  ["--toolbar-control-hover", "toolbarControlHover"],
  ["--surface-raised", "surfaceRaised"],
  ["--foreground", "text"],
  ["--card", "surface"],
  ["--card-foreground", "text"],
  ["--popover", "surfaceOverlay"],
  ["--popover-foreground", "text"],
  ["--primary", "accent"],
  ["--primary-foreground", "accentForeground"],
  ["--secondary", "secondary"],
  ["--secondary-foreground", "secondaryForeground"],
  ["--muted", "muted"],
  ["--muted-foreground", "mutedForeground"],
  ["--placeholder", "placeholder"],
  ["--secondary-label", "secondaryLabel"],
  ["--icon-muted", "iconMuted"],
  ["--message-surface", "messageSurface"],
  ["--message-foreground", "messageForeground"],
  ["--message-action", "messageAction"],
  ["--message-action-foreground", "messageActionForeground"],
  ["--message-action-hover", "messageActionHover"],
  ["--accent", "accentSurface"],
  ["--accent-foreground", "accentSurfaceForeground"],
  ["--error", "error"],
  ["--error-foreground", "errorForeground"],
  ["--tool-error-icon", "errorForeground"],
  ["--error-surface", "errorSurface"],
  ["--destructive", "error"],
  ["--destructive-foreground", "errorForeground"],
  ["--border", "border"],
  ["--input", "input"],
  ["--ring", "focus"],
  ["--warning", "warning"],
  ["--warning-foreground", "warningForeground"],
  ["--warning-surface", "warningSurface"],
  ["--update", "update"],
  ["--update-foreground", "updateForeground"],
  ["--sidebar", "sidebar"],
  ["--sidebar-foreground", "sidebarForeground"],
  ["--sidebar-muted-foreground", "sidebarMutedForeground"],
  ["--sidebar-control-surface", "sidebarControlSurface"],
  ["--sidebar-row-hover", "sidebarRowHover"],
  ["--sidebar-row-active", "sidebarRowActive"],
  ["--sidebar-row-selected", "sidebarRowSelected"],
  ["--sidebar-border", "sidebarBorder"],
  ["--sidebar-stage-fade", "sidebar"],
  ["--code-background", "codeBackground"],
  ["--code-foreground", "codeForeground"],
  ["--terminal-background", "terminalBackground"],
  ["--terminal-foreground", "terminalForeground"],
  ["--terminal-cursor", "terminalCursor"],
  ["--terminal-selection-background", "terminalSelection"],
];

function themeHex(value: string): string {
  const hex = themeColorToHex(value);
  if (!hex) throw new Error(`Expected a theme color, got ${value}`);
  return hex;
}

const SIDEBAR_TOKEN_ROLES: ReadonlyArray<readonly [string, ThemeColorRole]> = [
  ["--background", "canvas"],
  ["--foreground", "text"],
  ["--card", "surface"],
  ["--card-foreground", "text"],
  ["--accent", "accentSurface"],
  ["--accent-foreground", "accentSurfaceForeground"],
  ["--muted", "muted"],
  ["--muted-foreground", "mutedForeground"],
  ["--border", "border"],
  ["--input", "input"],
  ["--sidebar", "sidebar"],
  ["--sidebar-foreground", "sidebarForeground"],
  ["--sidebar-muted-foreground", "sidebarMutedForeground"],
  ["--sidebar-control-surface", "sidebarControlSurface"],
  ["--sidebar-row-hover", "sidebarRowHover"],
  ["--sidebar-row-active", "sidebarRowActive"],
  ["--sidebar-row-selected", "sidebarRowSelected"],
  ["--sidebar-border", "sidebarBorder"],
  ["--sidebar-stage-fade", "sidebar"],
  ["--secondary-label", "secondaryLabel"],
];

function computedTokenHex(token: string, parent: HTMLElement = document.body): string {
  const probe = document.createElement("div");
  probe.style.backgroundColor = `var(${token})`;
  parent.append(probe);
  try {
    const color = getComputedStyle(probe).backgroundColor;
    const hex = themeColorToHex(color);
    // An unset token leaves the probe transparent, which is also how a missing color reads.
    if (!hex || (hex.length === 9 && hex.endsWith("00"))) {
      throw new Error(`Expected ${token} to resolve to a color, got ${color}`);
    }
    return hex;
  } finally {
    probe.remove();
  }
}

async function withRootState(callback: () => void | Promise<void>) {
  const root = document.documentElement;
  const previousThemeId = root.dataset.themeId;
  const previousStyle = root.getAttribute("style");
  const wasDark = root.classList.contains("dark");
  try {
    await callback();
  } finally {
    if (previousThemeId === undefined) delete root.dataset.themeId;
    else root.dataset.themeId = previousThemeId;
    if (previousStyle === null) root.removeAttribute("style");
    else root.setAttribute("style", previousStyle);
    root.classList.toggle("dark", wasDark);
  }
}

function tokenBoard(): HTMLElement {
  const board = document.createElement("main");
  board.style.cssText =
    "box-sizing:border-box;display:grid;grid-template-columns:minmax(180px,240px) 1fr;width:100vw;min-height:100vh;background:var(--background);color:var(--foreground);font-family:var(--font-sans);";

  const sidebar = document.createElement("aside");
  sidebar.style.cssText =
    "box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:16px 8px;background:var(--sidebar);border-right:1px solid var(--sidebar-border);";
  for (const [label, token] of [
    ["Hover row", "--sidebar-row-hover"],
    ["Active row", "--sidebar-row-active"],
    ["Selected row", "--sidebar-row-selected"],
  ] as const) {
    const row = document.createElement("div");
    row.textContent = label;
    row.style.cssText = `border-radius:8px;padding:8px 10px;background:var(${token});color:var(--sidebar-foreground);font-size:13px;line-height:20px;`;
    sidebar.append(row);
  }

  const content = document.createElement("section");
  content.style.cssText =
    "box-sizing:border-box;display:flex;flex-direction:column;gap:16px;padding:24px;";
  const card = document.createElement("div");
  card.style.cssText =
    "display:flex;flex-direction:column;gap:12px;max-width:420px;padding:16px;border:1px solid var(--border);border-radius:8px;background:var(--card);";
  const title = document.createElement("strong");
  title.textContent = "Standard theme tokens";
  title.style.cssText = "font-size:14px;line-height:20px;";
  const message = document.createElement("div");
  message.textContent = "A user message keeps its quiet neutral surface.";
  message.style.cssText =
    "border-radius:8px;padding:8px 12px;background:var(--message-surface);color:var(--message-foreground);font-size:13px;line-height:20px;";
  const action = document.createElement("button");
  action.type = "button";
  action.textContent = "Action";
  action.style.cssText =
    "align-self:flex-start;border:0;border-radius:8px;padding:8px 12px;background:var(--message-action);color:var(--message-action-foreground);font:inherit;font-size:13px;line-height:20px;";
  card.append(title, message, action);
  content.append(card);
  board.append(sidebar, content);
  return board;
}

async function captureScreenshot(name: string) {
  if (captureReviewScreenshots) await page.screenshot({ path: `${screenshotRoot}/${name}.png` });
}

it("resolves static light and dark fallback tokens to the standard runtime palette", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const palette = appearance === "light" ? STEGO_LIGHT_THEME_COLORS : STEGO_DARK_THEME_COLORS;
    await withRootState(() => {
      delete document.documentElement.dataset.themeId;
      document.documentElement.classList.toggle("dark", appearance === "dark");

      expect(getComputedStyle(document.documentElement).colorScheme).toBe(appearance);
      for (const [token, role] of STATIC_TOKEN_ROLES) {
        expect(computedTokenHex(token), `${appearance} ${token}`).toBe(themeHex(palette[role]));
      }
    });
  }
});

it("resolves sidebar-scoped fallback tokens to the standard runtime palette", async () => {
  for (const appearance of ["light", "dark"] as const) {
    const palette = appearance === "light" ? STEGO_LIGHT_THEME_COLORS : STEGO_DARK_THEME_COLORS;
    await withRootState(() => {
      delete document.documentElement.dataset.themeId;
      document.documentElement.classList.toggle("dark", appearance === "dark");
      const sidebarScope = document.createElement("div");
      sidebarScope.dataset.appSidebar = "";
      document.body.append(sidebarScope);
      try {
        for (const [token, role] of SIDEBAR_TOKEN_ROLES) {
          expect(computedTokenHex(token, sidebarScope), `${appearance} ${token}`).toBe(
            themeHex(palette[role]),
          );
        }
      } finally {
        sidebarScope.remove();
      }
    });
  }
});

it("does not shift semantic token colors when the standard runtime palette applies", async () => {
  for (const appearance of ["light", "dark"] as const) {
    await withRootState(() => {
      const root = document.documentElement;
      delete root.dataset.themeId;
      root.classList.toggle("dark", appearance === "dark");
      const sidebarScope = document.createElement("div");
      sidebarScope.dataset.appSidebar = "";
      document.body.append(sidebarScope);
      try {
        const staticColors = new Map(
          STATIC_TOKEN_ROLES.map(([token]) => [token, computedTokenHex(token)]),
        );
        const staticSidebarColors = new Map(
          SIDEBAR_TOKEN_ROLES.map(([token]) => [token, computedTokenHex(token, sidebarScope)]),
        );

        applyThemePalette("system", appearance);

        for (const [token, staticColor] of staticColors) {
          expect(computedTokenHex(token), `${appearance} ${token}`).toBe(staticColor);
        }
        for (const [token, staticColor] of staticSidebarColors) {
          expect(computedTokenHex(token, sidebarScope), `${appearance} sidebar ${token}`).toBe(
            staticColor,
          );
        }
      } finally {
        sidebarScope.remove();
      }
    });
  }
});

it("keeps runtime theme variables ahead of the static dark fallback", async () => {
  await withRootState(() => {
    const root = document.documentElement;
    root.classList.add("dark");
    root.dataset.themeId = "custom";
    root.style.setProperty("--app-theme-canvas", "#102030");
    root.style.setProperty("--app-theme-message-action", "#405060");
    root.style.setProperty("--app-theme-sidebar-row-selected", "#708090");
    const sidebarScope = document.createElement("div");
    sidebarScope.dataset.appSidebar = "";
    document.body.append(sidebarScope);

    try {
      expect(computedTokenHex("--background", sidebarScope)).toBe("#102030");
      expect(computedTokenHex("--primary", sidebarScope)).toBe("#405060");
      expect(computedTokenHex("--sidebar-row-selected", sidebarScope)).toBe("#708090");
    } finally {
      sidebarScope.remove();
    }
  });
});

it("composes the standard light and dark surfaces without horizontal overflow", async () => {
  await page.viewport(760, 520);
  for (const appearance of ["light", "dark"] as const satisfies readonly ThemeAppearance[]) {
    const board = tokenBoard();
    try {
      await withRootState(async () => {
        delete document.documentElement.dataset.themeId;
        document.documentElement.classList.toggle("dark", appearance === "dark");
        document.body.append(board);

        expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
        await captureScreenshot(`boot-tokens-${appearance}`);
      });
    } finally {
      board.remove();
    }
  }
});
