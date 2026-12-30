#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - A one-shot CI check; plain Node APIs keep it small.
// Fails when a committed GT catalog drifts from the source: `gt generate --check` would write a
// different en.json, or a locale catalog's keys differ from en.json. Needs no GT credentials or network.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

const APPS = ["apps/web", "apps/mobile", "apps/desktop"];
const root = NodePath.resolve(import.meta.dirname, "..");

// The gt CLI runs through Node because the `.bin/gt` shim is a shell script Windows cannot spawn.
const check = (app: string) =>
  new Promise<boolean>((resolve) => {
    NodeChildProcess.execFile(
      process.execPath,
      ["node_modules/gt/bin/main.js", "generate", "--check"],
      { cwd: NodePath.join(root, app) },
      (error, stdout, stderr) => {
        if (error) console.error(`${app}: catalogs are out of date\n${stdout}${stderr}`);
        resolve(!error);
      },
    );
  });

if ((await Promise.all(APPS.map(check))).includes(false)) {
  console.error(
    "\nRun `vp run i18n:generate` in the app, then translate any new keys in every locale catalog.",
  );
  process.exitCode = 1;
} else {
  console.log(`i18n catalogs match the source in ${APPS.join(", ")}.`);
}
