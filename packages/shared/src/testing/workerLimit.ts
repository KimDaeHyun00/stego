import * as NodeOS from "node:os";

const WORKER_BYTES = 320 * 1024 ** 2;

// macOS counts its file cache as used, so its available memory would starve a large Mac.
const availableBytes = () =>
  // oxlint-disable-next-line stego/no-global-process-runtime -- Test configs have no Effect runtime.
  process.platform === "darwin" ? NodeOS.totalmem() : process.availableMemory();

// Vitest rejects a run whose projects disagree on the limit, so a process decides once.
const decided = globalThis as { stegoTestWorkerLimit?: { readonly maxWorkers?: number } };

// `vitest run` starts a worker per core whatever memory is left: 23 of them took 3.4 GB for one
// suite, next to agents, a browser, and other worktrees' tests. A worker takes up to ~220 MB, so
// this leaves a third of the available memory alone. With enough of it, as on CI, nothing changes.
// VITEST_MAX_WORKERS wins, except in cached `vp run` tasks, which do not receive it.
export const testWorkerLimit = (
  argv = process.argv,
  cores = NodeOS.availableParallelism(),
  available = availableBytes(),
) => {
  // Watch mode starts half as many on its own.
  if (!argv.includes("run")) return {};
  const workers = Math.max(4, Math.floor(available / WORKER_BYTES));
  return (decided.stegoTestWorkerLimit ??= workers < cores - 1 ? { maxWorkers: workers } : {});
};
