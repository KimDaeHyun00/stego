// @effect-diagnostics nodeBuiltinImport:off - offline CLI reading only the two supplied result files.
import * as NodeFS from "node:fs";
import * as Schema from "effect/Schema";

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Attempt = Schema.Struct({
  id: Schema.String,
  sample: count,
  model: Schema.String,
  surface: Schema.optionalKey(Schema.Literals(["bot", "chat", "plain"])),
  maxSteps: count,
  passed: Schema.Boolean,
  steps: count,
  inputTokens: count,
  outputTokens: count,
  cacheRead: count,
  cacheWrite: count,
  repeatedCalls: count,
  error: Schema.optionalKey(Schema.String),
});
const parse = Schema.decodeUnknownSync(Schema.fromJsonString(Attempt));
type Row = typeof Attempt.Type;

function group(rows: readonly Row[]) {
  const cases = new Map<string, Row[]>();
  for (const row of rows) {
    const attempts = cases.get(row.id) ?? [];
    if (attempts.some((a) => a.sample === row.sample))
      throw new Error("Duplicate sample for " + row.id);
    attempts.push(row);
    cases.set(row.id, attempts);
  }
  return cases;
}

function summarize(rows: readonly Row[]) {
  return {
    passed: rows.filter((r) => r.passed).length,
    errors: rows.filter((r) => r.error !== undefined).length,
    steps: rows.reduce((n, r) => n + r.steps, 0),
    repeats: rows.reduce((n, r) => n + r.repeatedCalls, 0),
    tokens: rows.reduce(
      (n, r) => n + r.inputTokens + r.outputTokens + r.cacheRead + r.cacheWrite,
      0,
    ),
  };
}

// Compare by task so improvements on easy cases cannot hide a regression elsewhere.
export function compare(before: readonly Row[], after: readonly Row[]) {
  const base = group(before),
    candidate = group(after);
  if (!base.size || base.size !== candidate.size)
    throw new Error("Expected matching nonempty cases");
  return Array.from(base, ([id, rows]) => {
    const next = candidate.get(id);
    if (
      !next ||
      next.length !== rows.length ||
      rows.some((r) => !next.some((n) => n.sample === r.sample)) ||
      [...rows, ...next].some((r) => r.maxSteps !== rows[0]!.maxSteps) ||
      rows.some((r) => r.model !== rows[0]!.model || r.surface !== rows[0]!.surface) ||
      next.some((r) => r.model !== next[0]!.model || r.surface !== next[0]!.surface)
    )
      throw new Error("Incompatible samples for " + id);
    const old = summarize(rows),
      current = summarize(next);
    const regression =
      current.passed < old.passed ||
      current.errors > 0 ||
      current.passed * 2 <= next.length ||
      current.repeats > old.repeats ||
      current.steps > old.steps ||
      current.tokens > old.tokens;
    const improved =
      current.passed > old.passed ||
      current.repeats < old.repeats ||
      current.tokens < old.tokens ||
      current.steps < old.steps;
    const recommend = !regression && improved && rows.length >= 3 && !old.errors;
    return {
      id,
      samples: rows.length,
      baselineSurface: rows[0]!.surface,
      candidateSurface: next[0]!.surface,
      baseline: rows[0]!.model,
      candidate: next[0]!.model,
      old,
      current,
      regression,
      recommend: recommend && rows[0]!.surface === next[0]!.surface ? next[0]!.model : null,
    };
  });
}

if (import.meta.main) {
  const read = (file: string) =>
    NodeFS.readFileSync(file, "utf8")
      .trim()
      .split(/\r?\n/u)
      .map((line) => parse(line));
  const [a, b] = process.argv.slice(2);
  if (!a || !b) throw new Error("Pass baseline and candidate results.jsonl files.");
  const results = compare(read(a), read(b));
  process.stdout.write(JSON.stringify(results, null, 2) + "\n");
  if (results.some((r) => r.regression)) process.exitCode = 1;
}
