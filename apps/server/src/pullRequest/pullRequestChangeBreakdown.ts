import type { PullRequestChangeBreakdown } from "@stego-dev/contracts";
import { summarizeChangedFiles } from "@stego-dev/shared/changedFileKind";
import type { ProviderFileStats } from "@stego-dev/source-control-core/server/PullRequestProvider";

export function toChangeBreakdown(stats: ProviderFileStats): PullRequestChangeBreakdown {
  if (stats.truncated) return null;
  return summarizeChangedFiles(stats.files);
}
