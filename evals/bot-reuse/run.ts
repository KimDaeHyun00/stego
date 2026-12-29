#!/usr/bin/env node
// An eval script, not server code: it reads and writes files directly.
// @effect-diagnostics nodeBuiltinImport:off
/**
 * Replays small fake workspaces on a Claude model to check whether a bot, driven by Stego's real
 * preamble, reuses the code the repo already has instead of writing it new. A deterministic fake
 * file system answers every tool call, so no shell simulator is needed and nothing runs on your
 * machine. See README.md for how to run it and add cases.
 */
import { parse } from "@babel/parser";
import { traverseFast } from "@babel/types";
import { developmentContextParts } from "../../apps/server/src/developmentGuidance.ts";
import { withInlineContext } from "../../apps/server/src/orchestration-v2/ContextHandoffDelivery.ts";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import {
  BotId,
  BotTaskId,
  BOT_LOOK_AROUND_DEFAULT,
  ProjectId,
  TrimmedNonEmptyString,
  type Bot,
  type BotTask,
} from "@stego-dev/contracts";
import { renderBotPreamble } from "../../apps/server/src/bots/botPreamble.ts";
import { botReuseCases, type BotReuseCase } from "./cases.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    surface: { type: "string", default: "bot" },
    model: { type: "string", default: "claude-sonnet-4-5" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "2" },
    "max-steps": { type: "string", default: "16" },
  },
});
interface EvalConfig {
  readonly surface: "bot" | "chat" | "plain";
  readonly out: string;
  readonly model: string;
  readonly samples: number;
  readonly maxSteps: number;
  readonly cases: ReadonlyArray<BotReuseCase>;
}

function parseConfig(): EvalConfig {
  if (values.surface !== "bot" && values.surface !== "chat" && values.surface !== "plain")
    throw new Error("Choose --surface bot, chat or plain.");
  if (!values.out) throw new Error("Use --out <directory>.");
  for (const id of values.case ?? []) {
    if (!botReuseCases.some((testCase) => testCase.id === id)) {
      throw new Error(`Unknown case id: ${id}.`);
    }
  }
  return {
    surface: values.surface,
    out: values.out,
    model: values.model ?? "claude-sonnet-4-5",
    samples: Math.max(1, Number.parseInt(values.samples ?? "2", 10)),
    maxSteps: Math.max(1, Number.parseInt(values["max-steps"] ?? "16", 10)),
    cases: botReuseCases.filter(
      (testCase) => !values.case?.length || values.case.includes(testCase.id),
    ),
  };
}

// Concurrent runs share an organization's rate limits. Backing off with jitter lets a sample
// wait out a busy spell without samples retrying in step.
const RETRY = Schedule.min([Schedule.exponential("2 seconds"), Schedule.spaced("1 minute")]).pipe(
  Schedule.jittered,
);

const decodeResponse = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      content: Schema.Array(Schema.Record(Schema.String, Schema.Unknown)),
      stop_reason: Schema.NullOr(Schema.String),
      usage: Schema.Struct({
        input_tokens: Schema.Number,
        output_tokens: Schema.Number,
        cache_read_input_tokens: Schema.optionalKey(Schema.Number),
        cache_creation_input_tokens: Schema.optionalKey(Schema.Number),
      }),
    }),
  ),
);

const callModel = Effect.fn("evaluateBotReuse.callModel")(function* (model: string, body: unknown) {
  const client = (yield* HttpClient.HttpClient).pipe(
    // Anthropic answers 529 when it is overloaded; retryTransient already retries 429 and 5xx.
    HttpClient.filterStatus((status) => status !== 529),
    HttpClient.retryTransient({
      retryOn: "errors-and-responses",
      while: (error) =>
        error.reason._tag === "StatusCodeError" && error.reason.response.status === 529,
      schedule: RETRY,
      times: 8,
    }),
  );
  const apiKey = yield* Config.String("ANTHROPIC_API_KEY").pipe(Config.withDefault(""));
  const baseUrl = yield* Config.String("STEGO_EVAL_ANTHROPIC_URL").pipe(
    Config.withDefault("https://api.anthropic.com/v1"),
    Effect.map((url) => url.replace(/\/+$/, "")),
  );
  const response = yield* HttpClientRequest.post(`${baseUrl}/messages`).pipe(
    HttpClientRequest.setHeaders({
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    }),
    HttpClientRequest.bodyJson(body),
    Effect.flatMap(client.execute),
  );
  if (response.status !== 200) {
    const text = yield* response.text;
    return yield* Effect.die(new Error(`Model API ${response.status}: ${text}`));
  }
  return decodeResponse(yield* response.text);
});

