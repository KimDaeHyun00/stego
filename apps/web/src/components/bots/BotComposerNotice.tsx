import type { ReactNode } from "react";

/** A line above the message box: why the bot can't be asked right now, or what may stop it. */
export function BotComposerNotice({
  tone = "quiet",
  children,
}: {
  readonly tone?: "quiet" | "warning";
  readonly children: ReactNode;
}) {
  return (
    <div
      className={
        tone === "warning"
          ? "flex flex-wrap items-center gap-x-2 gap-y-1 rounded-xl bg-warning-surface px-3 py-2 text-xs leading-5 text-warning-foreground"
          : "rounded-xl bg-muted/60 px-3 py-2 text-xs leading-5 text-muted-foreground"
      }
    >
      {children}
    </div>
  );
}
