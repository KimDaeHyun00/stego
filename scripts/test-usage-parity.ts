#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
// Builds the debug oracle/daemon binaries the cross-runtime parity harnesses need,
// then runs each harness in order. Any non-zero harness exit fails the script.
import * as NodeChildProcess from "node:child_process";

const run = (command: string, args: Array<string>): void => {
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit" });
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
};

run("cargo", [
  "build",
  "--locked",
  "--manifest-path",
  "crates/Cargo.toml",
  "-p",
  "transcript-scan",
  "-p",
  "stego-pool-core",
]);

for (const harness of [
  "crates/transcript-scan/tests/append_fuzz_parity.mjs",
  "crates/pool-core/tests/legacy_import_parity.mjs",
  "crates/pool-core/tests/ingestion_shadow_parity.mjs",
]) {
  console.log(`\n--- ${harness}`);
  run(process.execPath, [harness]);
}

console.log("\nusage parity harnesses: all passed");
