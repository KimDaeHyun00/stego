import { describe, expect, it } from "vite-plus/test";

import {
  HARNESS_SLASH_COMMANDS,
  expandHarnessSlashCommand,
  isHarnessSlashCommand,
  parseHarnessSlashCommand,
  parseSwarmSlashCommand,
} from "./harnessSlashCommands";

describe("harnessSlashCommands", () => {
  it("exposes the three built-in harness slash commands in order", () => {
    expect(HARNESS_SLASH_COMMANDS.map((entry) => entry.command)).toEqual([
      "grill-me",
      "plan",
      "review",
    ]);
    expect(HARNESS_SLASH_COMMANDS.map((entry) => entry.insertionText)).toEqual([
      "/grill-me ",
      "/plan ",
      "/review ",
    ]);
  });

  it("checks harness slash command membership", () => {
    expect(isHarnessSlashCommand("grill-me")).toBe(true);
    expect(isHarnessSlashCommand("plan")).toBe(true);
    expect(isHarnessSlashCommand("review")).toBe(true);
    expect(isHarnessSlashCommand("swarm")).toBe(false);
    expect(isHarnessSlashCommand("model")).toBe(false);
  });

  describe("parseHarnessSlashCommand", () => {
    it("parses commands with and without arguments, case-insensitively", () => {
      expect(parseHarnessSlashCommand("/grill-me")).toEqual({
        command: "grill-me",
        argument: "",
      });
      expect(parseHarnessSlashCommand("  /GRILL-ME   결제 플로우 설계  ")).toEqual({
        command: "grill-me",
        argument: "결제 플로우 설계",
      });
      expect(parseHarnessSlashCommand("/plan\n1. API 정리\n2. UI 반영")).toEqual({
        command: "plan",
        argument: "1. API 정리\n2. UI 반영",
      });
      expect(parseHarnessSlashCommand("/Review apps/web/src/components/bots")).toEqual({
        command: "review",
        argument: "apps/web/src/components/bots",
      });
    });

    it("ignores non-matching commands, partial prefixes, and mid-sentence tokens", () => {
      expect(parseHarnessSlashCommand("")).toBeNull();
      expect(parseHarnessSlashCommand("plain prompt")).toBeNull();
      expect(parseHarnessSlashCommand("/model gpt-5")).toBeNull();
      expect(parseHarnessSlashCommand("/swarm build everything")).toBeNull();
      expect(parseHarnessSlashCommand("/planner do X")).toBeNull();
      expect(parseHarnessSlashCommand("/reviewing PR")).toBeNull();
      expect(parseHarnessSlashCommand("/grill-me-now")).toBeNull();
      expect(parseHarnessSlashCommand("/plan/file.md")).toBeNull();
      expect(parseHarnessSlashCommand("Please /review this")).toBeNull();
    });
  });

  describe("expandHarnessSlashCommand", () => {
    it("leaves non-harness prompts untouched", () => {
      expect(expandHarnessSlashCommand("Hello world")).toBe("Hello world");
      expect(expandHarnessSlashCommand("  /model  ")).toBe("  /model  ");
      expect(expandHarnessSlashCommand("/swarm split work")).toBe("/swarm split work");
    });

    it("expands /grill-me into a structured interview prompt in the user's language", () => {
      const withTopic = expandHarnessSlashCommand("/grill-me 스웜 권한 정책 설계");
      expect(withTopic).toContain("Do not edit any files");
      expect(withTopic).toContain("ONE concise question per turn");
      expect(withTopic).toContain("recommended default");
      expect(withTopic).toContain("same language the user used");
      expect(withTopic).toContain("스웜 권한 정책 설계");

      const withoutTopic = expandHarnessSlashCommand("/grill-me");
      expect(withoutTopic).toContain("current conversation context and workspace changes");
    });

    it("expands /plan into a read-only planning prompt", () => {
      const withTopic = expandHarnessSlashCommand("/plan Add offline cache");
      expect(withTopic).toContain("Do not modify any files yet");
      expect(withTopic).toContain("Step-by-step implementation plan");
      expect(withTopic).toContain("risks");
      expect(withTopic).toContain("Verification");
      expect(withTopic).toContain("Add offline cache");

      const withoutTopic = expandHarnessSlashCommand("/plan   ");
      expect(withoutTopic).toContain("current conversation context and recent workspace state");
    });

    it("expands /review into a senior reviewer prompt citing file paths", () => {
      const withTarget = expandHarnessSlashCommand("/review BotDetailView.tsx 변경사항");
      expect(withTarget).toContain("senior reviewer");
      expect(withTarget).toContain("regressions");
      expect(withTarget).toContain("UX");
      expect(withTarget).toContain("test coverage");
      expect(withTarget).toContain("exact file path");
      expect(withTarget).toContain("BotDetailView.tsx 변경사항");

      const withoutTarget = expandHarnessSlashCommand("/review");
      expect(withoutTarget).toContain("uncommitted workspace changes");
    });

    it("is idempotent on already expanded prompts", () => {
      const expanded = expandHarnessSlashCommand("/plan refactor router");
      expect(expandHarnessSlashCommand(expanded)).toBe(expanded);
    });
  });

  describe("parseSwarmSlashCommand", () => {
    it("parses /swarm with and without a goal", () => {
      expect(parseSwarmSlashCommand("/swarm")).toEqual({ goal: "" });
      expect(parseSwarmSlashCommand("  /SWARM   병렬로 테스트 고쳐줘\n세부조건 포함 ")).toEqual({
        goal: "병렬로 테스트 고쳐줘\n세부조건 포함",
      });
    });

    it("rejects non-swarm input and lookalike tokens", () => {
      expect(parseSwarmSlashCommand("run swarm")).toBeNull();
      expect(parseSwarmSlashCommand("/swarms test")).toBeNull();
      expect(parseSwarmSlashCommand("/swarm/run")).toBeNull();
      expect(parseSwarmSlashCommand("/plan /swarm")).toBeNull();
    });
  });
});
