#!/usr/bin/env node
/* oxlint-disable stego/namespace-node-imports -- vendored fixture-generation utility, not product code. */
/**
 * Regenerate golden parser outputs with the production TypeScript reader as oracle.
 * This writes deterministic, recursively key-sorted JSON so fixture diffs are semantic.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(root, "../..");
const { TEST_FORMATS } = await import(
  pathToFileURL(path.join(repo, "apps/server/src/usage/usageTestFormats.ts")).href
);
const { readTranscriptRecords } = await import(
  pathToFileURL(path.join(repo, "apps/server/src/usage/usageTranscriptReader.ts")).href
);
const { dedupeWithinFile } = await import(
  pathToFileURL(path.join(repo, "apps/server/src/usage/usageScanCache.ts")).href
);

function stable(value) {
  if (Array.isArray(value)) return value.map(stable);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .filter((key) => value[key] !== undefined)
        .sort()
        .map((key) => [key, stable(value[key])]),
    );
  }
  return value;
}

let written = 0;
for (const provider of Object.keys(TEST_FORMATS).sort()) {
  const fixtureDir = path.join(root, "fixtures", provider);
  const expectedDir = path.join(root, "expected", provider);
  let names;
  try {
    names = (await fs.readdir(fixtureDir)).filter((name) => name.endsWith(".jsonl")).sort();
  } catch {
    continue;
  }
  await fs.mkdir(expectedDir, { recursive: true });
  for (const name of names) {
    const relative = `fixtures/${provider}/${name}`;
    const filePath = path.join(fixtureDir, name);
    const bytes = await fs.readFile(filePath);
    const parsed = await readTranscriptRecords(filePath, TEST_FORMATS[provider]);
    if (parsed === null) throw new Error(`oracle failed to read ${relative}`);
    const position = { ...parsed.position };
    delete position.fileId;
    const document = {
      schema: "t3-transcript-usage-conformance/v1",
      provider,
      fixture: relative,
      inputBytes: bytes.length,
      inputSha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      records: parsed.records,
      tailRecords: parsed.tailRecords,
      malformedRecords: parsed.malformedRecords,
      scanCacheCommittedRecords: dedupeWithinFile(parsed.records),
      position,
      resumed: parsed.resumed,
    };
    const expectedPath = path.join(expectedDir, name.replace(/\.jsonl$/, ".expected.json"));
    await fs.writeFile(expectedPath, `${JSON.stringify(stable(document), null, 2)}\n`);
    written += 1;
    console.log(`wrote ${path.relative(root, expectedPath)}`);
  }
}
console.log(`generated ${written} expected documents`);
