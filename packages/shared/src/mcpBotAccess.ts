import type { BotId, McpServerConfig } from "@stego-dev/contracts";

/** `null` and absent both mean unrestricted at runtime; only an array assigns specific bots. */
export type McpServerAllowedBotsValue = ReadonlyArray<BotId> | null | undefined;

export function isMcpServerBotRestricted(
  allowedBots: McpServerAllowedBotsValue,
): allowedBots is ReadonlyArray<BotId> {
  return allowedBots !== undefined && allowedBots !== null;
}

/** Missing bot identity fails closed for an assigned server, never open. */
export function mcpServerAllowsBot(
  allowedBots: McpServerAllowedBotsValue,
  botId: BotId | undefined,
): boolean {
  return (
    !isMcpServerBotRestricted(allowedBots) || (botId !== undefined && allowedBots.includes(botId))
  );
}

/**
 * The effective project assignment. A project can narrow the environment's assignment but never
 * widen it; `null` means it adds no restriction of its own, not that an inherited one is cleared.
 */
export function mergeMcpServerAllowedBots(
  inherited: McpServerAllowedBotsValue,
  project: McpServerAllowedBotsValue,
): ReadonlyArray<BotId> | undefined {
  if (!isMcpServerBotRestricted(project)) {
    return isMcpServerBotRestricted(inherited) ? [...new Set(inherited)] : undefined;
  }
  if (!isMcpServerBotRestricted(inherited)) return [...new Set(project)];
  const projectAllowed = new Set(project);
  return [...new Set(inherited.filter((botId) => projectAllowed.has(botId)))];
}

export function widenedMcpServerAccess(
  servers: Readonly<Record<string, Pick<McpServerConfig, "enabled" | "allowedBots">>>,
  sourceBotId: BotId,
  targetBotId: BotId,
): ReadonlyArray<string> {
  return Object.entries(servers).flatMap(([name, server]) =>
    server.enabled &&
    !mcpServerAllowsBot(server.allowedBots, sourceBotId) &&
    mcpServerAllowsBot(server.allowedBots, targetBotId)
      ? [name]
      : [],
  );
}
