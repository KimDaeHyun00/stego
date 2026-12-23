import type {
  McpGatewayServer,
  McpServerConfig,
  ServerProvider,
  ServerProviderSkill,
} from "@stego-dev/contracts";
import { resolveProviderSkillSourceKind } from "@stego-dev/client-runtime/providerSkills";
import { resolveProviderInstanceDisplayName } from "@stego-dev/client-runtime/state/provider-instance-display";
import { formatProviderSkillDisplayName } from "@stego-dev/shared/inlineSkills";
import { normalizeSearchQuery } from "@stego-dev/shared/searchRanking";
import { msg, type Msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";
import { searchProviderSkills } from "~/providerSkillSearch";

export const MARKETPLACE_CATEGORIES = ["apps", "agents", "skills", "installed"] as const;
export type MarketplaceCategory = (typeof MARKETPLACE_CATEGORIES)[number];

export const MARKETPLACE_CATEGORY_LABELS: Record<MarketplaceCategory, string | Msg> = {
  apps: msg({ context: "marketplace category" })`Apps`,
  agents: msg({ context: "marketplace category" })`Agents`,
  skills: msg({ context: "marketplace category" })`Skills`,
  installed: msg({ context: "marketplace category" })`Installed`,
};

export type MarketplaceOfficialGuideId = "notion" | "slack" | "google-drive";

export interface MarketplaceOfficialConnectorPreset {
  readonly displayName: string;
  readonly serverName: string;
  readonly endpointUrl: string;
  readonly documentationUrl: string;
  readonly accessSummary: string | Msg;
  readonly permissions: ReadonlyArray<string | Msg>;
  readonly requiredManualOAuth?: {
    readonly issuer?: string;
    readonly tokenEndpoint?: string;
  };
}

interface MarketplaceOfficialGuideBase {
  readonly id: MarketplaceOfficialGuideId;
  readonly name: string;
  readonly tagline: string | Msg;
  readonly description: string | Msg;
  readonly documentationUrl: string;
}

export type MarketplaceOfficialGuide =
  | (MarketplaceOfficialGuideBase & { readonly kind: "documentation" })
  | (MarketplaceOfficialGuideBase & {
      readonly kind: "connector";
      readonly connector: MarketplaceOfficialConnectorPreset;
    });

const NOTION_DOCUMENTATION_URL = "https://www.notion.com/help/notion-mcp";
const GOOGLE_DRIVE_DOCUMENTATION_URL =
  "https://developers.google.com/workspace/drive/api/guides/configure-mcp-server";

export const OFFICIAL_MCP_GUIDES: ReadonlyArray<MarketplaceOfficialGuide> = [
  {
    id: "notion",
    kind: "connector",
    name: "Notion",
    tagline: msg({ context: "marketplace app tagline" })`Search and update approved pages.`,
    description: msg(
      "Official Notion MCP server. Review its endpoint and access, save it, then sign in with Notion.",
    ),
    documentationUrl: NOTION_DOCUMENTATION_URL,
    connector: {
      displayName: "Notion",
      serverName: "notion",
      endpointUrl: "https://mcp.notion.com/mcp",
      documentationUrl: NOTION_DOCUMENTATION_URL,
      accessSummary: msg(
        "Notion shows the workspace and content access you approve before Stego can use them.",
      ),
      permissions: [
        msg("Search and read approved pages and databases"),
        msg("Create and update approved pages and database entries"),
        msg("Access only the workspace and content granted during Notion sign-in"),
      ],
    },
  },
  {
    id: "slack",
    kind: "documentation",
    name: "Slack",
    tagline: msg({ context: "marketplace app tagline" })`Documentation only for eligible apps.`,
    description: msg(
      "Official Slack MCP documentation. Slack uses a fixed registered app ID, and only eligible internal or Slack Marketplace apps can connect.",
    ),
    documentationUrl: "https://docs.slack.dev/ai/slack-mcp-server/",
  },
  {
    id: "google-drive",
    kind: "connector",
    name: "Google Drive",
    tagline: msg({ context: "marketplace app tagline" })`Connect Drive with your OAuth client.`,
    description: msg(
      "Official Google Drive MCP server. Review its endpoint and access, enter the Google Cloud AI-agent OAuth client you registered, then sign in with Google.",
    ),
    documentationUrl: GOOGLE_DRIVE_DOCUMENTATION_URL,
    connector: {
      displayName: "Google Drive",
      serverName: "google-drive",
      endpointUrl: "https://drivemcp.googleapis.com/mcp/v1",
      documentationUrl: GOOGLE_DRIVE_DOCUMENTATION_URL,
      accessSummary: msg(
        "Google Drive uses the OAuth client you registered in Google Cloud. Google shows the access it requests before Stego can use it.",
      ),
      permissions: [
        msg("Uses the Google Drive access granted during Google sign-in"),
        msg("Stego sends your client secret only to the reviewed Google OAuth endpoints"),
        msg("Stego does not include a Google OAuth client ID or secret"),
      ],
      requiredManualOAuth: {
        issuer: "https://accounts.google.com",
        tokenEndpoint: "https://oauth2.googleapis.com/token",
      },
    },
  },
];

function normalizeConnectorEndpoint(url: string): string {
  const trimmed = url.trim();
  try {
    const parsed = new URL(trimmed);
    parsed.hash = "";
    return parsed.toString().replace(/\/+$/, "");
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

export type MarketplaceConnectorConflict =
  | {
      readonly kind: "endpoint";
      readonly name: string;
      readonly config: McpServerConfig;
    }
  | {
      readonly kind: "name";
      readonly name: string;
      readonly config: McpServerConfig;
    };

export function findMarketplaceConnectorConflict(
  configs: Readonly<Record<string, McpServerConfig>>,
  connector: Pick<MarketplaceOfficialConnectorPreset, "serverName" | "endpointUrl">,
): MarketplaceConnectorConflict | undefined {
  const endpoint = normalizeConnectorEndpoint(connector.endpointUrl);
  for (const [name, config] of Object.entries(configs)) {
    if (
      config.transport.type === "http" &&
      normalizeConnectorEndpoint(config.transport.url) === endpoint
    ) {
      return { kind: "endpoint", name, config };
    }
  }
  const named = configs[connector.serverName];
  return named === undefined
    ? undefined
    : { kind: "name", name: connector.serverName, config: named };
}

export function marketplaceConnectorOffersSignIn(server: McpGatewayServer): boolean {
  return server.signIn === "signed-out" && server.unavailable === undefined;
}

export type MarketplaceToolState =
  | { readonly kind: "guide" }
  | { readonly kind: "new"; readonly connector: MarketplaceOfficialConnectorPreset }
  | {
      /** The environment already has this service, under the name its owner gave it. */
      readonly kind: "connected" | "asking" | "added";
      readonly name: string;
      readonly config: McpServerConfig;
    }
  | {
      /** Another server took the name this one would be saved under. */
      readonly kind: "name-taken";
      readonly name: string;
      readonly config: McpServerConfig;
    };

export function marketplaceToolState(
  guide: MarketplaceOfficialGuide,
  configs: Readonly<Record<string, McpServerConfig>>,
  servers: ReadonlyArray<McpGatewayServer> | null,
): MarketplaceToolState {
  if (guide.kind === "documentation") return { kind: "guide" };
  const conflict = findMarketplaceConnectorConflict(configs, guide.connector);
  if (conflict === undefined) return { kind: "new", connector: guide.connector };
  const { name, config } = conflict;
  if (conflict.kind === "name") return { kind: "name-taken", name, config };
  const server = servers?.find((entry) => entry.name === name);
  if (server === undefined || server.unavailable !== undefined) {
    return { kind: "added", name, config };
  }
  if (server.signIn === "signed-in") return { kind: "connected", name, config };
  return { kind: server.signIn === "signed-out" ? "asking" : "added", name, config };
}

export function searchMarketplaceGuides(
  query: string,
  resolve: MessageResolver,
): ReadonlyArray<MarketplaceOfficialGuide> {
  return OFFICIAL_MCP_GUIDES.filter((guide) =>
    matchesMarketplaceQuery(query, [
      guide.name,
      resolve(guide.tagline),
      resolve(guide.description),
      ...(guide.kind === "connector"
        ? [
            guide.connector.endpointUrl,
            ...guide.connector.permissions.map((permission) => resolve(permission)),
          ]
        : []),
    ]),
  );
}

export function matchesMarketplaceQuery(
  query: string,
  values: ReadonlyArray<string | null | undefined>,
): boolean {
  const normalized = normalizeSearchQuery(query);
  if (normalized.length === 0) return true;
  return values.some((value) => value?.toLowerCase().includes(normalized) === true);
}

export type MarketplaceAgentGroup = "ready" | "needs-setup" | "disabled";

export const MARKETPLACE_AGENT_GROUP_LABELS: Record<MarketplaceAgentGroup, string | Msg> = {
  ready: msg({ context: "marketplace agent group" })`Ready`,
  "needs-setup": msg({ context: "marketplace agent group" })`Needs setup`,
  disabled: msg({ context: "marketplace agent group" })`Disabled`,
};

export function marketplaceAgentGroup(provider: ServerProvider): MarketplaceAgentGroup {
  if (!provider.enabled || provider.status === "disabled") return "disabled";
  if (
    provider.installed &&
    provider.status === "ready" &&
    provider.auth.status !== "unauthenticated" &&
    provider.availability !== "unavailable"
  ) {
    return "ready";
  }
  return "needs-setup";
}

export function marketplaceAgentStatusMessage(provider: ServerProvider): string | Msg {
  if (!provider.enabled || provider.status === "disabled") {
    return msg({ context: "marketplace agent status" })`Disabled`;
  }
  if (!provider.installed) return msg({ context: "marketplace agent status" })`Not installed`;
  if (provider.auth.status === "unauthenticated") {
    return msg({ context: "marketplace agent status" })`Sign-in needed`;
  }
  if (provider.status === "error") return msg({ context: "marketplace agent status" })`Unavailable`;
  if (provider.status === "warning") {
    return msg({ context: "marketplace agent status" })`Needs attention`;
  }
  return msg({ context: "marketplace agent status" })`Ready`;
}

export interface MarketplaceSkillEntry {
  readonly key: string;
  readonly skill: ServerProviderSkill;
  readonly provider: ServerProvider;
  readonly skillName: string;
  readonly providerName: string;
  readonly sourceKind: ReturnType<typeof resolveProviderSkillSourceKind>;
}

export function collectMarketplaceSkillEntries(
  providers: ReadonlyArray<ServerProvider>,
  query: string,
): MarketplaceSkillEntry[] {
  const entries: MarketplaceSkillEntry[] = [];
  for (const provider of providers) {
    const providerName = resolveProviderInstanceDisplayName(provider);
    for (const skill of searchProviderSkills(provider.skills, query)) {
      const skillName = formatProviderSkillDisplayName(skill);
      entries.push({
        key: JSON.stringify([provider.instanceId, skill.name]),
        skill,
        provider,
        skillName,
        providerName,
        sourceKind: resolveProviderSkillSourceKind(skill),
      });
    }
  }
  return entries.toSorted(
    (left, right) =>
      left.skillName.localeCompare(right.skillName) ||
      left.providerName.localeCompare(right.providerName) ||
      left.key.localeCompare(right.key),
  );
}

export type MarketplaceSkillSourceKind = MarketplaceSkillEntry["sourceKind"];

export const MARKETPLACE_SKILL_SOURCE_LABELS: Record<MarketplaceSkillSourceKind, string | Msg> = {
  app: msg({ context: "marketplace skill source" })`Apps`,
  project: msg({ context: "marketplace skill source" })`Projects`,
  repo: msg({ context: "marketplace skill source" })`Repositories`,
  personal: msg({ context: "marketplace skill source" })`Personal`,
  system: msg({ context: "marketplace skill source" })`System`,
  other: msg({ context: "marketplace skill source" })`Other`,
};

const SKILL_SOURCE_ORDER: ReadonlyArray<MarketplaceSkillSourceKind> = [
  "app",
  "project",
  "repo",
  "personal",
  "system",
  "other",
];

/** One skill, with every agent that has it. */
export interface MarketplaceSkill {
  readonly key: string;
  readonly name: string;
  /** In a few words, for a line in a list. */
  readonly description: string | undefined;
  readonly longDescription: string | undefined;
  readonly sourceKind: MarketplaceSkillSourceKind;
  readonly agents: ReadonlyArray<MarketplaceSkillEntry>;
}

export interface MarketplaceSkillGroup {
  readonly sourceKind: MarketplaceSkillSourceKind;
  readonly skills: ReadonlyArray<MarketplaceSkill>;
}

export function groupMarketplaceSkills(
  entries: ReadonlyArray<MarketplaceSkillEntry>,
): ReadonlyArray<MarketplaceSkillGroup> {
  const merged = new Map<string, [MarketplaceSkillEntry, ...MarketplaceSkillEntry[]]>();
  for (const entry of entries) {
    // Names the skill in the address, too.
    const key = `${entry.sourceKind}/${entry.skill.name}`;
    const agents = merged.get(key);
    if (agents === undefined) merged.set(key, [entry]);
    else agents.push(entry);
  }
  const skills = [...merged].map(([key, agents]): MarketplaceSkill => {
    const [first] = agents;
    const described = agents.find(
      ({ skill }) => (skill.shortDescription ?? skill.description) !== undefined,
    );
    return {
      key,
      name: first.skillName,
      description: described?.skill.shortDescription ?? described?.skill.description,
      longDescription: described?.skill.description ?? described?.skill.shortDescription,
      sourceKind: first.sourceKind,
      agents,
    };
  });
  return SKILL_SOURCE_ORDER.map((sourceKind) => ({
    sourceKind,
    skills: skills.filter((skill) => skill.sourceKind === sourceKind),
  })).filter((group) => group.skills.length > 0);
}