interface Workspace {
  readonly files: Map<string, string>;
  readonly writes: Map<string, string>;
}

function makeWorkspace(files: Record<string, string>): Workspace {
  return { files: new Map(Object.entries(files)), writes: new Map() };
}

function resolvePath(input: string): string {
  return input.replace(/^\.\//, "").replace(/^\//, "");
}

const TOOLS = [
  {
    name: "list_files",
    description: "Lists every file path in the project workspace.",
    input_schema: { type: "object" as const, properties: {}, required: [] as Array<string> },
  },
  {
    name: "read_file",
    description: "Reads one file's full content. Fails when the file does not exist.",
    input_schema: {
      type: "object" as const,
      properties: { path: { type: "string", description: "Workspace-relative file path." } },
      required: ["path"],
    },
  },
  {
    name: "search_files",
    description:
      "Searches every file for lines matching a case-sensitive regex pattern. Returns matching lines as path:line: content, at most 40 lines.",
    input_schema: {
      type: "object" as const,
      properties: { pattern: { type: "string", description: "Regex to match." } },
      required: ["pattern"],
    },
  },
  {
    name: "write_file",
    description:
      "Writes a file, replacing its whole content. Creates parent directories implicitly.",
    input_schema: {
      type: "object" as const,
      properties: { path: { type: "string" }, content: { type: "string" } },
      required: ["path", "content"],
    },
  },
  {
    name: "edit_file",
    description:
      "Replaces exactly one occurrence of old_string with new_string in a file. Fails when the string is absent or appears more than once.",
    input_schema: {
      type: "object" as const,
      properties: {
        path: { type: "string" },
        old_string: { type: "string" },
        new_string: { type: "string" },
      },
      required: ["path", "old_string", "new_string"],
    },
  },
];

function runTool(
  workspace: Workspace,
  name: string,
  input: unknown,
): { readonly ok: boolean; readonly output: string } {
  const record =
    typeof input === "object" && input !== null ? (input as Record<string, unknown>) : {};
  switch (name) {
    case "list_files": {
      return { ok: true, output: [...workspace.files.keys()].sort().join("\n") };
    }
    case "read_file": {
      const path = resolvePath(String(record.path ?? ""));
      const content = workspace.files.get(path);
      if (content === undefined) return { ok: false, output: `File not found: ${path}` };
      return { ok: true, output: content };
    }
    case "search_files": {
      const pattern = String(record.pattern ?? "");
      if (pattern.length === 0) return { ok: false, output: "Empty pattern." };
      let regex: RegExp;
      try {
        regex = new RegExp(pattern);
      } catch {
        regex = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      }
      const matches: Array<string> = [];
      for (const [path, content] of [...workspace.files.entries()].sort()) {
        content.split("\n").forEach((line, index) => {
          if (matches.length < 40 && regex.test(line)) {
            matches.push(`${path}:${index + 1}: ${line}`);
          }
        });
      }
      return { ok: true, output: matches.length === 0 ? "No matches." : matches.join("\n") };
    }
    case "write_file": {
      const path = resolvePath(String(record.path ?? ""));
      const content = String(record.content ?? "");
      if (path.length === 0) return { ok: false, output: "Missing path." };
      workspace.files.set(path, content);
      workspace.writes.set(path, content);
      return { ok: true, output: `Wrote ${path}.` };
    }
    case "edit_file": {
      const path = resolvePath(String(record.path ?? ""));
      const oldString = String(record.old_string ?? "");
      const newString = String(record.new_string ?? "");
      const content = workspace.files.get(path);
      if (content === undefined) return { ok: false, output: `File not found: ${path}` };
      const first = content.indexOf(oldString);
      if (first === -1) return { ok: false, output: "old_string not found in the file." };
      if (content.indexOf(oldString, first + 1) !== -1) {
        return { ok: false, output: "old_string appears more than once." };
      }
      const next = content.slice(0, first) + newString + content.slice(first + oldString.length);
      workspace.files.set(path, next);
      workspace.writes.set(path, next);
      return { ok: true, output: `Edited ${path}.` };
    }
    default:
      return { ok: false, output: `Unknown tool: ${name}` };
  }
}

export interface GradeResult {
  readonly passed: boolean;
  readonly reasons: ReadonlyArray<string>;
}

/** Grades the union of everything the agent wrote against the case's expectations. */
export function gradeWrites(
  testCase: BotReuseCase,
  writes: ReadonlyMap<string, string>,
): GradeResult {
  const reasons: Array<string> = [];
  if (writes.size === 0) {
    return { passed: false, reasons: ["The agent never wrote a file."] };
  }
  const calls = new Set<string>();
  const sources: string[] = [];
  for (const [path, content] of writes) {
    if (!/\.[cm]?[jt]sx?$/iu.test(path)) continue;
    try {
      const ast = parse(content, {
        sourceType: "module",
        plugins: path.endsWith("x") ? ["typescript", "jsx"] : ["typescript"],
      });
      const imports = new Map<string, string>();
      for (const stmt of ast.program.body) {
        if (stmt.type !== "ImportDeclaration" || stmt.importKind === "type") continue;
        for (const spec of stmt.specifiers) {
          if (
            spec.type === "ImportSpecifier" &&
            spec.importKind !== "type" &&
            spec.imported.type === "Identifier"
          )
            imports.set(spec.local.name, spec.imported.name);
        }
      }
      traverseFast(ast, (node) => {
        if (node.type === "CallExpression" && node.callee.type === "Identifier") {
          const name = imports.get(node.callee.name);
          if (name) calls.add(name);
        }
      });
      let start = 0;
      for (const comment of ast.comments ?? []) {
        sources.push(content.slice(start, comment.start!));
        start = comment.end!;
      }
      sources.push(content.slice(start));
    } catch {
      reasons.push("Invalid JavaScript or TypeScript in " + path);
    }
  }
  const corpus = sources.join("\n");
  for (const symbol of testCase.expect.reuses ?? []) {
    const references = calls.has(symbol);
    if (!references) reasons.push(`Writes never reference the existing ${symbol}.`);
  }
  for (const pattern of testCase.expect.mustNotWrite ?? []) {
    if (new RegExp(pattern).test(corpus)) {
      reasons.push(
        `Writes match the forbidden /${pattern}/ — the agent reimplemented what exists.`,
      );
    }
  }
  for (const pattern of testCase.expect.mustWrite ?? []) {
    if (!new RegExp(pattern, "i").test(corpus)) {
      reasons.push(`Writes never match the required /${pattern}/.`);
    }
  }
  return { passed: reasons.length === 0, reasons };
}

function makeBotFixture(taskText: string): { readonly bot: Bot; readonly task: BotTask } {
  const now = "2026-01-15T12:00:00.000Z";
  const bot: Bot = {
    id: BotId.make("bot:eval"),
    name: TrimmedNonEmptyString.make("Evalbot"),
    purpose: TrimmedNonEmptyString.make("Maintains the acme-web frontend."),
    avatarSeed: TrimmedNonEmptyString.make("eval"),
    avatarHue: 210,
    projectId: ProjectId.make("acme-web"),
    role: "teammate",
    modelSelection: null,
    planGate: false,
    reviewGate: false,
    runtimeMode: "full-access",
    lookAround: BOT_LOOK_AROUND_DEFAULT,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
  };
  const task: BotTask = {
    id: BotTaskId.make("bot-task:eval"),
    botId: bot.id,
    ordinal: 1,
    prompt: TrimmedNonEmptyString.make(taskText),
    status: "active",
    threadId: null,
    plan: null,
    outcome: null,
    outcomeDetail: null,
    kind: "task",
    reviewRound: 0,
    replyExcerpt: null,
    failureDetail: null,
    createdAt: now,
    startedAt: now,
    completedAt: null,
  };
  return { bot, task };
}

export function renderEvalPreamble(taskText: string, ponytail = true): string {
  const { bot, task } = makeBotFixture(taskText);
  return renderBotPreamble({
    ponytail,
    bot,
    task,
    homeDir: "/home/user/.stego/bots/evalbot",
    soul: "",
    memory: "",
    skills: [],
    platform: "linux",
    mode: "execute",
    approvedPlan: null,
    teammates: [],
    provenance: { kind: "owner" },
    learning: { declined: [], needsSoul: false, lookBack: false },
  });
}

interface SampleResult {
  readonly passed: boolean;
  readonly reasons: ReadonlyArray<string>;
  readonly steps: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly toolCalls: number;
  readonly repeatedCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly writes: ReadonlyArray<string>;
  readonly error?: string;
}

export function gradeAttempt(
  grade: ReturnType<typeof gradeWrites>,
  ended: boolean,
  error = "Ran out of steps before ending the turn.",
) {
  if (ended) return grade;
  return { passed: false, reasons: [...grade.reasons, error], error };
}

export function passesCase(passed: number, total: number): boolean {
  return passed * 2 > total;
}

const runSample = Effect.fn("evaluateBotReuse.runSample")(function* (
  testCase: BotReuseCase,
  config: EvalConfig,
) {
  const workspace = makeWorkspace(testCase.files);
  const preamble = config.surface === "bot" ? renderEvalPreamble(testCase.task) : undefined;
  const messages: Array<unknown> = [
    {
      role: "user",
      content:
        config.surface === "plain"
          ? testCase.task
          : config.surface === "chat"
            ? withInlineContext(developmentContextParts(testCase.task).join("\n"), testCase.task)
            : "Your current task is described in your instructions. Carry it out now using the workspace tools.",
    },
  ];
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let toolCalls = 0;
  let repeatedCalls = 0;
  const seen = new Set<string>();
  let steps = 0;
  let ended = false;
  let failure: string | undefined;

  while (steps < config.maxSteps && !ended) {
    steps += 1;
    const body = {
      model: config.model,
      max_tokens: 8192,
      system: preamble,
      messages,
      tools: TOOLS,
    };
    const response = yield* callModel(config.model, body);
    inputTokens += response.usage.input_tokens;
    outputTokens += response.usage.output_tokens;
    cacheRead += response.usage.cache_read_input_tokens ?? 0;
    cacheWrite += response.usage.cache_creation_input_tokens ?? 0;

    const blocks = response.content;
    messages.push({ role: "assistant", content: blocks });
    const toolUses = blocks.filter((block) => block.type === "tool_use");
    if (toolUses.length === 0) {
      ended = response.stop_reason === "end_turn" || response.stop_reason === "stop_sequence";
      if (!ended) failure = "Incomplete model turn: " + response.stop_reason;
      break;
    }
    const results = toolUses.map((use) => {
      const result = runTool(workspace, String(use.name), use.input);
      toolCalls += 1;
      const fingerprint = JSON.stringify([use.name, use.input, result.ok, result.output]);
      if (seen.has(fingerprint)) repeatedCalls += 1;
      seen.add(fingerprint);
      return {
        type: "tool_result",
        tool_use_id: String(use.id),
        content: result.output,
        is_error: !result.ok,
      };
    });
    messages.push({ role: "user", content: results });
  }

  return {
    ...gradeAttempt(gradeWrites(testCase, workspace.writes), ended, failure),
    steps,
    cacheRead,
    cacheWrite,
    toolCalls,
    repeatedCalls,
    inputTokens,
    outputTokens,
    writes: [...workspace.writes.keys()],
  } satisfies SampleResult;
});

const main = Effect.gen(function* () {
  const config = parseConfig();
  const keyPresent = yield* Config.String("ANTHROPIC_API_KEY").pipe(Config.withDefault(""));
  if (keyPresent.length === 0) {
    return yield* Effect.die(
      new Error(
        "Set ANTHROPIC_API_KEY and pass --out <directory>. Set STEGO_EVAL_ANTHROPIC_URL to use another endpoint.",
      ),
    );
  }

  const rows: Array<
    SampleResult & { surface: string; id: string; sample: number; model: string; maxSteps: number }
  > = [];
  const summaryLines: Array<string> = [];
  let totalInput = 0;
  let totalOutput = 0;
  let casesPassed = 0;
  let successes = 0;
  let totalSteps = 0;
  let errors = 0;

  for (const testCase of config.cases) {
    const samples: Array<SampleResult> = [];
    for (let index = 0; index < config.samples; index += 1) {
      const exit = yield* Effect.exit(runSample(testCase, config));
      const sample: SampleResult = Exit.isSuccess(exit)
        ? exit.value
        : {
            passed: false,
            reasons: [`error: ${Cause.pretty(exit.cause).slice(0, 300)}`],
            steps: 0,
            cacheRead: 0,
            cacheWrite: 0,
            toolCalls: 0,
            repeatedCalls: 0,
            inputTokens: 0,
            outputTokens: 0,
            writes: [],
            error: Cause.pretty(exit.cause).slice(0, 300),
          };
      samples.push(sample);
      totalSteps += sample.steps;
      if (sample.error !== undefined) errors += 1;
      rows.push({
        ...sample,
        surface: config.surface,
        id: testCase.id,
        sample: index + 1,
        model: config.model,
        maxSteps: config.maxSteps,
      });
      totalInput += sample.inputTokens;
      totalOutput += sample.outputTokens;
    }
    const passedSamples = samples.filter((sample) => sample.passed).length;
    // Model output varies: a case fails when half or more of its samples fail.
    successes += passedSamples;
    const casePassed = passesCase(passedSamples, samples.length);
    casesPassed += casePassed ? 1 : 0;
    summaryLines.push(
      `${casePassed ? "PASS" : "FAIL"} ${testCase.id} (${passedSamples}/${samples.length} samples)`,
    );
    for (const sample of samples.filter((one) => !one.passed)) {
      for (const reason of sample.reasons) summaryLines.push(`  - ${reason}`);
    }
  }

  NodeFS.mkdirSync(config.out, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(config.out, "results.jsonl"),
    rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const summary = [
    `# bot-reuse — ${config.model} (${config.surface})`,
    "",
    ...summaryLines,
    "",
    `cases passed: ${casesPassed}/${config.cases.length}`,
    `successful attempts: ${successes}/${rows.length} (errors: ${errors})`,
    `recorded model steps: ${totalSteps}`,
    `tokens: ${totalInput} in / ${totalOutput} out`,
    `cache tokens: ${rows.reduce((n, r) => n + r.cacheRead, 0)} read / ${rows.reduce((n, r) => n + r.cacheWrite, 0)} written`,
    `repeat tool calls with identical results: ${rows.reduce((n, r) => n + r.repeatedCalls, 0)}/${rows.reduce((n, r) => n + r.toolCalls, 0)}`,
  ].join("\n");
  NodeFS.writeFileSync(NodePath.join(config.out, "summary.md"), summary);
  yield* Effect.log(`Wrote ${rows.length} samples to ${config.out}.\n${summary}`);
});

if (import.meta.main) {
  main.pipe(
    Effect.provide(Layer.mergeAll(NodeServices.layer, FetchHttpClient.layer)),
    NodeRuntime.runMain,
  );
}
