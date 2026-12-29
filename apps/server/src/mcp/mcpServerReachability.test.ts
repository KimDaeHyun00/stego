import * as NodeNet from "node:net";

import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as PlatformError from "effect/PlatformError";

import { findUnstartableCodexMcpServers } from "./mcpServerReachability.ts";

const listen = Effect.acquireRelease(
  Effect.callback<NodeNet.Server>((resume) => {
    const server = NodeNet.createServer().listen(0, "127.0.0.1", () =>
      resume(Effect.succeed(server)),
    );
  }),
  (server) =>
    Effect.callback<void>((resume) => {
      server.close(() => resume(Effect.void));
    }),
).pipe(Effect.map((server) => (server.address() as NodeNet.AddressInfo).port));

describe("findUnstartableCodexMcpServers", () => {
  // A server listed here is switched off, so a wrong answer takes away one that works.
  it.effect("lists only programs that are certainly gone and that a thread can go without", () => {
    const present = new Set(["C:\\tools", "C:\\tools\\ok.exe"]);
    const gone = "C:\\tools\\gone.exe";
    const moved = "C:\\Program Files\\WindowsApps\\OpenAI.Codex_26.1_x64__id\\app\\node_repl.exe";
    return Effect.gen(function* () {
      assert.deepEqual(
        yield* findUnstartableCodexMcpServers({
          moved: { command: moved, args: [] },
          gone: { command: gone, required: false },
          installed: { command: "C:\\tools\\ok.exe" },
          "npx.cmd without its extension": { command: "C:\\tools\\npx" },
          "refused by Windows": { command: "C:\\locked\\ok.exe" },
          "on the PATH": { command: "npx" },
          "on a network share": { command: "\\\\nas\\tools\\gone.exe" },
          "from another system": { command: "/usr/bin/gone" },
          required: { command: gone, required: true },
          disabled: { command: gone, enabled: false },
          "dotted.name": { command: gone },
          "on another machine": { command: gone, environment_id: "remote" },
          malformed: "gone",
        }),
        [
          { server: "moved", reason: "codex_app_moved", error: moved },
          { server: "gone", reason: "program_missing", error: gone },
        ],
      );
    }).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provide(
        FileSystem.layerNoop({
          exists: (path) =>
            path.startsWith("C:\\locked")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "exists",
                  }),
                )
              : Effect.succeed(present.has(path)),
        }),
      ),
    );
  });

  it.live("lists local addresses where nothing answers", () =>
    Effect.gen(function* () {
      const open = yield* listen;
      const closed = yield* Effect.scoped(listen);
      assert.deepEqual(
        yield* findUnstartableCodexMcpServers({
          open: { url: `http://127.0.0.1:${open}/mcp` },
          closed: { url: `http://127.0.0.1:${closed}/mcp` },
          remote: { url: "https://mcp.invalid/mcp" },
        }),
        [{ server: "closed", reason: "not_running", detail: `127.0.0.1:${closed}` }],
      );
      // While this process is busy the time runs out, though the answer is there already.
      const [whileBusy] = yield* Effect.all(
        [
          findUnstartableCodexMcpServers({ open: { url: `http://127.0.0.1:${open}/mcp` } }),
          Effect.sync(() => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300)),
        ],
        { concurrency: "unbounded" },
      );
      assert.deepEqual(whileBusy, []);
    }).pipe(Effect.provide(FileSystem.layerNoop({}))),
  );
});
