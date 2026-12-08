import {
  threadRuntimeCanArchive,
  type ThreadRuntimeSummary,
} from "@stego-dev/client-runtime/state/models";

export function threadCanArchive(runtime: ThreadRuntimeSummary | null | undefined): boolean {
  return threadRuntimeCanArchive(runtime);
}
