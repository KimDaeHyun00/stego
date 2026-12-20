import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { applyThemePalette } from "../../themePalette";
import { MarketplaceCategoryNav } from "./MarketplaceCategoryNav";

const screenshotRoot = import.meta.env.VITE_STEGO_MARKETPLACE_SCREENSHOT_ROOT;

async function captureScreenshot(name: string) {
  if (typeof screenshotRoot === "string" && screenshotRoot.length > 0) {
    await page.screenshot({ path: `${screenshotRoot}/${name}.png` });
  }
}

describe("marketplace category navigation", () => {
  it("keeps all four categories visible in a compact two-column grid", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const root = document.documentElement;
    const previousStyle = root.getAttribute("style");
    const previousThemeId = root.dataset.themeId;
    const wasDark = root.classList.contains("dark");
    try {
      applyThemePalette("system", "dark");
      root.classList.add("dark");
      await page.viewport(390, 700);
      const rendered = render(
        <div className="@container/marketplace min-h-screen w-full bg-background p-3 text-foreground">
          <MarketplaceCategoryNav
            ariaLabel="Marketplace categories"
            category="apps"
            counts={{ apps: 12, agents: 10, skills: 0, installed: 0 }}
            onChange={vi.fn()}
          />
        </div>,
      );
      await using screen = await rendered;

      const nav = screen.getByRole("navigation", { name: "Marketplace categories" });
      await expect.element(nav).toBeVisible();
      const navElement = nav.element();
      const navRect = navElement.getBoundingClientRect();
      expect(
        getComputedStyle(navElement)
          .gridTemplateColumns.split(" ")
          .filter((entry) => entry.length > 0),
      ).toHaveLength(2);
      expect(navElement.scrollWidth).toBeLessThanOrEqual(navElement.clientWidth + 1);

      for (const label of ["Apps", "Agents", "Skills", "Installed"]) {
        const button = screen.getByRole("button", { name: new RegExp(label) });
        await expect.element(button).toBeVisible();
        const rect = button.element().getBoundingClientRect();
        expect(rect.left).toBeGreaterThanOrEqual(navRect.left - 1);
        expect(rect.right).toBeLessThanOrEqual(navRect.right + 1);
        expect(rect.height).toBeGreaterThanOrEqual(44);
      }
      await captureScreenshot("marketplace-categories-390");

      await page.viewport(900, 700);
      expect(
        getComputedStyle(navElement)
          .gridTemplateColumns.split(" ")
          .filter((entry) => entry.length > 0),
      ).toHaveLength(1);
      expect(navElement.getBoundingClientRect().width).toBeLessThanOrEqual(193);
      await expect.element(screen.getByText("12")).toBeVisible();
      await captureScreenshot("marketplace-categories-900");
    } finally {
      await page.viewport(viewport.width, viewport.height);
      if (previousStyle === null) root.removeAttribute("style");
      else root.setAttribute("style", previousStyle);
      if (previousThemeId === undefined) delete root.dataset.themeId;
      else root.dataset.themeId = previousThemeId;
      root.classList.toggle("dark", wasDark);
    }
  });
});
