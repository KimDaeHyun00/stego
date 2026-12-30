#!/usr/bin/env node
/**
 * Rewrites `shardWeights.json` with how long each server test file takes in CI: the median of the
 * latest runs on main. Files that run side by side there slow each other down, so times from
 * another machine do not split or order them well. Needs `gh`, signed in.
 */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { fromJsonStringPretty } from "@stego-dev/shared/schemaJson";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

const RUN_COUNT = 6;
const encodeWeights = Schema.encodeEffect(
  fromJsonStringPretty(Schema.Record(Schema.String, Schema.Number)),
);

const run = Effect.fn("run")(function* (command: string, args: ReadonlyArray<string>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return (yield* spawner.string(ChildProcess.make(command, args, { stderr: "inherit" }))).trim();
});

/** Seconds from each test file's start to its result, as one CI run logged them. */
function readTimes(log: string) {
  const started = new Map<string, number>();
  const times = new Map<string, number>();
  for (const line of log.split("\n")) {
    const [, time = "", text = ""] = /^Test Server .*?(\d{4}-\S+Z) (.*)/.exec(line) ?? [];
    const [, startedFile] = /\$ vp test run '([^']+)'(?!.*cache hit)/.exec(text) ?? [];
    if (startedFile) started.set(startedFile, Date.parse(time));
    const [, finishedFile = ""] = /^ \S*[✓↓]\S* (\S+) /.exec(text) ?? [];
    const start = started.get(finishedFile);
    if (start !== undefined) times.set(finishedFile, (Date.parse(time) - start) / 1000);
  }
  return { times, unfinished: started.size - times.size };
}

function median(values: ReadonlyArray<number>) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const serverDir = path.join(import.meta.dirname, "..");
  const repository = yield* run("git", ["remote", "get-url", "origin"]);
  const runs = yield* run("gh", [
    "run",
    "list",
    `--repo=${repository}`,
    "--workflow=ci.yml",
    "--branch=main",
    "--status=success",
    `--limit=${RUN_COUNT}`,
    "--json=databaseId",
    "--jq=.[].databaseId",
  ]);

  const secondsByFile = new Map<string, Array<number>>();
  for (const id of runs.split("\n")) {
    const log = yield* run("gh", ["run", "view", id, `--repo=${repository}`, "--log"]);
    const { times, unfinished } = readTimes(log);
    yield* Effect.log(`CI run ${id}: ${times.size} files, ${unfinished} without a result.`);
    if (times.size === 0 || unfinished > 0) return yield* Effect.die("The log cannot be read.");
    for (const [file, seconds] of times) {
      secondsByFile.set(file, [...(secondsByFile.get(file) ?? []), seconds]);
    }
  }
  const files = yield* Effect.filter([...secondsByFile.keys()].sort(), (file) =>
    fs.exists(path.join(serverDir, file)),
  );
  const weights = Object.fromEntries(
    files.map((file) => [file, Math.round(median(secondsByFile.get(file)!) * 10) / 10]),
  );
  yield* fs.writeFileString(
    path.join(serverDir, "src/testUtils/shardWeights.json"),
    `${yield* encodeWeights(weights)}\n`,
  );
});

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain);
