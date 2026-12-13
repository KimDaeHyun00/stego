// @effect-diagnostics nodeBuiltinImport:off - Static source scanning stays synchronous and dependency-free.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

const root = NodePath.resolve(import.meta.dirname, "..");

const MOBILE_EXEMPT_THREAD_COMMANDS = new Map(
  Object.entries({
    armTitleRegeneration: "internal backing command; user surfaces call regenerateTitle",
    create: "draft creation owns thread creation before a thread row exists",
    linkIssue: "mobile does not have an issue-linking surface",
    unlinkIssue: "mobile does not have an issue-linking surface",
    setToolOverrides: "tool overrides are not editable on either client surface",
    revertCheckpoint: "mobile does not expose checkpoint restore",
    stopSession: "mobile does not expose provider session stop",
  }),
);

const REQUIRED_THREAD_TRIAGE_COMMANDS = [
  "markUnread",
  "archive",
  "unarchive",
  "pin",
  "unpin",
  "settle",
  "unsettle",
  "snooze",
  "unsnooze",
  "delete",
] as const;

const objectBlock = (source: string, declaration: string) => {
  const start = source.indexOf(declaration);
  if (start < 0) throw new Error(`Missing ${declaration}`);
  const end = source.indexOf("\n  };", start);
  if (end < 0) throw new Error(`Unterminated ${declaration}`);
  return source.slice(start, end);
};

const topLevelKeys = (block: string) =>
  [...block.matchAll(/^    ([A-Za-z_$][\w$]*):/gm)].map((match) => match[1]!);

const readSourceTree = (relative: string) => {
  const chunks: Array<string> = [];
  const walk = (directory: string) => {
    for (const entry of NodeFS.readdirSync(directory, { withFileTypes: true })) {
      const path = NodePath.join(directory, entry.name);
      if (entry.isDirectory()) {
        walk(path);
      } else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.(?:test|spec)\.tsx?$/.test(entry.name)) {
        chunks.push(NodeFS.readFileSync(path, "utf8"));
      }
    }
  };
  walk(NodePath.join(root, relative));
  return chunks.join("\n");
};

const commandKeys = () => {
  const source = NodeFS.readFileSync(
    NodePath.join(root, "packages/client-runtime/src/state/threadCommands.ts"),
    "utf8",
  );
  return [
    ...new Set([
      ...topLevelKeys(objectBlock(source, "  const sent = {")),
      ...topLevelKeys(objectBlock(source, "  const commands = {")),
    ]),
  ].sort();
};

const usesCommand = (source: string, key: string) =>
  source.includes(`threadEnvironment.${key}`) || source.includes(`threadEnvironment?.${key}`);

describe("thread command surface parity", () => {
  it("keeps every non-exempt thread command wired in web and mobile", () => {
    const keys = commandKeys();
    for (const key of REQUIRED_THREAD_TRIAGE_COMMANDS) {
      expect(keys).toContain(key);
      expect(
        MOBILE_EXEMPT_THREAD_COMMANDS.has(key),
        `${key} is a user-facing triage command and must not be exempt`,
      ).toBe(false);
    }
    const unknownExemptions = [...MOBILE_EXEMPT_THREAD_COMMANDS.keys()].filter(
      (key) => !keys.includes(key),
    );
    expect(
      unknownExemptions.join(", "),
      `mobile exemptions for commands that no longer exist: ${unknownExemptions.join(", ")}`,
    ).toBe("");

    const surfaces = [
      ["web", readSourceTree("apps/web/src")],
      ["mobile", readSourceTree("apps/mobile/src")],
    ] as const;
    const missing: Array<string> = [];
    const staleExemptions: Array<string> = [];
    const mobile = surfaces[1][1];
    for (const key of keys) {
      if (MOBILE_EXEMPT_THREAD_COMMANDS.has(key)) {
        if (usesCommand(mobile, key)) staleExemptions.push(key);
        continue;
      }
      for (const [surface, source] of surfaces) {
        if (!usesCommand(source, key)) missing.push(`${key} missing from ${surface}`);
      }
    }

    expect(
      staleExemptions.join(", "),
      `stale mobile exemptions now wired in apps/mobile/src: ${staleExemptions.join(", ")}`,
    ).toBe("");
    expect(
      missing.join("\n"),
      `thread command surface parity failures:\n${missing.join("\n")}`,
    ).toBe("");
  });
});
