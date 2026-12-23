import { EnvironmentId, type McpGatewayServer, type McpServerConfig } from "@stego-dev/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  findMarketplaceApp,
  MarketplaceAppDetail,
  MarketplaceApps,
  type MarketplaceToolControls,
} from "./MarketplaceBrowse";

const environmentId = EnvironmentId.make("env-test");
const screenshotRoot = import.meta.env.VITE_STEGO_MARKETPLACE_SCREENSHOT_ROOT;

async function captureScreenshot(name: string) {
  if (typeof screenshotRoot === "string" && screenshotRoot.length > 0) {
    await page.screenshot({ path: `${screenshotRoot}/${name}.png` });
  }
}

function connectToolsColumnCount(container: HTMLElement): number {
  const grid = container.querySelector("#marketplace-connect-tools [data-marketplace-grid]");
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
    addConnector: vi.fn(),
    editServer: vi.fn(),
    signIn: vi.fn(),
    showInstalled: vi.fn(),
    open: vi.fn(),
  };
  const controls = (nextServers: ReadonlyArray<McpGatewayServer>): MarketplaceToolControls => ({
    configs,
    servers: nextServers,
    canAddMcpServer,
    canSignIn: true,
    onAddOfficialConnector: handlers.addConnector,
    onEditMcpServer: handlers.editServer,
    onSignIn: handlers.signIn,
  });
  const ui = (nextServers: ReadonlyArray<McpGatewayServer> = servers, query = initialQuery) => (
    <div className="@container/marketplace h-screen w-full overflow-y-auto bg-background text-foreground">
      <div className="p-3">
        <MarketplaceApps
          environmentId={environmentId}
          query={query}
          controls={controls(nextServers)}
          onOpen={handlers.open}
          onShowInstalled={handlers.showInstalled}
        />
      </div>
    </div>
  );
  const detail = (id: string) => {
    const entry = findMarketplaceApp(id);
    if (entry === undefined) throw new Error(`No marketplace entry is called ${id}.`);
    return (
      <MarketplaceAppDetail
        entry={entry}
        environmentId={environmentId}
        controls={controls(servers)}
      />
    );
  };
  const rendered = render(ui());
  return { handlers, rendered, ui, detail };
}

