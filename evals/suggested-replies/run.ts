#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ClaudeSettings, CodexSettings, ProviderInstanceId } from "@stego-dev/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import * as ServerConfig from "../../apps/server/src/config.ts";
import {
  suggestedReply,
  suggestedReplyPrompt,
} from "../../apps/server/src/suggestedReply/suggestedReplyText.ts";
import { makeClaudeTextGeneration } from "../../apps/server/src/textGeneration/ClaudeTextGeneration.ts";
import { makeCodexTextGeneration } from "../../apps/server/src/textGeneration/CodexTextGeneration.ts";
import { cases } from "./cases.ts";
import { problemsOf } from "./grade.ts";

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
const chosen = cases.filter(({ id }) => !values.case?.length || values.case.includes(id));
if (
  !model ||
  !out ||
  !["codex", "claude"].includes(provider) ||
  !Number.isSafeInteger(samples) ||
  samples < 1 ||
  !chosen.length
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
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "stego-suggested-replies-eval-" });
    const generation = yield* provider === "claude"
      ? makeClaudeTextGeneration(yield* decodeClaudeSettings({}))
      : makeCodexTextGeneration(yield* decodeCodexSettings({}));
    const modelSelection = { instanceId: ProviderInstanceId.make(provider), model };
    const baseline = values.baseline
      ? yield* fs.readFileString(values.baseline).pipe(Effect.flatMap(decodeResults))
      : [];
    const rows = yield* Effect.forEach(
      chosen.flatMap((fixture) =>
        Array.from({ length: samples }, (_, index) => ({ ...fixture, sample: index + 1 })),
      ),
      ({ exchanges, expect, id, sample }) =>
        generation
          .generateSuggestedReply({ cwd, modelSelection, ...suggestedReplyPrompt(exchanges) })
          .pipe(
            Effect.timed,
            Effect.map(([took, written]) => {
              const reply = suggestedReply(written.reply);
              return {
                id,
                sample,
                open: written.open,
                reply,
                ms: Math.round(Duration.toMillis(took)),
                problems: problemsOf(reply, expect),
              };
            }),
          ),
      { concurrency: 6 },
    );

    const score = (results: typeof baseline, id: string) => {
      const ofCase = results.filter((result) => result.id === id);
      return `${ofCase.filter(({ problems }) => problems.length === 0).length}/${ofCase.length}`;
    };
    for (const { id } of chosen) {
      yield* Effect.log(
        `${id}: ${score(rows, id)}${values.baseline ? ` (was ${score(baseline, id)})` : ""}`,
      );
      for (const { problems, reply, sample } of rows.filter((result) => result.id === id)) {
        yield* Effect.log(`  ${sample}: ${problems.join("; ") || (reply ?? "(nothing)")}`);
      }
    }
    const times = rows.map(({ ms }) => ms).toSorted((left, right) => left - right);
    yield* Effect.log(
      `${rows.filter(({ problems }) => problems.length === 0).length}/${rows.length} passed, half of them within ${times[Math.floor(times.length / 2)]} ms`,
    );
    yield* fs.makeDirectory(out, { recursive: true });
    yield* fs.writeFileString(path.join(out, "results.json"), yield* encodeRows(rows));
  }).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "stego-suggested-replies-eval-state-" }).pipe(
        Layer.provideMerge(
          Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
        ),
      ),
    ),
    Effect.scoped,
  ),
);
