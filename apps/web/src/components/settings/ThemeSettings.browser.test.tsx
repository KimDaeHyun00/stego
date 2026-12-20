import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { T3_CHAT_THEME, type ThemeDefinition } from "../../themePalette";
import { ThemeLibrary } from "./ThemeSettings";
import { useThemeEditorStore } from "./themeEditorStore";

vi.mock("../../hooks/useEnvironmentTheme", () => ({ useEnvironmentThemeDefinitions: () => [] }));

function renderThemeLibrary({
  setTheme = vi.fn(() => true),
  setAppearanceMode = vi.fn(() => true),
  setThemeHalf = vi.fn(() => true),
  customThemes = [],
}: {
  setTheme?: (theme: string) => boolean;
  setAppearanceMode?: (mode: "system" | "light" | "dark") => boolean;
  setThemeHalf?: (appearance: "light" | "dark", themeId: string | null) => boolean;
  customThemes?: ReadonlyArray<ThemeDefinition>;
} = {}) {
  return {
    setTheme,
    setAppearanceMode,
    setThemeHalf,
    element: (
      <ThemeLibrary
        appearanceMode="system"
        customThemes={customThemes}
        initialAppearance="light"
        isImportOpen={false}
        refreshTheme={() => {}}
        setAppearanceMode={setAppearanceMode}
        setTheme={setTheme}
        setThemeHalf={setThemeHalf}
        theme="system"
        themeHalves={null}
        onImportOpenChange={() => {}}
      />
    ),
  };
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

describe("ThemeLibrary", () => {
  it("previews on focus without saving, then persists only explicit choices", async () => {
    const harness = renderThemeLibrary();
    await using screen = await render(harness.element);

    const useGrove = screen.getByRole("button", { name: "Use Grove theme", exact: true });
    await act(() => (useGrove.element() as HTMLElement).focus());

    const previewState = screen.container.querySelector("[data-theme-preview-state]");
    expect(previewState?.getAttribute("data-theme-preview-state")).toBe("preview");
    expect(harness.setTheme).not.toHaveBeenCalled();
    expect(harness.setThemeHalf).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Use Grove for dark mode only" }));
    expect(harness.setThemeHalf).toHaveBeenCalledWith("dark", "grove");
    expect(harness.setTheme).not.toHaveBeenCalled();

    await userEvent.click(useGrove);
    expect(harness.setTheme).toHaveBeenCalledWith("grove");

    await userEvent.click(screen.getByRole("button", { name: "Use dark mode", exact: true }));
    expect(harness.setAppearanceMode).toHaveBeenCalledWith("dark");
  });

  it("keeps the comparison preview while either hover or focus remains", async () => {
    const harness = renderThemeLibrary();
    await using screen = await render(harness.element);

    const groveRow = screen.container.querySelector<HTMLElement>(
      '[data-theme-library-row="maintainer:grove"]',
    );
    expect(groveRow).not.toBeNull();
    const useGrove = screen.getByRole("button", { name: "Use Grove theme", exact: true });
    const previewState = () =>
      screen.container
        .querySelector("[data-theme-preview-state]")
        ?.getAttribute("data-theme-preview-state");

    await userEvent.hover(groveRow!);
    expect(previewState()).toBe("preview");
    await act(() => (useGrove.element() as HTMLElement).focus());
    await userEvent.unhover(groveRow!);
    expect(previewState()).toBe("preview");
    await act(() => (useGrove.element() as HTMLElement).blur());
    expect(previewState()).toBe("current");
  });

  it("applies a collection variant only after choosing it from the select", async () => {
    const harness = renderThemeLibrary({ customThemes: nebulaThemes });
    await using screen = await render(harness.element);

    const lightVariant = screen.getByRole("combobox", {
      name: "Choose light variant for Nebula",
    });
    await expect.element(lightVariant).toHaveTextContent("Light");
    await expect.element(screen.getByText("Nebula Dark", { exact: true })).toBeVisible();
    expect(harness.setThemeHalf).not.toHaveBeenCalled();

    await userEvent.click(lightVariant);
    expect(harness.setThemeHalf).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("option", { name: /Light High Contrast/ }));

    expect(harness.setThemeHalf).toHaveBeenCalledWith("light", "nebula-light-high-contrast");
    expect(harness.setTheme).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Use Nebula for dark mode only" }));
    expect(harness.setThemeHalf).toHaveBeenLastCalledWith("dark", "nebula-dark");
    expect(harness.setTheme).not.toHaveBeenCalled();
  });

  it("keeps one explicit action for a single-mode theme", async () => {
    const harness = renderThemeLibrary({ customThemes: [nebulaThemes[0]!] });
    await using screen = await render(harness.element);

    await userEvent.click(screen.getByRole("button", { name: "Use Nebula for light mode only" }));

    expect(harness.setThemeHalf).toHaveBeenCalledWith("light", "nebula-light");
    expect(harness.setTheme).not.toHaveBeenCalled();
  });

  it("tabs through primary theme choices before row utility actions", async () => {
    const harness = renderThemeLibrary();
    await using screen = await render(harness.element);

    const useGrove = screen.getByRole("button", { name: "Use Grove theme", exact: true });
    await act(() => (useGrove.element() as HTMLElement).focus());
    await userEvent.tab();
    await expect
      .element(screen.getByRole("button", { name: "Use Grove for light mode only" }))
      .toHaveFocus();
    await userEvent.tab();
    await expect
      .element(screen.getByRole("button", { name: "Use Grove for dark mode only" }))
      .toHaveFocus();
    await userEvent.tab();
    await expect.element(screen.getByRole("button", { name: "Duplicate Grove" })).toHaveFocus();
  });

  it("moves collection row actions to the last picked variant", async () => {
    useThemeEditorStore.getState().closeThemeEditor();
    const harness = renderThemeLibrary({ customThemes: nebulaThemes });
    await using screen = await render(harness.element);

    await userEvent.click(screen.getByRole("button", { name: "Use Nebula for dark mode only" }));
    await userEvent.click(screen.getByRole("button", { name: "Edit Nebula Dark" }));

    expect(useThemeEditorStore.getState().session?.editingThemeId).toBe("nebula-dark");
    useThemeEditorStore.getState().closeThemeEditor();
  });

  it("opens theme library instructions from the keyboard", async () => {
    const harness = renderThemeLibrary();
    await using screen = await render(harness.element);

    const details = screen.getByRole("button", { name: "Themes details" });
    await expect.element(details).toBeVisible();
    expect(screen.container.textContent).not.toContain("Hover or focus to preview");
    details.element().focus();
    await userEvent.keyboard("{Enter}");

    await expect.element(page.getByText(/Hover or focus to preview/)).toBeVisible();
    await expect.element(page.getByText(/Choose Use to save/)).toBeVisible();
  });
});
