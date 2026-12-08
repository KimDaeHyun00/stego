#!/usr/bin/env node
/* oxlint-disable stego/namespace-node-imports -- conformance utility, not product code. */
/**
 * Cross-check Rust incremental scanning against the production TypeScript transcript reader.
 * The harness replays deterministic random byte-split append sequences through both implementations
 * and compares canonical committed/tail/malformed/position JSON field-by-field.
 */
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { fileURLToPath } from "node:url";

import { TEST_FORMATS } from "../../../apps/server/src/usage/usageTestFormats.ts";
import { readTranscriptRecords } from "../../../apps/server/src/usage/usageTranscriptReader.ts";
import { dedupeWithinFile } from "../../../apps/server/src/usage/usageScanCache.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const corpus = path.join(repo, "crates/transcript-corpus");
const windowsBinary = path.join(repo, "crates/target/debug/scan_oracle.exe");
const binary = fs.existsSync(windowsBinary)
  ? windowsBinary
  : path.join(repo, "crates/target/debug/scan_oracle");
if (!fs.existsSync(binary)) {
  console.error(
    `missing ${binary}; run: cargo build --manifest-path crates/Cargo.toml -p transcript-scan --bin scan_oracle`,
  );
  process.exit(2);
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => key !== "fileId" && value[key] !== undefined)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  }
  return value;
}
const canonText = (value) => JSON.stringify(canonical(value));

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}
function splitPlan(length, count, seed) {
  if (length < 2) return [];
  const random = rng(seed);
  const points = new Set();
  for (let attempts = 0; points.size < count && attempts < 256; attempts += 1) {
    points.add(1 + Math.floor(random() * (length - 1)));
  }
  return [...points].sort((a, b) => a - b);
}

function rustScan(file, provider, position, tempDir) {
  const args = [file, "--provider", provider];
  if (position) {
    const resumePath = path.join(tempDir, "resume-position.json");
    fs.writeFileSync(resumePath, JSON.stringify(position));
    args.push("--resume", resumePath);
  }
  return JSON.parse(execFileSync(binary, args, { encoding: "utf8" }));
}
async function tsScan(file, provider, position) {
  const result = await readTranscriptRecords(file, TEST_FORMATS[provider], position);
  if (result === null) throw new Error(`TS reader returned null for ${file}`);
  return result;
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "stego-append-parity-"));
const failures = [];
let fixtureCount = 0;
let scenarioCount = 0;
let appendSteps = 0;
let resumedScans = 0;
let fallbackScans = 0;
let wholeComparisons = 0;

