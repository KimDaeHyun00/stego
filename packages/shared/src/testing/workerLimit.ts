import * as NodeOS from "node:os";

const PROCESS_WORKER_BYTES = 320 * 1024 ** 2;
export const VM_WORKER_BYTES = 900 * 1024 ** 2;

// A VM worker cannot free the contexts of the files it has run, so past this heap size Vitest
// replaces it. Vitest takes the limit from the config a run starts in and ignores a project's.
const VM_WORKER_HEAP = { vmMemoryLimit: "400MB" };

// macOS counts its file cache as used, so its available memory would starve a large Mac.
const availableBytes = () =>
  // oxlint-disable-next-line stego/no-global-process-runtime -- Test configs have no Effect runtime.
  process.platform === "darwin" ? NodeOS.totalmem() : process.availableMemory();

// Vitest rejects a run whose projects disagree on the limit, so a process decides once.
const decided = globalThis as { stegoTestWorkerLimit?: { readonly maxWorkers?: number } };

// `vitest run` starts a worker per core whatever memory is left: 23 of them took 3.4 GB for one
// suite, next to agents, a browser, and other worktrees' tests. A worker takes up to ~220 MB
// (~630 MB in a VM pool), so a third of the memory stays free. CI has enough to change nothing.
// VITEST_MAX_WORKERS wins, except in cached `vp run` tasks, which do not receive it.
export const testWorkerLimit = (
  workerBytes = PROCESS_WORKER_BYTES,
  argv = process.argv,
  cores = NodeOS.availableParallelism(),
  available = availableBytes(),
) => {
  // Watch mode starts half as many on its own.
  if (!argv.includes("run")) return VM_WORKER_HEAP;
  const workers = Math.max(4, Math.floor(available / workerBytes));
  decided.stegoTestWorkerLimit ??= workers < cores - 1 ? { maxWorkers: workers } : {};
  return { ...VM_WORKER_HEAP, ...decided.stegoTestWorkerLimit };
};
