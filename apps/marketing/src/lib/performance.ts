import {
  GITHUB_INGESTION_BENCHMARK_URL,
  GITHUB_REPOSITORY_URL,
  GITHUB_SCAN_BENCHMARK_URL,
} from "./site";

const pull = (number: number) => ({
  name: `#${number}`,
  href: `${GITHUB_REPOSITORY_URL}/pull/${number}`,
});
const scan = { name: "RESULTS.md", href: GITHUB_SCAN_BENCHMARK_URL };
const ingestion = { name: "RESULTS.md", href: GITHUB_INGESTION_BENCHMARK_URL };

// Medians in milliseconds, copied from the linked sources. The README tables show the same
// numbers, so change both. The texts for each id are in `home.performance.rows` of src/i18n.
export const MEASUREMENTS = {
  app: [
    { id: "growingAnswer", before: 121.2, after: 5.4, source: pull(67) },
    { id: "openConversation", before: 209, after: 147, source: pull(72) },
    { id: "toolServers", before: 6620, after: 2548, source: pull(65) },
    { id: "firstVisit", before: 1538, after: 634, source: pull(85) },
  ],
  conversations: [
    { id: "afterAnswer", before: 276, after: 13, source: pull(112) },
    { id: "beforeWriting", before: 524, after: 7.3, source: pull(113) },
    { id: "handOver", before: 1070, after: 648, source: pull(118) },
  ],
  git: [
    { id: "savePoint", before: 1646, after: 710, source: pull(90) },
    { id: "manyPacks", before: 4474, after: 2648, source: pull(89) },
    { id: "changedFiles", before: 1267, after: 687, source: pull(92) },
    { id: "knownRepositories", before: 606.9, after: 2.8, source: pull(107) },
  ],
  rust: [
    { id: "claudeHistory", before: 142.8, after: 25.1, source: scan },
    { id: "codexHistory", before: 182, after: 31.3, source: scan },
    { id: "terminal", before: 398.8, after: 91, source: ingestion },
  ],
} as const;

/** Both values of a pair use the unit that suits the larger one. `seconds` is like `"{n} s"`. */
export const formatPair = (before: number, after: number, seconds: string) => {
  const format = (ms: number) => {
    if (before >= 1000) return seconds.replace("{n}", (ms / 1000).toFixed(1));
    return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
  };
  return { before: format(before), after: format(after) };
};
