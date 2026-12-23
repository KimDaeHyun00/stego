import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { MarketplaceCategoryNav } from "./MarketplaceCategoryNav";

const screenshotRoot = import.meta.env.VITE_STEGO_MARKETPLACE_SCREENSHOT_ROOT;

async function captureScreenshot(name: string) {
  if (typeof screenshotRoot === "string" && screenshotRoot.length > 0) {
    await page.screenshot({ path: `${screenshotRoot}/${name}.png` });
  }
}

describe("marketplace category navigation", () => {
  it("keeps all four categories readable and easy to tap in one row", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    try {
      await page.viewport(390, 700);
      const onChange = vi.fn();
      await using screen = await render(
        <div className="@container/marketplace min-h-screen w-full bg-background p-3 text-foreground">
          <MarketplaceCategoryNav
            ariaLabel="Marketplace categories"
            idPrefix="marketplace"
            category="apps"
            counts={{ apps: 12, agents: 10, skills: 0, installed: 3 }}
            onChange={onChange}
          />
        </div>,
      );

      const tabs = screen.getByRole("tablist", { name: "Marketplace categories" });
      await expect.element(tabs).toBeVisible();
      const row = tabs.element().getBoundingClientRect();
      for (const label of ["Apps", "Agents", "Skills", "Installed"]) {
        const tab = tabs.getByRole("tab", { name: label });
        await expect.element(tab).toBeVisible();
        const rect = tab.element().getBoundingClientRect();
        expect(rect.left).toBeGreaterThanOrEqual(row.left - 1);
        expect(rect.right).toBeLessThanOrEqual(row.right + 1);
        expect(rect.height).toBeGreaterThanOrEqual(44);
        const words = tab.getByText(label).element();
        expect(words.scrollWidth).toBeLessThanOrEqual(words.clientWidth);
      }
      await captureScreenshot("marketplace-categories-390");

      await userEvent.click(tabs.getByRole("tab", { name: "Agents" }));
      expect(onChange).toHaveBeenCalledExactlyOnceWith("agents");

      await page.viewport(900, 700);
      await expect.element(tabs.getByText("12")).toBeVisible();
      await captureScreenshot("marketplace-categories-900");
    } finally {
      await page.viewport(viewport.width, viewport.height);
    }
  });
});
