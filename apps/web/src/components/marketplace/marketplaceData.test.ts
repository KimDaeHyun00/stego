import type { McpGatewayServer, McpServerConfig } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { m } from "~/i18n/messages";
import {
  OFFICIAL_MCP_GUIDES,
  findMarketplaceConnectorConflict,
  marketplaceConnectorOffersSignIn,
  type MarketplaceOfficialGuideId,
} from "./marketplaceData";

function officialConnector(id: MarketplaceOfficialGuideId) {
  const guide = OFFICIAL_MCP_GUIDES.find((entry) => entry.id === id);
  if (guide?.kind !== "connector") throw new Error(`${id} is not a connector guide`);
  return guide.connector;
}

const notionConnector = () => officialConnector("notion");
const driveConnector = () => officialConnector("google-drive");

function httpConfig(url: string): McpServerConfig {
  return { enabled: true, transport: { type: "http", url, headers: [] } };
}

describe("official marketplace connectors", () => {
  it("keeps Notion unchanged, offers Google Drive with manual OAuth, and keeps Slack documentation-only", () => {
    expect(notionConnector()).toMatchObject({
      serverName: "notion",
      endpointUrl: "https://mcp.notion.com/mcp",
      documentationUrl: "https://www.notion.com/help/notion-mcp",
    });
    expect(notionConnector()).not.toHaveProperty("requiredManualOAuth");

    expect(driveConnector()).toMatchObject({
      serverName: "google-drive",
      endpointUrl: "https://drivemcp.googleapis.com/mcp/v1",
      documentationUrl:
        "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server",
      requiredManualOAuth: {
        issuer: "https://accounts.google.com",
        tokenEndpoint: "https://oauth2.googleapis.com/token",
      },
    });
    expect(driveConnector()).not.toHaveProperty("clientId");
    expect(driveConnector()).not.toHaveProperty("clientSecret");

    const slack = OFFICIAL_MCP_GUIDES.find((entry) => entry.id === "slack");
    expect(slack).toMatchObject({
      kind: "documentation",
      documentationUrl: "https://docs.slack.dev/ai/slack-mcp-server/",
    });
    expect(slack === undefined ? "" : m(slack.tagline)).toBe(
      "Documentation only for eligible apps.",
    );
    expect(slack === undefined ? "" : m(slack.description)).toContain("fixed registered app ID");
    expect(slack === undefined ? "" : m(slack.description)).toContain(
      "eligible internal or Slack Marketplace apps",
    );
  });

  it("detects an existing endpoint before opening another guided setup", () => {
    const conflict = findMarketplaceConnectorConflict(
      { "notion-copy": httpConfig("https://MCP.NOTION.COM/mcp/") },
      notionConnector(),
    );
    expect(conflict).toMatchObject({ kind: "endpoint", name: "notion-copy" });
    expect(
      findMarketplaceConnectorConflict(
        { "drive-copy": httpConfig("https://DRIVEMCP.GOOGLEAPIS.COM/mcp/v1/") },
        driveConnector(),
      ),
    ).toMatchObject({ kind: "endpoint", name: "drive-copy" });
  });

  it("detects a different server holding the suggested name", () => {
    const conflict = findMarketplaceConnectorConflict(
      { notion: httpConfig("https://example.com/mcp") },
      notionConnector(),
    );
    expect(conflict).toMatchObject({ kind: "name", name: "notion" });
    expect(
      findMarketplaceConnectorConflict(
        {
          notes: {
            enabled: true,
            transport: { type: "stdio", command: "notes-mcp", args: [], env: [] },
          },
        },
        notionConnector(),
      ),
    ).toBeUndefined();
  });

  it("starts sign-in only for an available server that offers OAuth", () => {
    const server = (overrides: Partial<McpGatewayServer>): McpGatewayServer => ({
      name: "notion",
      summary: "https://mcp.notion.com/mcp",
      signIn: "signed-out",
      ...overrides,
    });
    expect(marketplaceConnectorOffersSignIn(server({}))).toBe(true);
    expect(marketplaceConnectorOffersSignIn(server({ signIn: "signed-in" }))).toBe(false);
    expect(marketplaceConnectorOffersSignIn(server({ unavailable: "turned-off" }))).toBe(false);
  });
});
