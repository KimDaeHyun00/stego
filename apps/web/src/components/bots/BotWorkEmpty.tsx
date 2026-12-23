import type { ReactNode } from "react";

/** A work panel tab with nothing in it yet, and why. */
export function BotWorkEmpty({
  icon,
  children,
}: {
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-h-52 min-w-0 flex-col items-center justify-center gap-2.5 px-6 py-10 text-center">
      <span className="flex shrink-0 text-icon-muted [&>svg]:size-5">{icon}</span>
      <p className="max-w-60 text-xs leading-5 wrap-anywhere text-muted-foreground">{children}</p>
    </div>
  );
}
