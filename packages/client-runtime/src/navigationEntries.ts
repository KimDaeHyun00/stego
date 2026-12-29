import { msg } from "gt-i18n";

export const OPTIONAL_NAVIGATION_ENTRIES = [
  "pullRequests",
  "issues",
  "workRecord",
  "usage",
  "machineLoad",
] as const;

export const NAVIGATION_ENTRY_LABELS = {
  pullRequests: msg("Pull requests"),
  issues: msg({ context: "sidebar link to the list of issues" })`Issues`,
  workRecord: msg("Work record"),
  usage: msg("Usage"),
  machineLoad: msg("Machine load"),
};
