#!/usr/bin/env node
/* oxlint-disable stego/namespace-node-imports -- vendored fixture-generation utility, not product code. */
/**
 * Corpus integrity checker.
 *
 * Most fixture lines must be standalone JSON. The only exceptions are the deliberately
 * malformed/noise lines listed below; they exist because production transcripts contain them.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const fixtureRoot = path.join(root, "fixtures");
const expectedRoot = path.join(root, "expected");

const UNTERMINATED = new Set([
  "claude/09_unterminated_tail.jsonl",
  "codex/15_long_line_and_unterminated_tail.jsonl",
  "grok/02_edges_and_unterminated_tail.jsonl",
  "pi/02_unterminated_tail.jsonl",
  "muse/02_unterminated_tail.jsonl",
]);

// 1-based physical JSONL line numbers. Blank and whitespace-only lines count as malformed here.
const INTENTIONAL_NON_JSON_LINES = new Map([
  ["claude/08_malformed_and_noise.jsonl", new Set([2, 3, 4, 5, 6])],
  ["codex/13_malformed_shapes_and_recovery.jsonl", new Set([9])],
]);

const LARGE_SESSIONS = new Map([
  ["claude/14_realistic_session.jsonl", [200, 500]],
  ["codex/16_realistic_session.jsonl", [200, 500]],
]);

let failures = 0;
let checkedLines = 0;
let checkedFiles = 0;
let intentionalBadLines = 0;

function fail(message) {
  failures += 1;
  console.error(`FAIL ${message}`);
}

function logicalLines(text) {
  const lines = text.split("\n");
  if (text.endsWith("\n")) lines.pop();
  return lines.map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
}

for (const provider of ["claude", "codex", "grok", "pi", "muse"]) {
  const dir = path.join(fixtureRoot, provider);
  const names = (await fs.readdir(dir)).filter((name) => name.endsWith(".jsonl")).sort();
  const expectedCounts = { claude: 14, codex: 16, grok: 2, pi: 2, muse: 2 };
  if (names.length !== expectedCounts[provider])
    fail(`expected ${expectedCounts[provider]} ${provider} fixtures, found ${names.length}`);

  for (const name of names) {
    checkedFiles += 1;
    const rel = `${provider}/${name}`;
    const filePath = path.join(dir, name);
    const bytes = await fs.readFile(filePath);
    if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      fail(`${rel}: UTF-8 BOM is present`);
    }

    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      fail(`${rel}: invalid UTF-8 (${error.message})`);
      continue;
    }

    const shouldTerminate = !UNTERMINATED.has(rel);
    if (bytes.length > 0 && (bytes[bytes.length - 1] === 0x0a) !== shouldTerminate) {
      fail(
        `${rel}: final-newline mismatch (expected ${shouldTerminate ? "terminated" : "unterminated"})`,
      );
    }

    const lines = logicalLines(text);
    checkedLines += lines.length;
    const allowedBad = INTENTIONAL_NON_JSON_LINES.get(rel) ?? new Set();
    const seenBad = new Set();
    lines.forEach((line, index) => {
      const lineNumber = index + 1;
      try {
        JSON.parse(line);
        if (allowedBad.has(lineNumber))
          fail(`${rel}:${lineNumber}: expected intentional non-JSON line, but it parsed`);
      } catch {
        if (!allowedBad.has(lineNumber)) {
          fail(`${rel}:${lineNumber}: unexpected non-JSON line`);
        } else {
          seenBad.add(lineNumber);
          intentionalBadLines += 1;
        }
      }
    });
    for (const lineNumber of allowedBad) {
      if (!seenBad.has(lineNumber))
        fail(`${rel}:${lineNumber}: documented intentional non-JSON line is missing`);
    }

    if (rel === "claude/10_unicode_and_crlf.jsonl" && !text.endsWith("\r\n")) {
      fail(`${rel}: CRLF fixture must end with CRLF`);
    }
    if (
      rel === "claude/10_unicode_and_crlf.jsonl" &&
      text
        .split("\n")
        .slice(0, -1)
        .some((line) => !line.endsWith("\r"))
    ) {
      fail(`${rel}: every committed line must use CRLF`);
    }

    const largeRange = LARGE_SESSIONS.get(rel);
    if (largeRange && (lines.length < largeRange[0] || lines.length > largeRange[1])) {
      fail(
        `${rel}: large session line count ${lines.length} outside ${largeRange[0]}-${largeRange[1]}`,
      );
    }

    const expectedPath = path.join(
      expectedRoot,
      provider,
      name.replace(/\.jsonl$/, ".expected.json"),
    );
    try {
      const expectedBytes = await fs.readFile(expectedPath);
      const expected = JSON.parse(expectedBytes.toString("utf8"));
      const digest = crypto.createHash("sha256").update(bytes).digest("hex");
      if (expected.inputSha256 !== digest) fail(`${rel}: expected-file inputSha256 is stale`);
      if (expected.inputBytes !== bytes.length) fail(`${rel}: expected-file inputBytes is stale`);
    } catch (error) {
      fail(`${rel}: missing or invalid expected JSON (${error.message})`);
    }
  }
}

console.log(
  `checked ${checkedFiles} fixtures, ${checkedLines} physical lines, ` +
    `${intentionalBadLines} documented non-JSON noise lines`,
);
if (failures > 0) {
  console.error(`${failures} validation failure(s)`);
  process.exit(1);
}
console.log("fixture validation passed");
