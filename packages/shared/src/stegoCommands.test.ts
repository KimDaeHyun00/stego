import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@stego-dev/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isNativeBotCommand,
  opensWithProviderCommand,
  providerCommandNames,
  providerSlashCommands,
  renamedStegoCommand,
} from "./stegoCommands.ts";

const account = (
  instanceId: string,
  driver: string,
  commands: ReadonlyArray<string>,
  workspace?: ReadonlyArray<string>,
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-01-01T00:00:00.000Z",
  models: [],
  slashCommands: commands.map((name) => ({ name })),
  skills: [],
  ...(workspace
    ? {
        workspaceSnapshots: [
          {
            cwd: "/repo",
            checkedAt: "2026-01-01T00:00:00.000Z",
            slashCommands: workspace.map((name) => ({ name })),
            skills: [],
          },
        ],
      }
    : {}),
});

const names = (providers: ReadonlyArray<ServerProvider>, instanceId: string, cwd = "/repo") =>
  providerSlashCommands(providers, instanceId, cwd).map(({ name }) => name);

describe("providerSlashCommands", () => {
  it("prefers the folder's own list to the machine's", () => {
    const claude = account("claude", "claudeAgent", ["context"], ["context", "deploy"]);
    expect(names([claude], "claude")).toEqual(["context", "deploy"]);
    expect(names([claude], "claude", "/elsewhere")).toEqual(["context"]);
    expect(names([claude], "unknown")).toEqual([]);
  });

  it("lists what sibling accounts know for an account that has not run yet", () => {
    const providers = [
      // The server adds usage-limits to every account with limits, so it says nothing about the agent.
      account("new", "antigravity", ["usage-limits"]),
      account("first", "antigravity", ["swarm", "goal"], ["swarm", "plan"]),
      account("second", "antigravity", ["Swarm", "learn"]),
      account("claude", "claudeAgent", ["context"]),
    ];
    expect(names(providers, "new").toSorted()).toEqual(["Swarm", "learn", "plan", "usage-limits"]);
    expect(providerCommandNames(providers, "new", "/repo")).toEqual(
      new Set(["learn", "plan", "swarm"]),
    );
  });

  it("keeps a sibling's commands off an account with its own, and off another registry agent", () => {
    const managed = account("managed", "codex", ["goal"]);
    expect(names([managed, account("codex", "codex", ["goal", "feedback"])], "managed")).toEqual([
      "goal",
    ]);
    const agent = account("agent", "acpRegistry", []);
    expect(names([agent, account("other", "acpRegistry", ["deploy"])], "agent")).toEqual([]);
  });
});

describe("providerCommandNames", () => {
  it("counts an empty list as unknown only for agents that tell theirs in a session", () => {
    const providers = [
      account("fx", "fx", []),
      account("agy", "antigravity", ["usage-limits"]),
      account("agent", "acpRegistry", []),
    ];
    expect(providerCommandNames(providers, "fx", "/repo")).toEqual(new Set());
    expect(providerCommandNames(providers, "agy", "/repo")).toBeNull();
    expect(providerCommandNames(providers, "agent", "/repo")).toBeNull();
  });
});

describe("opensWithProviderCommand", () => {
  const known = new Set(["goal", "frontend design standards"]);

  it("compares whole names, whatever the case", () => {
    for (const text of [
      "/goal",
      " /GOAL ship it",
      "/goal\nship it",
      "/Frontend Design Standards x",
    ])
      expect(opensWithProviderCommand(text, known)).toBe(true);
    for (const text of ["/goals", "/goal/file.md", "/frontend design", "run /goal", "goal"])
      expect(opensWithProviderCommand(text, known)).toBe(false);
  });
});

describe("isNativeBotCommand", () => {
  const providers = [
    account("codex", "codex", ["compact", "goal", "feedback"]),
    account("agy", "antigravity", ["goal", "logout"]),
  ];
  const runs = (instanceId: string, text: string, attachments: ReadonlyArray<string> = []) =>
    isNativeBotCommand({ text, attachments }, providers, instanceId, "/repo");

  it("never lets a bot sign its account out", () => {
    expect(runs("agy", "/goal ship it")).toBe(true);
    for (const text of ["/logout", " /Logout now"]) expect(runs("agy", text)).toBe(false);
  });

  it("follows what Stego carries out for Codex, which is nothing once a file is attached", () => {
    for (const text of ["/goal ship it", "/compact"]) expect(runs("codex", text)).toBe(true);
    expect(runs("codex", "/feedback")).toBe(false);
    expect(runs("codex", "/goal ship it", ["screenshot.png"])).toBe(false);
    expect(runs("agy", "/goal ship it", ["screenshot.png"])).toBe(true);
  });
});

describe("renamedStegoCommand", () => {
  const own = ["swarm", "plan"];

  it("gives a name the provider lacks its new form and keeps the rest of the draft", () => {
    expect(renamedStegoCommand(" /Swarm fix /plan\nand tests", own, new Set())).toEqual({
      name: "swarm",
      text: "/stgswarm fix /plan\nand tests",
    });
  });

  it("leaves a draft alone when the name is the provider's, unknown, or not at the start", () => {
    expect(renamedStegoCommand("/swarm fix", own, new Set(["swarm"]))).toBeNull();
    expect(renamedStegoCommand("/swarm fix", own, null)).toBeNull();
    for (const text of ["/stgswarm fix", "/plan/file.md", "/deploy", "run /swarm"])
      expect(renamedStegoCommand(text, own, new Set(["compact"]))).toBeNull();
  });
});
