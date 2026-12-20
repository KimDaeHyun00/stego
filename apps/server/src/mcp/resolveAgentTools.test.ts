import {
  BotId,
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import { listAgentTools, resolveAgentTools } from "./resolveAgentTools.ts";

const projectId = ProjectId.make("project-a");
const claude = ProviderInstanceId.make("claudeAgent");
const codex = ProviderInstanceId.make("codex");

const skill = (name: string, enabled = true) => ({ name, path: `/skills/${name}`, enabled });
const provider = (
  instanceId: ProviderInstanceId,
  skills: ReturnType<typeof skill>[],
): ServerProvider => ({ instanceId, skills }) as unknown as ServerProvider;

const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  mcpServers: {
    github: {
      enabled: false,
      transport: { type: "http", url: "https://api.example.com/mcp", headers: [] },
    },
    docs: {
      enabled: true,
      transport: { type: "stdio", command: "node", args: ["docs.mjs"], env: [] },
    },
  },
  disabledSkills: ["grill-me"],
  projectSettingsOverrides: {
    [projectId]: {
      mcpServers: {
        tracker: {
          enabled: true,
          transport: { type: "stdio", command: "tracker-mcp", args: [], env: [] },
        },
      },
    },
  },
} satisfies ServerSettings;

describe("listAgentTools", () => {
  it("shows the thread's switches next to what settings give", () => {
    const overrides = { mcpServers: { github: true, docs: false }, skills: { "grill-me": true } };
    const listed = listAgentTools({
      settings,
      projectId,
      overrides,
      providers: [
        provider(claude, [skill("grill-me"), skill("Review"), skill("off-in-provider", false)]),
        provider(codex, [skill("review")]),
      ],
    });

    expect(listed.mcpServers).toEqual([
      {
        name: "docs",
        summary: "node docs.mjs",
        definedBy: "settings",
        settingsEnabled: true,
        enabled: false,
      },
      {
        name: "github",
        summary: "https://api.example.com/mcp",
        definedBy: "settings",
        settingsEnabled: false,
        enabled: true,
      },
      {
        name: "tracker",
        summary: "tracker-mcp",
        definedBy: "project",
        settingsEnabled: true,
        enabled: true,
      },
    ]);
    // Skills are one row per name across providers; one a provider turned off is not offered.
    expect(listed.skills).toEqual([
      { name: "grill-me", providers: [claude], settingsEnabled: false, enabled: true },
      { name: "Review", providers: [claude, codex], settingsEnabled: true, enabled: true },
    ]);
    // Sessions get the same answer the list shows.
    expect(
      resolveAgentTools(settings, projectId, overrides).servers.map((server) => server.name),
    ).toEqual(["github", "tracker"]);
  });
});

describe("resolveAgentTools bot assignments", () => {
  const botA = BotId.make("bot-a");
  const botB = BotId.make("bot-b");
  const botC = BotId.make("bot-c");
  const http = {
    type: "http" as const,
    url: "https://api.example.com/mcp",
    headers: [],
  };
  const assignedSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    mcpServers: {
      open: { enabled: true, transport: http },
      private: { enabled: true, transport: http, allowedBots: [botA] },
      legacy: { enabled: true, transport: http, allowedBots: null },
    },
  } satisfies ServerSettings;

  it("allows an assigned bot and fails closed when trusted bot identity is missing", () => {
    expect(
      resolveAgentTools(assignedSettings, null, undefined, botA).servers.map(
        (server) => server.name,
      ),
    ).toEqual(["legacy", "open", "private"]);
    expect(
      resolveAgentTools(assignedSettings, null, undefined, botB).servers.map(
        (server) => server.name,
      ),
    ).toEqual(["legacy", "open"]);
    expect(resolveAgentTools(assignedSettings, null).servers.map((server) => server.name)).toEqual([
      "legacy",
      "open",
    ]);
  });

  it("treats an empty assignment as denial for every bot", () => {
    const closed = {
      ...assignedSettings,
      mcpServers: {
        private: { enabled: true, transport: http, allowedBots: [] },
      },
    } satisfies ServerSettings;

    expect(resolveAgentTools(closed, null, undefined, botA).servers).toEqual([]);
    expect(resolveAgentTools(closed, null).servers).toEqual([]);
  });

  it("keeps the assignment after thread switches and marks the resolved server as assigned", () => {
    const resolved = resolveAgentTools(
      assignedSettings,
      null,
      { mcpServers: { private: true, open: false } },
      botA,
    );
    expect(resolved.servers.map((server) => server.name)).toEqual(["legacy", "private"]);
    expect(resolved.servers.find((server) => server.name === "private")?.allowedBots).toEqual([
      botA,
    ]);
  });

  it("inherits an environment assignment through project null and lets projects narrow unrestricted servers", () => {
    const inherited = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        api: { enabled: true, transport: http, allowedBots: [botA] },
        open: { enabled: true, transport: http },
      },
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            api: { enabled: true, allowedBots: null },
            open: { enabled: true, allowedBots: [botB] },
          },
        },
      },
    } satisfies ServerSettings;

    expect(
      resolveAgentTools(inherited, projectId, undefined, botA).servers.map((server) => server.name),
    ).toEqual(["api"]);
    expect(
      resolveAgentTools(inherited, projectId, undefined, botB).servers.map((server) => server.name),
    ).toEqual(["open"]);
  });

  it("intersects a project assignment with the environment's instead of widening it", () => {
    const intersected = {
      ...DEFAULT_SERVER_SETTINGS,
      mcpServers: {
        api: { enabled: true, transport: http, allowedBots: [botA, botB] },
      },
      projectSettingsOverrides: {
        [projectId]: {
          mcpServers: {
            api: { enabled: true, allowedBots: [botB, botC] },
          },
        },
      },
    } satisfies ServerSettings;

    expect(
      resolveAgentTools(intersected, projectId, undefined, botB).servers.map(
        (server) => server.name,
      ),
    ).toEqual(["api"]);
    for (const denied of [botA, botC, undefined]) {
      expect(resolveAgentTools(intersected, projectId, undefined, denied).servers).toEqual([]);
    }
  });
});