for (const provider of Object.keys(TEST_FORMATS).sort()) {
  const fixtureDir = path.join(corpus, "fixtures", provider);
  if (!fs.existsSync(fixtureDir)) continue;
  for (const name of fs
    .readdirSync(fixtureDir)
    .filter((x) => x.endsWith(".jsonl"))
    .sort()) {
    fixtureCount += 1;
    const bytes = fs.readFileSync(path.join(fixtureDir, name));
    for (let scenario = 0; scenario < 2; scenario += 1) {
      scenarioCount += 1;
      const label = `${provider}/${name}#${scenario}`;
      const parts = 1 + (scenario % 3);
      const cuts = splitPlan(bytes.length, parts, 0x5eed + fixtureCount * 257 + scenario);
      const points = [...cuts, bytes.length];
      const file = path.join(temp, `${provider}-${fixtureCount}-${scenario}.jsonl`);
      fs.writeFileSync(file, bytes.subarray(0, points[0]));

      try {
        let tsLatest = await tsScan(file, provider);
        let rsLatest = rustScan(file, provider, null, temp);
        wholeComparisons += 1;
        if (canonText(tsLatest) !== canonText(rsLatest))
          failures.push(`${label}: initial whole scan mismatch`);
        let tsCommitted = [...tsLatest.records];
        let rsCommitted = [...rsLatest.records];
        let tsPosition = tsLatest.position;
        let rsPosition = rsLatest.position;
        let consumed = points[0];
        for (const end of points.slice(1)) {
          fs.appendFileSync(file, bytes.subarray(consumed, end));
          consumed = end;
          appendSteps += 1;
          tsLatest = await tsScan(file, provider, tsPosition);
          rsLatest = rustScan(file, provider, rsPosition, temp);
          if (tsLatest.resumed) tsCommitted.push(...tsLatest.records);
          else tsCommitted = [...tsLatest.records];
          if (rsLatest.resumed) rsCommitted.push(...rsLatest.records);
          else rsCommitted = [...rsLatest.records];
          if (rsLatest.resumed) resumedScans += 1;
          else fallbackScans += 1;
          tsPosition = tsLatest.position;
          rsPosition = rsLatest.position;
        }

        const tsWhole = await tsScan(file, provider);
        const rsWhole = rustScan(file, provider, null, temp);
        wholeComparisons += 1;
        const tsFinal = {
          records: tsCommitted,
          scanCacheCommittedRecords: dedupeWithinFile(tsCommitted),
          tailRecords: tsLatest.tailRecords,
          malformedRecords: tsLatest.malformedRecords,
          position: tsLatest.position,
        };
        const rsFinal = {
          records: rsCommitted,
          scanCacheCommittedRecords: dedupeWithinFile(rsCommitted),
          tailRecords: rsLatest.tailRecords,
          malformedRecords: rsLatest.malformedRecords,
          position: rsLatest.position,
        };
        if (canonText(tsWhole) !== canonText(rsWhole))
          failures.push(`${label}: final whole scan mismatch`);
        if (canonText(tsFinal) !== canonText(rsFinal)) {
          failures.push(`${label}: incremental assembled result mismatch`);
          fs.writeFileSync(
            path.join(temp, "ts-final.json"),
            JSON.stringify(canonical(tsFinal), null, 2),
          );
          fs.writeFileSync(
            path.join(temp, "rs-final.json"),
            JSON.stringify(canonical(rsFinal), null, 2),
          );
        }
        if (
          canonText(rsFinal) !==
          canonText({
            records: rsWhole.records,
            scanCacheCommittedRecords: dedupeWithinFile(rsWhole.records),
            tailRecords: rsWhole.tailRecords,
            malformedRecords: rsWhole.malformedRecords,
            position: rsWhole.position,
          })
        )
          failures.push(`${label}: Rust incremental result differs from Rust whole parse`);
      } catch (error) {
        failures.push(`${label}: ${error.stack ?? error}`);
      }
    }
  }
}

// Compressed input must never resume even when a caller supplies a plausible plain-file position.
const compressedPath = path.join(temp, "compressed.jsonl.zst");
const plain = fs.readFileSync(path.join(corpus, "fixtures/claude/01_basic_single_record.jsonl"));
fs.writeFileSync(compressedPath, zlib.zstdCompressSync(plain));
const tsCompressed = await tsScan(compressedPath, "claude");
const rsCompressed = rustScan(compressedPath, "claude", rsCompressedPositionSeed(), temp);
function rsCompressedPositionSeed() {
  const seedFile = path.join(temp, "seed.jsonl");
  fs.writeFileSync(seedFile, plain);
  return rustScan(seedFile, "claude", null, temp).position;
}
if (canonText(tsCompressed) !== canonText(rsCompressed)) failures.push("compressed scan mismatch");
if (
  rsCompressed.resumed ||
  rsCompressed.position.resumeOffset !== 0 ||
  rsCompressed.position.guardLength !== 0
) {
  failures.push("compressed input incorrectly resumed");
}

console.log(
  `append parity: ${fixtureCount} fixtures, ${scenarioCount} scenarios, ${appendSteps} append steps, ` +
    `${resumedScans} resumed + ${fallbackScans} fallback Rust scans, ${wholeComparisons} whole-file comparisons`,
);
if (failures.length > 0) {
  console.error(
    `append parity failures (${failures.length}):\n${failures.slice(0, 20).join("\n")}`,
  );
  console.error(`artifacts: ${temp}`);
  process.exit(1);
}
fs.rmSync(temp, { recursive: true, force: true });
console.log("append parity: zero diffs");
