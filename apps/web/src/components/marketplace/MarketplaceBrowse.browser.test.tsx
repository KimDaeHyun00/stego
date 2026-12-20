import { EnvironmentId, type McpGatewayServer, type McpServerConfig } from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { applyThemePalette, themeColorToHex } from "../../themePalette";
import { MarketplaceApps } from "./MarketplaceBrowse";

const environmentId = EnvironmentId.make("env-test");
const screenshotRoot = import.meta.env.VITE_STEGO_MARKETPLACE_SCREENSHOT_ROOT;

async function captureScreenshot(name: string) {
  if (typeof screenshotRoot === "string" && screenshotRoot.length > 0) {
    await page.screenshot({ path: `${screenshotRoot}/${name}.png` });
  }
}

function connectToolsColumnCount(container: HTMLElement): number {
  const row = container.querySelector("#marketplace-connect-tools [data-marketplace-app-row]");
  const grid = row?.parentElement;
  expect(grid).toBeInstanceOf(HTMLElement);
  return getComputedStyle(grid as HTMLElement)
    .gridTemplateColumns.split(" ")
    .filter((entry) => entry.length > 0).length;
}

function httpConfig(url = "https://mcp.notion.com/mcp"): McpServerConfig {
  return { enabled: true, transport: { type: "http", url, headers: [] } };
}

function renderApps(
  configs: Readonly<Record<string, McpServerConfig>>,
  servers: ReadonlyArray<McpGatewayServer> = [],
  initialQuery = "",
  canAddMcpServer = true,
) {
  const handlers = {
    addCustom: vi.fn(),
    addConnector: vi.fn(),
    editServer: vi.fn(),
  };
  const ui = (nextServers: ReadonlyArray<McpGatewayServer> = servers, query = initialQuery) => (
    <div className="@container/marketplace h-screen w-full overflow-y-auto bg-background text-foreground">
      <div className="p-3">
        <MarketplaceApps
          environmentId={environmentId}
          query={query}
          configs={configs}
          servers={nextServers}
          canAddMcpServer={canAddMcpServer}
          onAddMcpServer={handlers.addCustom}
          onAddOfficialConnector={handlers.addConnector}
          onEditMcpServer={handlers.editServer}
        />
      </div>
    </div>
  );
  const rendered = render(ui());
  return { handlers, rendered, ui };
}

