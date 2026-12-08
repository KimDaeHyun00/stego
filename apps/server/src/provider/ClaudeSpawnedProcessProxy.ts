import type { SpawnedProcess as ClaudeSpawnedProcess } from "@anthropic-ai/claude-agent-sdk";

/**
 * Minimal public-API SpawnedProcess proxy. The real child keeps process control,
 * stdin, exit/error propagation, and ownership; only the stdout object exposed to
 * the SDK is replaced. M6-S2 uses this in validation harnesses only — production
 * shadow mode leaves the real stdout wired to the SDK unchanged.
 */
export const makeClaudeSpawnedProcessProxy = (
  real: ClaudeSpawnedProcess,
  stdout: ClaudeSpawnedProcess["stdout"],
): ClaudeSpawnedProcess => ({
  stdin: real.stdin,
  stdout,
  get killed() {
    return real.killed;
  },
  get exitCode() {
    return real.exitCode;
  },
  get signalCode() {
    return real.signalCode ?? null;
  },
  kill: (signal) => real.kill(signal),
  on: real.on.bind(real) as ClaudeSpawnedProcess["on"],
  once: real.once.bind(real) as ClaudeSpawnedProcess["once"],
  off: real.off.bind(real) as ClaudeSpawnedProcess["off"],
});
