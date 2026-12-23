import { InfoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { DotMatrix } from "~/components/DotMatrix";
import type { DotMatrixMark } from "~/components/dotMatrix.logic";
import { useGridMotion } from "~/hooks/useGridMotion";
import { useListMotion } from "~/hooks/useListMotion";
import { cn } from "~/lib/utils";

/** The rows of a list come in one after the other, close enough to read as one move. */
export const shelfDelay = (index: number) => ({
  transitionDelay: `${Math.min(index, 11) * 18}ms`,
});

export const shelfItemClassName =
  "min-w-0 transition-opacity duration-300 starting:opacity-0 motion-reduce:transition-none";

/** A titled list. */
export function MarketplaceShelf({
  id,
  title,
  count,
  description,
  action,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly count: number;
  readonly description?: string;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="flex min-w-0 flex-col gap-1.5">
      <div className="flex min-h-7 items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="flex min-w-0 items-baseline gap-1.5">
            <h2
              id={`${id}-title`}
              className="truncate text-sm leading-5 font-medium text-foreground"
            >
              {title}
            </h2>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{count}</span>
          </div>
          {description === undefined ? null : (
            <p className="text-xs leading-5 text-pretty text-muted-foreground">{description}</p>
          )}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A directory. What stays glides to its new place while a search narrows it. */
export function MarketplaceGrid({
  layoutKey,
  children,
}: {
  /** Names the entries and their order. */
  readonly layoutKey: string;
  readonly children: ReactNode;
}) {
  return (
    <ul
      ref={useGridMotion(layoutKey)}
      data-marketplace-grid=""
      className="relative -mx-2 grid grid-cols-1 gap-x-4 gap-y-0.5 @min-[38rem]/marketplace:grid-cols-2 @min-[62rem]/marketplace:grid-cols-3"
    >
      {children}
    </ul>
  );
}

/** Full-width rows in one group, for things with more than one control. */
export function MarketplaceRows({
  layoutKey,
  children,
}: {
  /** Names the rows, their order and height. */
  readonly layoutKey: string;
  readonly children: ReactNode;
}) {
  return (
    <ul
      ref={useListMotion(layoutKey)}
      className="relative flex flex-col divide-y divide-border/50 glass-panel rounded-xl"
    >
      {children}
    </ul>
  );
}

/** The square a service, app or agent is recognized by. */
export function MarketplaceTile({
  size = "md",
  muted = false,
  children,
}: {
  readonly size?: "md" | "lg";
  readonly muted?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex shrink-0 items-center justify-center overflow-hidden border border-border/60 bg-background text-foreground/75 transition-[opacity,filter] duration-300 motion-reduce:transition-none",
        size === "lg" ? "size-12 rounded-xl" : "size-10 rounded-lg",
        muted && "opacity-50 grayscale-80",
      )}
    >
      {children}
    </span>
  );
}

export const marketplaceItemClassName =
  "relative flex min-h-14 min-w-0 items-center gap-3 rounded-lg px-2 py-2";

/**
 * One entry of a directory. The whole row opens it; the button on the right does the one thing it
 * is there for without opening anything.
 */
export function MarketplaceItem({
  index,
  tile,
  title,
  line,
  action,
  openLabel,
  onOpen,
}: {
  readonly index: number;
  readonly tile: ReactNode;
  readonly title: string;
  /** What it is, or how it stands once there is something to say about that. */
  readonly line: ReactNode;
  readonly action?: ReactNode;
  readonly openLabel?: string;
  readonly onOpen?: () => void;
}) {
  return (
    <li style={shelfDelay(index)} className={shelfItemClassName}>
      <article
        data-marketplace-item=""
        className={cn(
          marketplaceItemClassName,
          onOpen !== undefined &&
            "transition-colors duration-150 hover:bg-foreground/4 motion-reduce:transition-none",
        )}
      >
        {onOpen === undefined ? null : (
          <button
            type="button"
            aria-label={openLabel}
            onClick={onOpen}
            className="absolute inset-0 cursor-pointer rounded-lg outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        )}
        <span className="pointer-events-none flex">{tile}</span>
        <div className="pointer-events-none flex min-w-0 flex-1 flex-col">
          <h3 className="truncate text-sm leading-5 font-medium text-foreground">{title}</h3>
          <div className="flex min-w-0 text-xs leading-4.5 text-muted-foreground *:truncate">
            {typeof line === "string" ? <span>{line}</span> : line}
          </div>
        </div>
        {action === undefined ? null : <span className="relative shrink-0">{action}</span>}
      </article>
    </li>
  );
}

const statusToneClassName = {
  success: "text-secondary-label",
  neutral: "text-muted-foreground",
  warning: "text-warning-foreground",
  error: "text-error-foreground",
} as const;

export type MarketplaceStatusTone = keyof typeof statusToneClassName;

/** Only what needs someone carries a mark; whatever is fine just says so. */
const statusMarks: Partial<Record<MarketplaceStatusTone, DotMatrixMark>> = {
  warning: "problem",
  error: "problem",
};

/** Where something stands, in one or two words. The words slide in when they change. */
export function MarketplaceStatus({
  tone,
  mark = statusMarks[tone],
  wrap = false,
  children,
}: {
  readonly tone: MarketplaceStatusTone;
  /** What is going on, for a state that moves. */
  readonly mark?: DotMatrixMark | undefined;
  /** For a whole sentence, which has to stay readable on a phone. */
  readonly wrap?: boolean;
  readonly children: string;
}) {
  const toneClassName = statusToneClassName[tone];
  return (
    <span className={cn("inline-flex min-w-0 gap-1.5 text-xs leading-4.5", toneClassName)}>
      {mark === undefined ? null : (
        <span className="flex h-lh shrink-0 items-center">
          <DotMatrix
            mark={mark}
            // Something under way is blue, and a check keeps the green only it has.
            className={cn(
              tone === "neutral" ? "text-primary" : tone === "success" ? null : toneClassName,
            )}
          />
        </span>
      )}
      <span
        key={children}
        className={cn("motion-safe:animate-label-in", wrap ? "min-w-0 text-pretty" : "truncate")}
      >
        {children}
      </span>
    </span>
  );
}

/** Nothing here yet, or not yet known. */
export function MarketplaceEmpty({
  icon,
  waiting = false,
  title,
  description,
  action,
}: {
  readonly icon?: ReactNode;
  /** Something is being looked up. */
  readonly waiting?: boolean;
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex min-h-72 flex-col items-center justify-center gap-3 px-4 py-12 text-center transition-opacity duration-300 starting:opacity-0 motion-reduce:transition-none">
      <span className="flex text-icon-muted [&>svg]:size-5">
        {waiting ? <DotMatrix mark="connecting" className="text-icon-muted" /> : icon}
      </span>
      <div className="flex max-w-sm flex-col gap-1">
        <p className="text-sm leading-5 font-medium text-foreground">{title}</p>
        <p className="text-sm leading-5 text-balance text-muted-foreground">{description}</p>
      </div>
      {action === undefined ? null : <div className="pt-1">{action}</div>}
    </div>
  );
}

/** Something to know about the whole list, with what to do about it on the right. */
export function MarketplaceNotice({
  tone = "info",
  mark = "problem",
  action,
  children,
}: {
  readonly tone?: "info" | "warning" | "error";
  readonly mark?: DotMatrixMark;
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 glass-panel rounded-lg px-3 py-2 text-sm">
      <div className="flex min-w-0 flex-1 gap-2.5">
        <span className="flex h-5 shrink-0 items-center">
          {tone === "info" ? (
            <InfoIcon aria-hidden className="size-4 text-icon-muted" />
          ) : (
            <DotMatrix mark={mark} className={statusToneClassName[tone]} />
          )}
        </span>
        <div className="min-w-0 leading-5 text-pretty text-foreground/90">{children}</div>
      </div>
      {action === undefined ? null : <div className="shrink-0">{action}</div>}
    </div>
  );
}
