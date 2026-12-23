import type { McpGatewayServer, McpServerConfig } from "@stego-dev/contracts";
import { useGT } from "gt-react";

import {
  classifyMcpServerGroup,
  configOf,
  mcpServerNote,
  type McpServerNoteKind,
  type McpServerNoteTone,
} from "~/components/settings/toolsSettings.logic";
import type { MarketplaceStatusTone } from "./MarketplacePrimitives";
import { matchesMarketplaceQuery } from "./marketplaceData";

const NOTE_TONES: Record<McpServerNoteTone, MarketplaceStatusTone> = {
  ready: "success",
  muted: "neutral",
  warning: "warning",
  error: "error",
};

function noteWords(
  kind: McpServerNoteKind,
  gt: ReturnType<typeof useGT>,
): { readonly label: string; readonly detail: string } {
  switch (kind) {
    case "signed-in-turned-off":
      return {
        label: gt({ context: "MCP server status" })`Turned off`,
        detail: gt`Turned off in settings. Stego still holds its sign-in.`,
      };
    case "signed-in-local":
      return {
        label: gt({ context: "MCP server runs locally as a command" })`Local`,
        detail: gt`Runs on this machine. Stego still holds its sign-in.`,
      };
    case "signed-in-insecure":
      return {
        label: gt({ context: "MCP server uses unencrypted HTTP" })`Plain HTTP`,
        detail: gt`Plain HTTP to another machine; Stego won't send it a sign-in. Stego still holds its sign-in.`,
      };
    case "unreachable":
      return {
        label: gt({ context: "MCP server did not answer" })`Unreachable`,
        detail: gt`Couldn't reach it to check for a sign-in.`,
      };
    case "headers":
      return {
        label: gt({ context: "MCP server authenticates via custom HTTP headers" })`Uses headers`,
        detail: gt`Uses the headers set here.`,
      };
    case "no-sign-in":
      return {
        label: gt({ context: "MCP server needs no OAuth sign-in" })`No sign-in`,
        detail: gt`Needs no sign-in.`,
      };
    case "local":
      return {
        label: gt({ context: "MCP server runs locally as a command" })`Local`,
        detail: gt`Runs on this machine; agents start it themselves.`,
      };
    case "insecure":
      return {
        label: gt({ context: "MCP server uses unencrypted HTTP" })`Plain HTTP`,
        detail: gt`Plain HTTP to another machine; Stego won't send it a sign-in.`,
      };
    case "turned-off":
      return {
        label: gt({ context: "MCP server status" })`Turned off`,
        detail: gt`Turned off in settings.`,
      };
  }
}

export type McpServerStatus = {
  readonly label: string;
  readonly detail: string;
  readonly tone: MarketplaceStatusTone;
};

/** What a server is doing, in a word for its row and a sentence for whoever asks. */
export function useMcpServerStatus() {
  const gt = useGT();
  return (server: McpGatewayServer, config: McpServerConfig | undefined): McpServerStatus => {
    // A command that is switched off is still reported as one that runs here.
    if (config?.enabled === false) {
      const kind = server.signIn === "signed-in" ? "signed-in-turned-off" : "turned-off";
      return { ...noteWords(kind, gt), tone: "neutral" };
    }
    const note = mcpServerNote(server, config);
    if (note !== null) return { ...noteWords(note.kind, gt), tone: NOTE_TONES[note.tone] };
    if (server.signIn === "signed-in") {
      return {
        label: gt({ context: "MCP server status" })`Signed in`,
        detail: gt`Stego holds a sign-in for this server.`,
        tone: "success",
      };
    }
    if (classifyMcpServerGroup(server) === "needs-sign-in") {
      return {
        label: gt({ context: "MCP server status" })`Needs sign-in`,
        detail: gt`Sign in before agents can use this server through Stego.`,
        tone: "warning",
      };
    }
    return {
      label: gt({ context: "MCP server status" })`Available`,
      detail: gt`The environment reports this server as available.`,
      tone: "neutral",
    };
  };
}

/** The installed servers a search matches, by name. The page counts the same list for its tab. */
export function useMcpServerSearch() {
  const statusOf = useMcpServerStatus();
  return (
    servers: ReadonlyArray<McpGatewayServer>,
    configs: Readonly<Record<string, McpServerConfig>>,
    query: string,
  ): ReadonlyArray<McpGatewayServer> =>
    servers
      .filter((server) => {
        const status = statusOf(server, configOf(configs, server.name));
        return matchesMarketplaceQuery(query, [
          server.name,
          server.summary,
          status.label,
          status.detail,
        ]);
      })
      .toSorted((left, right) => left.name.localeCompare(right.name));
}
