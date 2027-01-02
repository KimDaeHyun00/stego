import { page, userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../test/render";
import { SidebarFooter, SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./ui/sidebar";
import { __setClientSettingsForTests } from "../hooks/useSettings";

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@stego-dev/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+b", command: "sidebar.toggle", when: "!terminalFocus" },
  ]);
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
// The thread list needs live environments; the shortcut lives in the shell around it.
vi.mock(import("./Sidebar"), () => ({ default: (() => null) as never }));

import { AppSidebarLayout } from "./AppSidebarLayout";

describe("sidebar toggle shortcut", () => {
  it("leaves the key to a focused terminal when its rule excludes terminalFocus", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    await using screen = await render(
      <AppSidebarLayout>
        <div data-terminal-owner="drawer">
          <textarea aria-label="Terminal input" />
        </div>
        <button type="button">Outside</button>
      </AppSidebarLayout>,
    );
    const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;

    await userEvent.click(screen.getByRole("textbox", { name: "Terminal input" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

    await userEvent.click(screen.getByRole("button", { name: "Outside" }));
    await userEvent.keyboard("{Control>}b{/Control}");
    await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
  });

  it("aligns the sidebar toggle icon with the sidebar icon column on Linux", async () => {
    await page.viewport(1280, 800);
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    document.documentElement.classList.add("wco");
    const previousFontSize = document.documentElement.style.fontSize;
    try {
      await using screen = await render(
        <AppSidebarLayout>
          <div className="fixed bottom-0 left-[var(--global-navigation-rail-width)] w-64">
            <SidebarFooter>
              <SidebarMenu className="flex-row items-center">
                <SidebarMenuItem>
                  <SidebarMenuButton aria-label="Settings" size="icon">
                    <svg className="size-4" data-testid="footer-icon" />
                  </SidebarMenuButton>
                </SidebarMenuItem>
              </SidebarMenu>
            </SidebarFooter>
          </div>
        </AppSidebarLayout>,
      );

      const triggerIcon = screen.container.querySelector<SVGElement>(
        '[data-sidebar="trigger"] svg',
      )!;
      const footerIcon = screen.container.querySelector<SVGElement>('[data-testid="footer-icon"]')!;

      for (const fontSize of [16, 18]) {
        document.documentElement.style.fontSize = `${fontSize}px`;
        await vi.waitFor(() => {
          const triggerRect = triggerIcon.getBoundingClientRect();
          const footerRect = footerIcon.getBoundingClientRect();
          expect(triggerRect.left + triggerRect.width / 2).toBeCloseTo(
            footerRect.left + footerRect.width / 2,
            1,
          );
        });
      }

      document.documentElement.style.fontSize = "16px";
      await page.viewport(375, 800);
      await vi.waitFor(() => {
        const mobileTriggerRect = triggerIcon.getBoundingClientRect();
        const mobileFooterRect = footerIcon.getBoundingClientRect();
        expect(mobileTriggerRect.left + mobileTriggerRect.width / 2).toBeCloseTo(
          mobileFooterRect.left + mobileFooterRect.width / 2,
          1,
        );
      });
    } finally {
      document.documentElement.classList.remove("wco");
      document.documentElement.style.fontSize = previousFontSize;
    }
  });
});

describe("glass workspace", () => {
  it("joins the sidebar and the page into one sheet that never blurs, and a solid sidebar without it", async () => {
    await page.viewport(1280, 800);
    const root = document.documentElement;
    await using screen = await render(
      <AppSidebarLayout>
        {/* The bots' pages have a box around theirs too. */}
        <div className="flex flex-1">
          <main data-slot="sidebar-inset" className="flex flex-1">
            <div data-chat-shell="" className="flex flex-1">
              <div data-chat-column="" className="flex-1" />
              <div
                data-preview-panel-mode="inline"
                data-preview-panel-maximized="false"
                className="w-64"
              />
            </div>
          </main>
        </div>
      </AppSidebarLayout>,
    );
    const sidebar = screen.container.querySelector('[data-slot="sidebar-container"]')!;
    if (sidebar.closest('[data-state="collapsed"]')) {
      await userEvent.click(
        screen.container.querySelector<HTMLElement>('[data-sidebar="trigger"]')!,
      );
      await vi.waitFor(() => expect(sidebar.getBoundingClientRect().right).toBeGreaterThan(48));
    }
    const inner = sidebar.querySelector('[data-slot="sidebar-inner"]')!;
    const pane = getComputedStyle(sidebar, "::before");
    const solid = getComputedStyle(inner).backgroundColor;
    expect(pane.content).toBe("none");
    expect(solid).not.toBe("rgba(0, 0, 0, 0)");

    root.dataset.stegoFrosted = "true";
    try {
      expect(pane.content).toBe('""');
      const chat = screen.container.querySelector("[data-chat-column]")!;
      const preview = screen.container.querySelector("[data-preview-panel-mode]")!;
      const column = getComputedStyle(chat);
      expect(pane.right).toBe("0px");
      expect(sidebar.getBoundingClientRect().right).toBe(chat.getBoundingClientRect().left);
      expect(chat.getBoundingClientRect().right).toBe(preview.getBoundingClientRect().left);
      const panel = getComputedStyle(preview);
      expect([column.borderTopLeftRadius, column.borderTopRightRadius]).toEqual(["0px", "0px"]);
      expect([panel.borderTopLeftRadius, panel.borderTopRightRadius]).toEqual(["0px", "14px"]);
      // No line shows where they meet: nothing is drawn there, and both have one color.
      const colors = ({ backgroundImage }: CSSStyleDeclaration) =>
        backgroundImage.match(/color\([^)]*\)/g) ?? [];
      expect([pane.borderRightWidth, column.borderLeftWidth]).toEqual(["0px", "0px"]);
      expect(colors(pane).at(-1)).toBeDefined();
      expect(colors(column)[0]).toBe(colors(pane).at(-1));
      // The rows would hide the light if the box they lie in painted anything.
      expect(getComputedStyle(inner).backgroundColor).toBe("rgba(0, 0, 0, 0)");
      // The light behind it is smooth already, so a blur would cost frames and change nothing.
      expect(pane.backdropFilter).toBe("none");
      // Every navigation writes the page's color on the body. The light needs its own ground.
      document.body.style.backgroundColor = "rgb(1, 2, 3)";
      expect(getComputedStyle(document.body).backgroundColor).not.toBe("rgb(1, 2, 3)");
    } finally {
      delete root.dataset.stegoFrosted;
      document.body.style.backgroundColor = "";
    }
    expect(getComputedStyle(inner).backgroundColor).toBe(solid);
  });
});
