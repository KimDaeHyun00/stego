#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeSettings, CodexSettings, ProviderInstanceId } from "@stego-dev/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerConfig from "../../apps/server/src/config.ts";
import { makeClaudeTextGeneration } from "../../apps/server/src/textGeneration/ClaudeTextGeneration.ts";
import { makeCodexTextGeneration } from "../../apps/server/src/textGeneration/CodexTextGeneration.ts";
import {
  linkNoteAt,
  linkNotesPrompt,
  workNoteAt,
  workNotesPrompt,
} from "../../apps/server/src/workRecord/workNoteText.ts";
import { linkCases, workCases } from "./cases.ts";
import { problemsOf, type Checks } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    model: { type: "string" },
    provider: { type: "string", default: "codex" },
    out: { type: "string" },
    baseline: { type: "string" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
  },
});
const { model, out, provider } = values;
const samples = Number(values.samples);
const chosen = <Case extends { readonly id: string }>(cases: ReadonlyArray<Case>) =>
  cases.filter(({ id }) => !values.case?.length || values.case.includes(id));
const work = chosen(workCases);
const links = chosen(linkCases);
if (
  !model ||
  !out ||
  !["codex", "claude"].includes(provider) ||
  !Number.isSafeInteger(samples) ||
  samples < 1 ||
  !(work.length + links.length)
) {
  throw new Error(
    "Use --model <configured model> --out <directory> [--provider codex|claude] [--baseline <results.json>] [--case <id>] [--samples <count>].",
  );
}

const Results = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      id: Schema.String,
      sample: Schema.Number,
      problems: Schema.Array(Schema.String),
    }),
  ),
);
const decodeResults = Schema.decodeEffect(Results);
const encodeRows = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeClaudeSettings = Schema.decodeEffect(ClaudeSettings);
const decodeCodexSettings = Schema.decodeEffect(CodexSettings);

await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "stego-work-notes-eval-" });
    const generation = yield* provider === "claude"
      ? makeClaudeTextGeneration(yield* decodeClaudeSettings({}))
      : makeCodexTextGeneration(yield* decodeCodexSettings({}));
    const modelSelection = { instanceId: ProviderInstanceId.make(provider), model };
    const baseline = values.baseline
      ? yield* fs.readFileString(values.baseline).pipe(Effect.flatMap(decodeResults))
      : [];
    const row = (
      { expect, id }: { readonly id: string; readonly expect: Checks },
      sample: number,
      note: object | null,
    ) => ({ id, sample, note, problems: problemsOf(note, expect) });

    // All cases go out in one prompt, as the entries of a list do.
    const rows = (yield* Effect.forEach(
      Array.from({ length: samples }, (_, index) => index + 1),
      (sample) =>
        Effect.gen(function* () {
          const workNotes = work.length
            ? (yield* generation.generateWorkNotes({
                cwd,
                modelSelection,
                ...workNotesPrompt(work),
              })).notes
            : [];
          const linkNotes = links.length
            ? (yield* generation.generateWorkNotes({
                cwd,
                modelSelection,
                ...linkNotesPrompt(links),
              })).notes
            : [];
          return [
            ...work.map((fixture, index) => row(fixture, sample, workNoteAt(workNotes, index))),
            ...links.map((fixture, index) => row(fixture, sample, linkNoteAt(linkNotes, index))),
          ];
        }),
      { concurrency: 3 },
    )).flat();

    const score = (results: typeof baseline, id: string) => {
      const ofCase = results.filter((result) => result.id === id);
      return `${ofCase.filter(({ problems }) => problems.length === 0).length}/${ofCase.length}`;
    };
    for (const { id } of [...work, ...links]) {
      yield* Effect.log(
        `${id}: ${score(rows, id)}${values.baseline ? ` (was ${score(baseline, id)})` : ""}`,
      );
      for (const { problems, sample } of rows.filter((result) => result.id === id)) {
        for (const problem of problems) yield* Effect.log(`  sample ${sample}: ${problem}`);
      }
    }
    yield* fs.makeDirectory(out, { recursive: true });
    yield* fs.writeFileString(path.join(out, "results.json"), yield* encodeRows(rows));
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "stego-work-notes-eval-state-" }).pipe(
        Layer.provideMerge(
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
        ),
      ),
    ),
    Effect.scoped,
  ),
);
