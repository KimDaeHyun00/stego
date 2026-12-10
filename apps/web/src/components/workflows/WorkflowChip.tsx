import { workflowChip } from "@stego-dev/client-runtime/workflows";

import { cn } from "../../lib/utils";

const CHIP_TONES = [
  "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  "bg-violet-500/15 text-violet-700 dark:text-violet-300",
  "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  "bg-rose-500/15 text-rose-700 dark:text-rose-300",
] as const;

/** Which workflow a run is of, at a glance: the same letters and colour wherever it shows. */
export function WorkflowChip({ name }: { readonly name: string }) {
  const chip = workflowChip(name);
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-4 shrink-0 place-items-center rounded-sm text-4xs leading-none font-bold",
        CHIP_TONES[chip.tone],
      )}
    >
      {chip.letters}
    </span>
  );
}