describe("marketplace official connectors", () => {
  it("opens Notion and Google Drive guided setups only when the user chooses them", async () => {
    const { handlers, rendered } = renderApps({});
    await using screen = await rendered;

    await expect
      .element(screen.getByRole("button", { name: "Review setup for Slack" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Open documentation for Slack" }))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Review setup for Notion" }));
    expect(handlers.addConnector).toHaveBeenCalledTimes(1);
    expect(handlers.addConnector.mock.calls[0]?.[0]).toMatchObject({
      serverName: "notion",
      endpointUrl: "https://mcp.notion.com/mcp",
    });
    expect(handlers.addConnector.mock.calls[0]?.[0]).not.toHaveProperty("requiredManualOAuth");

    await userEvent.click(screen.getByRole("button", { name: "Review setup for Google Drive" }));
    expect(handlers.addConnector).toHaveBeenCalledTimes(2);
    expect(handlers.addConnector.mock.calls[1]?.[0]).toMatchObject({
      serverName: "google-drive",
      endpointUrl: "https://drivemcp.googleapis.com/mcp/v1",
      documentationUrl:
        "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server",
      requiredManualOAuth: {
        issuer: "https://accounts.google.com",
        tokenEndpoint: "https://oauth2.googleapis.com/token",
      },
    });
    expect(handlers.addConnector.mock.calls[1]?.[0]).not.toHaveProperty("clientId");
    expect(handlers.addConnector.mock.calls[1]?.[0]).not.toHaveProperty("clientSecret");
    expect(handlers.addCustom).not.toHaveBeenCalled();
    expect(handlers.editServer).not.toHaveBeenCalled();
  });

  it("keeps add actions disabled when MCP servers cannot be added", async () => {
    const { handlers, rendered } = renderApps({}, [], "", false);
    await using screen = await rendered;

    await expect.element(screen.getByRole("button", { name: "Add server" })).toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Review setup for Notion" }))
      .toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Open documentation for Slack" }))
      .toBeEnabled();
    expect(handlers.addCustom).not.toHaveBeenCalled();
    expect(handlers.addConnector).not.toHaveBeenCalled();
  });

  it("offers the existing Google Drive server instead of a duplicate and tracks sign-in", async () => {
    const config = httpConfig("https://DRIVEMCP.GOOGLEAPIS.COM/mcp/v1/");
    const gatewayServer = (
      signIn: McpGatewayServer["signIn"],
      unavailable?: McpGatewayServer["unavailable"],
    ): McpGatewayServer => ({
      name: "drive-copy",
      summary: "https://drivemcp.googleapis.com/mcp/v1",
      signIn,
      ...(unavailable === undefined ? {} : { unavailable }),
    });
    const { handlers, rendered, ui } = renderApps({ "drive-copy": config }, [
      gatewayServer("signed-out"),
    ]);
    await using screen = await rendered;

    await expect.element(screen.getByText("Sign-in pending")).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Review setup for Google Drive" }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Review server" }));

    expect(handlers.editServer).toHaveBeenCalledExactlyOnceWith("drive-copy", config);
    expect(handlers.addConnector).not.toHaveBeenCalled();

    await screen.rerender(ui([gatewayServer("signed-in")]));
    await expect.element(screen.getByText("Connected")).toBeVisible();
    await expect.element(screen.getByText("Sign-in pending")).not.toBeInTheDocument();

    await screen.rerender(ui([gatewayServer("signed-in", "turned-off")]));
    await expect.element(screen.getByText("Already added")).toBeVisible();
    await expect.element(screen.getByText("Connected")).not.toBeInTheDocument();
  });

  it("keeps endpoints, permissions, and service limits behind accessible disclosures", async () => {
    const { rendered } = renderApps({});
    await using screen = await rendered;

    await expect.element(screen.getByText("https://mcp.notion.com/mcp")).not.toBeInTheDocument();

    const notionToggle = screen.getByRole("button", { name: "Show details for Notion" });
    await expect.element(notionToggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(notionToggle);
    await expect.element(notionToggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(screen.getByText("https://mcp.notion.com/mcp")).toBeVisible();
    await expect
      .element(screen.getByText("Search and read approved pages and databases"))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Show details for Slack" }));
    await expect.element(screen.getByText(/fixed registered app ID/)).toBeVisible();
    await expect
      .element(screen.getByText(/eligible internal or Slack Marketplace apps/))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Show details for Google Drive" }));
    await expect.element(screen.getByText("https://drivemcp.googleapis.com/mcp/v1")).toBeVisible();
    await expect
      .element(screen.getByText("Stego does not include a Google OAuth client ID or secret"))
      .toBeVisible();

    await userEvent.click(notionToggle);
    await expect.element(notionToggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(screen.getByText("https://mcp.notion.com/mcp")).not.toBeInTheDocument();
  });

  it("keeps hidden details and custom server terms searchable", async () => {
    const { rendered, ui } = renderApps({});
    await using screen = await rendered;

    await screen.rerender(ui([], "fixed registered"));
    await expect.element(screen.getByRole("heading", { name: "Slack" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Notion" })).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("heading", { name: "Google Drive" }))
      .not.toBeInTheDocument();

    await screen.rerender(ui([], "custom"));
    await expect.element(screen.getByRole("heading", { name: "Custom MCP server" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Slack" })).not.toBeInTheDocument();
  });

  it("uses two columns when wide, one column when narrow, and stays inside the viewport", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    const root = document.documentElement;
    const previousStyle = root.getAttribute("style");
    const previousThemeId = root.dataset.themeId;
    const wasDark = root.classList.contains("dark");
    try {
      applyThemePalette("system", "dark");
      root.classList.add("dark");
      await page.viewport(1180, 800);
      const { rendered } = renderApps({});
      await using screen = await rendered;

      const notionAction = screen.getByRole("button", { name: "Review setup for Notion" });
      await expect.element(notionAction).toBeVisible();
      const canvas = screen.container.firstElementChild;
      const firstRow = screen.container.querySelector("[data-marketplace-app-row]");
      const firstIconTile = firstRow?.querySelector("[data-marketplace-icon-tile]");
      expect(canvas).toBeInstanceOf(HTMLElement);
      expect(firstRow).toBeInstanceOf(HTMLElement);
      expect(firstIconTile).toBeInstanceOf(HTMLElement);
      expect(themeColorToHex(getComputedStyle(canvas as HTMLElement).backgroundColor)).toBe(
        "#08090c",
      );
      expect(themeColorToHex(getComputedStyle(firstIconTile as HTMLElement).backgroundColor)).toBe(
        "#101216",
      );
      expect(themeColorToHex(getComputedStyle(notionAction.element()).backgroundColor)).toBe(
        "#101216",
      );
      expect(connectToolsColumnCount(screen.container)).toBe(2);
      await captureScreenshot("marketplace-apps-1180-wide");

      await page.viewport(390, 700);
      expect(connectToolsColumnCount(screen.container)).toBe(1);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
      expect((canvas as HTMLElement).scrollWidth).toBeLessThanOrEqual(
        (canvas as HTMLElement).clientWidth + 1,
      );
      for (const row of screen.container.querySelectorAll("[data-marketplace-app-row]")) {
        expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth + 1);
      }
      for (const title of ["Custom MCP server", "Notion", "Slack", "Google Drive"]) {
        const heading = screen.getByRole("heading", { name: title });
        await expect.element(heading).toBeVisible();
        const element = heading.element();
        const style = getComputedStyle(element);
        expect(style.whiteSpace).toBe("normal");
        expect(["anywhere", "break-word"]).toContain(style.overflowWrap);
        expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
      }
      for (const tagline of screen.container.querySelectorAll(
        "[data-marketplace-app-row-tagline]",
      )) {
        const style = getComputedStyle(tagline);
        expect(style.textOverflow).toBe("clip");
        expect(style.whiteSpace).toBe("normal");
      }
      await captureScreenshot("marketplace-apps-390-narrow");

      await page.viewport(1180, 800);
      await userEvent.click(screen.getByRole("button", { name: "Show details for Notion" }));
      await expect.element(screen.getByText("https://mcp.notion.com/mcp")).toBeVisible();
      await captureScreenshot("marketplace-apps-1180-details");

      applyThemePalette("ocean", "dark");
      expect(root.dataset.themeId).toBe("ocean");
      expect(getComputedStyle(firstRow as HTMLElement).borderTopColor).not.toBe("rgba(0, 0, 0, 0)");
      expect(themeColorToHex(getComputedStyle(notionAction.element()).backgroundColor)).not.toBe(
        "#101216",
      );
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
