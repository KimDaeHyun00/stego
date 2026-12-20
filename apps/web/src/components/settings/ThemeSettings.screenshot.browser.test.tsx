import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import { applyThemePalette, T3_CHAT_THEME, type ThemeDefinition } from "../../themePalette";
import { ThemeLibrary } from "./ThemeSettings";

vi.mock("../../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));

const captureReviewScreenshots = Boolean(import.meta.env.VITE_STEGO_THEME_SCREENSHOTS);
const screenshotRoot = "__screenshots__";

async function captureScreenshot(name: string) {
  if (captureReviewScreenshots) await page.screenshot({ path: `${screenshotRoot}/${name}.png` });
}
const nebulaCollection = { id: "nebula", label: "Nebula" } as const;
const nebulaThemes: ReadonlyArray<ThemeDefinition> = [
  {
    id: "nebula-light",
    label: "Nebula Light",
    appearance: "light",
    colors: T3_CHAT_THEME.colors,
    collection: nebulaCollection,
  },
  {
    id: "nebula-light-high-contrast",
    label: "Nebula Light High Contrast",
    appearance: "light",
    colors: T3_CHAT_THEME.colors,
    collection: nebulaCollection,
  },
  {
    id: "nebula-dark",
    label: "Nebula Dark",
    appearance: "dark",
    colors: T3_CHAT_THEME.variants?.dark ?? T3_CHAT_THEME.colors,
    collection: nebulaCollection,
  },
];

function library(appearanceMode: "system" | "light" | "dark" = "system") {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <div className="mx-auto max-w-3xl p-4">
        <ThemeLibrary
          appearanceMode={appearanceMode}
          customThemes={nebulaThemes}
          initialAppearance="light"
          isImportOpen={false}
          refreshTheme={() => {}}
          setAppearanceMode={() => true}
          setTheme={() => true}
          setThemeHalf={() => true}
          theme="system"
          themeHalves={null}
          onImportOpenChange={() => {}}
        />
      </div>
    </div>
  );
}

it("keeps the visual theme library responsive and reviewable", async () => {
  await page.viewport(1180, 1700);
  await using screen = await render(library());
  await expect.element(screen.getByRole("button", { name: "Use Grove theme" })).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  await captureScreenshot("theme-library-1180-light");

  const useGrove = screen.getByRole("button", { name: "Use Grove theme", exact: true });
  await act(() => (useGrove.element() as HTMLElement).focus());
  await expect.element(screen.getByText("Preview", { exact: true })).toBeVisible();
  await captureScreenshot("theme-library-1180-preview");
  await act(() => (useGrove.element() as HTMLElement).blur());
  await expect.element(screen.getByText("Current", { exact: true })).toBeVisible();

  const root = document.documentElement;
  const previousStyle = root.getAttribute("style");
  const previousThemeId = root.dataset.themeId;
  const wasDark = root.classList.contains("dark");
  try {
    applyThemePalette("system", "dark");
    root.classList.add("dark");
    await captureScreenshot("theme-library-1180-dark-ui");
    await act(() => (useGrove.element() as HTMLElement).focus());
    await expect.element(screen.getByText("Preview", { exact: true })).toBeVisible();
    await captureScreenshot("theme-library-1180-dark-preview");
  } finally {
    if (previousStyle === null) root.removeAttribute("style");
    else root.setAttribute("style", previousStyle);
    if (previousThemeId === undefined) delete root.dataset.themeId;
    else root.dataset.themeId = previousThemeId;
    root.classList.toggle("dark", wasDark);
  }
  await screen.unmount();

  await page.viewport(390, 2350);
  await using narrowScreen = await render(library(), { locale: "ko" });
  await expect.element(narrowScreen.getByText("Grove", { exact: true })).toBeVisible();
  expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
  const grovePreview = document.querySelector(
    '[data-theme-library-row="maintainer:grove"] [data-theme-wireframe]',
  );
  expect(grovePreview?.getBoundingClientRect().width).toBeGreaterThan(300);
  for (const row of document.querySelectorAll("[data-theme-library-row]")) {
    expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
  }
  await captureScreenshot("theme-library-390-ko");
});
