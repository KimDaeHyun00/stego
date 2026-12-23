import type { ReactNode } from "react";

import { HomeBackdrop } from "../HomeBackdrop";
import { StegoMark } from "../StegoMark";

export function StandalonePage({
  plain = false,
  busy = false,
  children,
}: {
  /** Nothing behind the card, for a page that says something broke. */
  readonly plain?: boolean;
  readonly busy?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="relative h-full bg-background text-foreground">
      {plain ? null : <HomeBackdrop busy={busy} />}
      {/* The page owns scrolling because root cannot scroll; safe centering keeps oversized cards top-aligned. */}
      <div className="relative flex h-full items-center-safe justify-center overflow-y-auto scrollbar-gutter-both px-4 py-10 sm:px-6">
        <section className="dialog-glass w-full max-w-xl rounded-2xl border p-6">
          {children}
        </section>
      </div>
    </div>
  );
}

export function StandalonePageHeader({
  context,
  title,
  description,
}: {
  readonly context?: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
}) {
  return (
    <>
      <div className="flex items-baseline justify-between gap-3 text-muted-foreground">
        <span className="flex items-baseline gap-1.5" role="img" aria-label="Stego">
          <StegoMark className="size-4 shrink-0 self-center text-foreground" />
          <span className="text-lg font-medium tracking-tight">Stego</span>
        </span>
        {context ? <span className="text-sm">{context}</span> : null}
      </div>
      <h1 className="mt-6 text-xl leading-tight font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{description}</p>
    </>
  );
}
