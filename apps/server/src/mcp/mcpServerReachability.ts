/** Tells which MCP servers cannot start right now, so a launch need not wait for them to fail. */
import * as NodeNet from "node:net";

import type { OrchestrationV2McpUnavailable } from "@stego-dev/contracts";
import * as HostProcess from "@stego-dev/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Windows takes about 2 seconds to refuse a connection to a closed local port.
const PROBE_TIMEOUT_MS = 150;

export interface LoopbackHttpTarget {
  readonly host: string;
  readonly port: number;
  readonly key: string;
}

export function parseLoopbackHttpTarget(server: {
  readonly url?: string | null | undefined;
  readonly serverUrl?: string | null | undefined;
  readonly httpUrl?: string | null | undefined;
}): LoopbackHttpTarget | undefined {
  const rawUrl = (server.url ?? server.serverUrl ?? server.httpUrl)?.trim();
  if (!rawUrl) return undefined;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") return undefined;
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : 80;
  if (!Number.isInteger(port) || port <= 0 || port > 65_535) return undefined;
  return { host, port, key: `${host}:${port}` };
}

const tryLoopbackTcpPort = (target: LoopbackHttpTarget): Effect.Effect<boolean> =>
  Effect.callback<boolean>((resume) => {
    let settled = false;
    let lookedUp = NodeNet.isIP(target.host) !== 0;
    const socket = NodeNet.createConnection({
      host: target.host,
      port: target.port,
      autoSelectFamily: true,
      autoSelectFamilyAttemptTimeout: 50,
    });
    const finish = (reachable: boolean) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      socket.removeAllListeners();
      socket.destroy();
      resume(Effect.succeed(reachable));
    };
    socket.once("lookup", () => {
      lookedUp = true;
    });
    // Without an address nothing was tried yet, which tells nothing about the server.
    socket.setTimeout(PROBE_TIMEOUT_MS, () => finish(!lookedUp));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    return Effect.sync(() => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0);
      socket.removeAllListeners();
      socket.destroy();
    });
  });

/**
 * Whether something listens there. A "no" is asked again: after a moment in which this process was
 * busy, the timer goes off before the answer that is already there is read.
 */
export const probeLoopbackTcpPort = (target: LoopbackHttpTarget): Effect.Effect<boolean> =>
  tryLoopbackTcpPort(target).pipe(Effect.repeat({ times: 1, until: (reachable) => reachable }));

const isMissingProgram = Effect.fnUntraced(function* (command: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const windows = yield* HostProcess.isWindows;
  // A network share can hang, and a path from another system means nothing here.
  if (!(windows ? /^[a-z]:[\\/]/i : /^\//).test(command)) return false;
  // Windows also runs `C:\tools\npx` as npx.cmd, so for such a name only its folder can tell.
  const path =
    windows && !/\.(?:com|exe|bat|cmd)$/i.test(command)
      ? command.replace(/[\\/][^\\/]*$/, "")
      : command;
  const exists = yield* fileSystem.exists(path).pipe(
    // Only "not found" counts: Windows refuses to answer for some folders that are there.
    Effect.orElseSucceed(() => true),
    Effect.timeoutOrElse({ duration: PROBE_TIMEOUT_MS, orElse: () => Effect.succeed(true) }),
  );
  return !exists;
});

const decodeCodexMcpServer = Schema.decodeUnknownOption(
  Schema.Struct({
    command: Schema.optional(Schema.NullOr(Schema.String)),
    url: Schema.optional(Schema.NullOr(Schema.String)),
    enabled: Schema.optional(Schema.NullOr(Schema.Boolean)),
    required: Schema.optional(Schema.NullOr(Schema.Boolean)),
    environment_id: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);

/**
 * The servers of a Codex `config/read` answer that a thread can go without and Codex could not
 * start: their program is gone, or nothing listens on their local port.
 */
export const findUnstartableCodexMcpServers = Effect.fn("findUnstartableCodexMcpServers")(
  function* (mcpServers: unknown) {
    const found = yield* Effect.forEach(
      Object.entries(mcpServers ?? {}),
      Effect.fnUntraced(function* ([server, definition]) {
        const config = Option.getOrUndefined(decodeCodexMcpServer(definition));
        if (
          config === undefined ||
          config.enabled === false ||
          config.required === true ||
          // Codex splits config override keys on every dot, so this name cannot be switched off.
          server.includes(".") ||
          // It runs on another machine.
          (config.environment_id ?? "local") !== "local"
        )
          return undefined;
        if (config.command != null) {
          if (!(yield* isMissingProgram(config.command))) return undefined;
          return {
            server,
            // The Store installs each version of the Codex app in a folder of its own.
            reason: /[\\/]WindowsApps[\\/]OpenAI\.Codex_/i.test(config.command)
              ? "codex_app_moved"
              : "program_missing",
            error: config.command,
          } satisfies OrchestrationV2McpUnavailable;
        }
        const target = parseLoopbackHttpTarget({ url: config.url });
        if (target === undefined || (yield* probeLoopbackTcpPort(target))) return undefined;
        return {
          server,
          reason: "not_running",
          detail: target.key,
        } satisfies OrchestrationV2McpUnavailable;
      }),
      { concurrency: "unbounded" },
    );
    return found.filter((entry) => entry !== undefined);
  },
);

/** English for the notice itself; clients that know `mcpUnavailable` write their own. */
export function mcpUnavailableMessage(
  servers: ReadonlyArray<OrchestrationV2McpUnavailable>,
): string {
  const groups = Map.groupBy(servers, ({ reason, detail }) => `${reason} ${detail ?? ""}`);
  return [
    `Continuing without ${servers.length} MCP ${servers.length === 1 ? "server" : "servers"}.`,
    ...[...groups.values()].map((group) => {
      const names = group.map(({ server }) => server).join(", ");
      const { reason, detail } = group[0]!;
      switch (reason) {
        case "codex_app_moved":
          return `${names}: the program is no longer there. Open the Codex app once to repair this.`;
        case "program_missing":
          return `${names}: the program is no longer there. Check the server in your Codex settings.`;
        case "not_running":
          return `${names}: nothing answers at ${detail}. Start the app and it is used again from the next message.`;
        case "failed":
          return `${names}: ${detail}`;
      }
    }),
  ].join("\n");
}
