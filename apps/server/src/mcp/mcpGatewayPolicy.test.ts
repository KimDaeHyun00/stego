import { assert, it } from "@effect/vitest";
import {
  BotId,
  DEFAULT_SERVER_SETTINGS,
  McpServerName,
  type ServerSettings,
} from "@stego-dev/contracts";

import { gatewayStillAllows } from "./mcpGatewayPolicy.ts";

const settingsWith = (
  url: string,
  authorization: string,
  allowedBots?: ReadonlyArray<BotId>,
): ServerSettings => ({
  ...DEFAULT_SERVER_SETTINGS,
  mcpGatewayEnabled: true,
  mcpServers: {
    [McpServerName.make("notes")]: {
      enabled: true,
      transport: {
        type: "http" as const,
        url,
        headers: [{ name: "Authorization", value: authorization, sensitive: true }],
      },
      ...(allowedBots === undefined ? {} : { allowedBots }),
    },
  },
});

const routed = {
  name: McpServerName.make("notes"),
  transport: {
    type: "http" as const,
    url: "https://notes.example/mcp",
    headers: [{ name: "Authorization", value: "Bearer abc123", sensitive: true }],
  },
};

it("allows a route whose config is the configured one with its references expanded", () => {
  const thread = { projectId: null };
  // Sessions route the expanded config; settings keep the references.
  assert.isTrue(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Bearer ${TOKEN}"), thread, routed),
  );
  assert.isTrue(
    gatewayStillAllows(settingsWith("https://notes.example/mcp", "Bearer abc123"), thread, routed),
  );
  // A changed literal ends the route, as before.
  assert.isFalse(
    gatewayStillAllows(settingsWith("https://notes.example/mcp", "Bearer other"), thread, routed),
  );
  assert.isFalse(
    gatewayStillAllows(settingsWith("${NOTES_URL}", "Token ${TOKEN}"), thread, routed),
  );
});

it("re-checks the thread's trusted bot assignment on every route decision", () => {
  const botA = BotId.make("bot-a");
  const botB = BotId.make("bot-b");
  const base = settingsWith("https://notes.example/mcp", "Bearer abc123");
  const scoped = settingsWith("https://notes.example/mcp", "Bearer abc123", [botA]);
  const restrictedRoute = { ...routed, botRestricted: true };

  assert.isTrue(gatewayStillAllows(scoped, { projectId: null, botId: botA }, restrictedRoute));
  assert.isFalse(gatewayStillAllows(scoped, { projectId: null, botId: botB }, restrictedRoute));
  assert.isFalse(gatewayStillAllows(scoped, { projectId: null }, restrictedRoute));
  assert.isFalse(gatewayStillAllows(scoped, null, restrictedRoute));
  // A binding recorded before the assignment changed is stale even when its transport is identical.
  assert.isFalse(gatewayStillAllows(scoped, { projectId: null, botId: botA }, routed));
  assert.isFalse(gatewayStillAllows(base, { projectId: null, botId: botA }, restrictedRoute));

  // Assignment enforcement does not depend on the optional Labs routing switch; unrestricted
  // routing still does.
  const labsOff = { ...scoped, mcpGatewayEnabled: false };
  assert.isTrue(gatewayStillAllows(labsOff, { projectId: null, botId: botA }, restrictedRoute));
  assert.isFalse(
    gatewayStillAllows(
      { ...base, mcpGatewayEnabled: false },
      { projectId: null, botId: botA },
      routed,
    ),
  );
});
