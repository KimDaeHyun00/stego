import { describe, expect, it } from "vite-plus/test";

import {
  HARNESS_SLASH_COMMANDS,
  collapseHarnessPrompt,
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
    expect(HARNESS_SLASH_COMMANDS.map((entry) => entry.slashLabel)).toEqual([
      "/stggrill-me",
      "/stgplan",
      "/stgreview",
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
      expect(parseHarnessSlashCommand("/stggrill-me")).toEqual({
        command: "grill-me",
        argument: "",
      });
      expect(parseHarnessSlashCommand("  /stgGRILL-ME   결제 플로우 설계  ")).toEqual({
        command: "grill-me",
        argument: "결제 플로우 설계",
      });
      expect(parseHarnessSlashCommand("/stgplan\n1. API 정리\n2. UI 반영")).toEqual({
        command: "plan",
        argument: "1. API 정리\n2. UI 반영",
      });
      expect(parseHarnessSlashCommand("/stgReview apps/web/src/components/bots")).toEqual({
        command: "review",
        argument: "apps/web/src/components/bots",
      });
    });

    it("ignores non-matching commands, partial prefixes, and mid-sentence tokens", () => {
      expect(parseHarnessSlashCommand("")).toBeNull();
      expect(parseHarnessSlashCommand("plain prompt")).toBeNull();
      expect(parseHarnessSlashCommand("/model gpt-5")).toBeNull();
      expect(parseHarnessSlashCommand("/plan do X")).toBeNull();
      expect(parseHarnessSlashCommand("/stgswarm build everything")).toBeNull();
      expect(parseHarnessSlashCommand("/stgplanner do X")).toBeNull();
      expect(parseHarnessSlashCommand("/stgreviewing PR")).toBeNull();
      expect(parseHarnessSlashCommand("/stggrill-me-now")).toBeNull();
      expect(parseHarnessSlashCommand("/stgplan/file.md")).toBeNull();
      expect(parseHarnessSlashCommand("Please /stgreview this")).toBeNull();
    });
  });

  describe("expandHarnessSlashCommand", () => {
    it("leaves non-harness prompts untouched", () => {
      expect(expandHarnessSlashCommand("Hello world")).toBe("Hello world");
      expect(expandHarnessSlashCommand("  /model  ")).toBe("  /model  ");
      expect(expandHarnessSlashCommand("/stgswarm split work")).toBe("/stgswarm split work");
    });

    it("expands /stggrill-me into a structured interview prompt in the user's language", () => {
      const withTopic = expandHarnessSlashCommand("/stggrill-me 스웜 권한 정책 설계");
      expect(withTopic).toContain("Do not edit any files");
      expect(withTopic).toContain("ONE concise question per turn");
      expect(withTopic).toContain("recommended default");
      expect(withTopic).toContain("same language the user used");
      expect(withTopic).toContain("스웜 권한 정책 설계");

      const withoutTopic = expandHarnessSlashCommand("/stggrill-me");
      expect(withoutTopic).toContain("current conversation context and workspace changes");
    });

    it("expands /stgplan into a read-only planning prompt", () => {
      const withTopic = expandHarnessSlashCommand("/stgplan Add offline cache");
      expect(withTopic).toContain("Do not modify any files yet");
      expect(withTopic).toContain("Step-by-step implementation plan");
      expect(withTopic).toContain("risks");
      expect(withTopic).toContain("Verification");
      expect(withTopic).toContain("Add offline cache");

      const withoutTopic = expandHarnessSlashCommand("/stgplan   ");
      expect(withoutTopic).toContain("current conversation context and recent workspace state");
    });

    it("expands /stgreview into a senior reviewer prompt citing file paths", () => {
      const withTarget = expandHarnessSlashCommand("/stgreview BotDetailView.tsx 변경사항");
      expect(withTarget).toContain("senior reviewer");
      expect(withTarget).toContain("regressions");
      expect(withTarget).toContain("UX");
      expect(withTarget).toContain("test coverage");
      expect(withTarget).toContain("exact file path");
      expect(withTarget).toContain("BotDetailView.tsx 변경사항");

      const withoutTarget = expandHarnessSlashCommand("/stgreview");
      expect(withoutTarget).toContain("uncommitted workspace changes");
    });

    it("is idempotent on already expanded prompts", () => {
      const expanded = expandHarnessSlashCommand("/stgplan refactor router");
      expect(expandHarnessSlashCommand(expanded)).toBe(expanded);
    });
  });

  describe("collapseHarnessPrompt", () => {
    it("gives back what the user typed", () => {
      for (const text of ["/stgplan", "/stgplan refactor\n/review the router", "/stggrill-me x"])
        expect(collapseHarnessPrompt(expandHarnessSlashCommand(text))).toBe(text);
      expect(collapseHarnessPrompt("plain prompt")).toBe("plain prompt");
    });

    it("keeps the old name of prompts stored under it", () => {
      const stored = (text: string) =>
        expandHarnessSlashCommand(text).replace("[Harness Mode: stg", "[Harness Mode: /");
      expect(collapseHarnessPrompt(stored("/stgreview"))).toBe("/review");
      expect(collapseHarnessPrompt(stored("/stgplan the login page"))).toBe("/plan the login page");
    });
  });

  describe("parseSwarmSlashCommand", () => {
    it("parses /stgswarm with and without a goal", () => {
      expect(parseSwarmSlashCommand("/stgswarm")).toEqual({ goal: "" });
      expect(parseSwarmSlashCommand("  /stgSWARM   병렬로 테스트 고쳐줘\n세부조건 포함 ")).toEqual({
        goal: "병렬로 테스트 고쳐줘\n세부조건 포함",
      });
    });

    it("rejects non-swarm input and lookalike tokens", () => {
      expect(parseSwarmSlashCommand("run swarm")).toBeNull();
      expect(parseSwarmSlashCommand("/swarm test")).toBeNull();
      expect(parseSwarmSlashCommand("/stgswarms test")).toBeNull();
      expect(parseSwarmSlashCommand("/stgswarm/run")).toBeNull();
      expect(parseSwarmSlashCommand("/stgplan /stgswarm")).toBeNull();
    });
  });
});