describe("marketplace official connectors", () => {
  it("opens Notion and Google Drive guided setups only when the user chooses them", async () => {
    const { handlers, rendered } = renderApps({});
    await using screen = await rendered;

    await expect
      .element(screen.getByRole("button", { name: "Connect Slack" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Open documentation for Slack" }))
      .toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Connect Notion" }));
    expect(handlers.addConnector).toHaveBeenCalledTimes(1);
    expect(handlers.addConnector.mock.calls[0]?.[0]).toMatchObject({
      serverName: "notion",
      endpointUrl: "https://mcp.notion.com/mcp",
    });
    expect(handlers.addConnector.mock.calls[0]?.[0]).not.toHaveProperty("requiredManualOAuth");

    await userEvent.click(screen.getByRole("button", { name: "Connect Google Drive" }));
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
    expect(handlers.open).not.toHaveBeenCalled();
    expect(handlers.editServer).not.toHaveBeenCalled();
  });

  it("keeps add actions disabled when MCP servers cannot be added", async () => {
    const { handlers, rendered } = renderApps({}, [], "", false);
    await using screen = await rendered;

    await expect.element(screen.getByRole("button", { name: "Connect Notion" })).toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Open documentation for Slack" }))
      .toBeEnabled();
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

    const shelf = screen.getByRole("region", { name: "Connect tools" });

    await expect.element(shelf.getByText("Sign-in pending")).toBeVisible();
    await expect
      .element(shelf.getByRole("button", { name: "Connect Google Drive" }))
      .not.toBeInTheDocument();
    await userEvent.click(shelf.getByRole("button", { name: "Sign in to Google Drive" }));
    expect(handlers.signIn).toHaveBeenCalledExactlyOnceWith("drive-copy");
    expect(handlers.addConnector).not.toHaveBeenCalled();

    await screen.rerender(ui([gatewayServer("signed-in")]));
    await expect.element(shelf.getByText("Connected", { exact: true })).toBeVisible();
    await expect.element(shelf.getByText("Sign-in pending")).not.toBeInTheDocument();

    await screen.rerender(ui([gatewayServer("signed-in", "turned-off")]));
    await expect.element(shelf.getByText("Already added")).toBeVisible();
    await expect.element(shelf.getByText("Connected", { exact: true })).not.toBeInTheDocument();
    await userEvent.click(
      shelf.getByRole("button", { name: "Review the server for Google Drive" }),
    );
    expect(handlers.editServer).toHaveBeenCalledExactlyOnceWith("drive-copy", config);
  });

  it("shows endpoints, permissions, and service limits once an entry is opened", async () => {
    const { handlers, rendered, detail } = renderApps({});
    await using screen = await rendered;

    await expect.element(screen.getByText("https://mcp.notion.com/mcp")).not.toBeInTheDocument();
    for (const [name, id] of [
      ["Notion", "notion"],
      ["Slack", "slack"],
      ["Google Drive", "google-drive"],
    ] as const) {
      await userEvent.click(screen.getByRole("button", { name: `Show details for ${name}` }));
      expect(handlers.open).toHaveBeenLastCalledWith(id);
    }

    await screen.rerender(detail("notion"));
    await expect.element(screen.getByText("https://mcp.notion.com/mcp")).toBeVisible();
    await expect
      .element(screen.getByText("Search and read approved pages and databases"))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Connect" }));
    expect(handlers.addConnector.mock.calls[0]?.[0]).toMatchObject({ serverName: "notion" });

    await screen.rerender(detail("slack"));
    await expect.element(screen.getByText(/fixed registered app ID/)).toBeVisible();
    await expect
      .element(screen.getByText(/eligible internal or Slack Marketplace apps/))
      .toBeVisible();

    await screen.rerender(detail("google-drive"));
    await expect.element(screen.getByText("https://drivemcp.googleapis.com/mcp/v1")).toBeVisible();
    await expect
      .element(screen.getByText("Stego does not include a Google OAuth client ID or secret"))
      .toBeVisible();
  });

  it("keeps hidden details searchable", async () => {
    const { rendered, ui } = renderApps({});
    await using screen = await rendered;

    await screen.rerender(ui([], "fixed registered"));
    await expect.element(screen.getByRole("heading", { name: "Slack" })).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Notion" })).not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("heading", { name: "Google Drive" }))
      .not.toBeInTheDocument();
  });

  it("uses three columns when wide, one column when narrow, and stays inside the viewport", async () => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    try {
      await page.viewport(1180, 800);
      const { rendered } = renderApps({});
      await using screen = await rendered;

      await expect.element(screen.getByRole("button", { name: "Connect Notion" })).toBeVisible();
      expect(connectToolsColumnCount(screen.container)).toBe(3);
      await captureScreenshot("marketplace-apps-1180-wide");

      await page.viewport(390, 700);
      const canvas = screen.container.firstElementChild;
      expect(canvas).toBeInstanceOf(HTMLElement);
      expect(connectToolsColumnCount(screen.container)).toBe(1);
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(window.innerWidth);
      expect((canvas as HTMLElement).scrollWidth).toBeLessThanOrEqual(
        (canvas as HTMLElement).clientWidth + 1,
      );
      const items = screen.container.querySelectorAll("[data-marketplace-item]");
      expect(items.length).toBeGreaterThan(4);
      for (const item of items) {
        expect(item.scrollWidth).toBeLessThanOrEqual(item.clientWidth + 1);
      }
      for (const title of ["Notion", "Slack", "Google Drive"]) {
        const heading = screen.getByRole("heading", { name: title, exact: true });
        await expect.element(heading).toBeVisible();
        const element = heading.element();
        expect(element.scrollWidth).toBeLessThanOrEqual(element.clientWidth + 1);
      }
      await captureScreenshot("marketplace-apps-390-narrow");
    } finally {
      await page.viewport(viewport.width, viewport.height);
    }
  });
});
