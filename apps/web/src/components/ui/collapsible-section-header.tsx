import type { ComponentProps, ReactNode } from "react";
import { ChevronDownIcon } from "lucide-react";
import { cn } from "../../lib/utils";

const tones = {
  muted: { label: "text-sidebar-muted-foreground", line: "invisible" },
  // While something is dragged the rule shows where the section ends.
  emphasized: { label: "text-sidebar-foreground/80", line: "bg-sidebar-foreground/25" },
  accent: { label: "text-primary", line: "bg-primary/50" },
} as const;

export function CollapsibleSectionHeader({
  children,
  expanded,
  tone = "muted",
  variant = "default",
  accessory,
  ...buttonProps
}: Omit<ComponentProps<"button">, "className" | "style" | "aria-expanded"> & {
  expanded: boolean;
  tone?: keyof typeof tones;
  variant?: "default" | "panel";
  accessory?: ReactNode;
}) {
  return (
    <button
      {...buttonProps}
      type="button"
      aria-expanded={expanded}
      className={cn(
        "group/section-header flex h-8 w-full cursor-pointer items-center gap-1 rounded-md text-left text-xs font-medium transition-colors hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70 motion-reduce:transition-none",
        variant === "panel" ? "ps-2 pe-2.5" : "px-(--sidebar-row-content-inset)",
        tones[tone].label,
      )}
    >
      <span className="min-w-0 truncate">{children}</span>
      {/* An open section says so by its rows, so its chevron waits for the pointer. */}
      <ChevronDownIcon
        aria-hidden
        className={cn(
          "size-3 shrink-0 transition-[rotate,opacity] duration-200 motion-reduce:transition-none",
          expanded
            ? "opacity-0 group-hover/section-header:opacity-100 group-focus-visible/section-header:opacity-100 pointer-coarse:opacity-100"
            : "-rotate-90",
        )}
      />
      <span
        aria-hidden
        // A header with a trailing count drops its rule so it doesn't read as a leader.
        className={cn("mx-1 h-px min-w-0 flex-1", tones[tone].line, accessory && "invisible")}
      />
      {accessory}
    </button>
  );
}

export function SectionHeaderStatus({ children }: { children: ReactNode }) {
  return (
    <span className="shrink-0 text-3xs leading-none text-destructive-foreground">{children}</span>
  );
}
