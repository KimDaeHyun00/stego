# Scripts

Repository and package scripts are written in TypeScript with Effect and `effect/cli`, executed directly by the pinned Node runtime (`#!/usr/bin/env node`). Do not route around Effect with plain Node glue scripts.

## Rules

- **CLI parsing with `effect/cli`.** Use `Command.make`, `Flag`, `Argument`, and `Flag.withSchema`; `stego/no-raw-process-argv-in-scripts` bans raw `process.argv` in top-level `scripts/*.ts` (exceptions live in `vite.config.ts`). Do not add third-party CLI parsers.
- **Platform services over raw Node built-ins.** Use Effect platform services—`FileSystem.FileSystem`, `Path.Path`, `ChildProcess` / `ChildProcessSpawner`, `Config`, `Console`, and `HttpClient`—provided via `@effect/platform-node/NodeServices`. Do not import `node:fs`, `node:child_process`, or read `process.env` directly, and do not suppress `nodeBuiltinImport` unless an external API genuinely requires it (`stego/require-suppression-reason` requires `-- <reason>`).
- **Scoped resources and typed errors.** Follow [Effect services](./02_effect-services.md) and `Effect.scoped` (such as `fs.makeTempDirectoryScoped`) so temporary directories and child processes always clean up.
- **Importable and testable entrypoints.** Export the core Effect functions and guard CLI execution behind `if (import.meta.main)`:

  ```ts
  if (import.meta.main) {
    Command.run(command, { version: "0.0.0" }).pipe(
      Effect.provide(NodeServices.layer),
      NodeRuntime.runMain,
    );
  }
  ```

- **References:** [`scripts/build-npm-launcher.ts`](../../scripts/build-npm-launcher.ts) and [`scripts/resolve-nightly-release.ts`](../../scripts/resolve-nightly-release.ts).

## Exceptions

Thin bootstrap shims (`scripts/install.sh`, `scripts/install.ps1`, zero-dependency `scripts/npm-launcher/stego.mjs`), e2e files under `scripts/scenarios/`, and any narrow overrides listed in `vite.config.ts` do not use `effect/cli`.
