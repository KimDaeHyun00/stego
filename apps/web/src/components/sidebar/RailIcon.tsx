import type { CSSProperties, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import "./RailIcon.css";

export type RailIconName =
  | "inbox"
  | "code"
  | "bots"
  | "tasks"
  | "routines"
  | "workRecord"
  | "usage"
  | "marketplace"
  | "settings";

/*
 * One set, drawn on a 20px grid: a translucent face (`data-face`), firm lines, and quieter lines
 * behind them (`data-back`). `data-part` is what moves; the movements are in RailIcon.css.
 */
const DRAWINGS: Record<RailIconName, ReactNode> = {
  inbox: (
    <>
      <path
        data-face=""
        d="M5.4 3.25h9.2a1.8 1.8 0 0 1 1.7 1.2l1.2 5.4v4.4a2.5 2.5 0 0 1-2.5 2.5H5a2.5 2.5 0 0 1-2.5-2.5v-4.4l1.2-5.4a1.8 1.8 0 0 1 1.7-1.2Z"
      />
      <path d="M2.75 11h3.6c.5 0 .8.3 1 .75.4 1 1.3 1.75 2.65 1.75s2.25-.75 2.65-1.75c.2-.45.5-.75 1-.75h3.6" />
    </>
  ),
  code: (
    <>
      <rect data-face="" x="2.5" y="3" width="15" height="14" rx="4" />
      <path data-part="left" d="M7.9 7.4 5.4 10l2.5 2.6" />
      <path data-part="right" d="m12.1 7.4 2.5 2.6-2.5 2.6" />
    </>
  ),
  bots: (
    <>
      <path data-back="" d="M10 5.5V3.4" />
      <circle cx="10" cy="2.7" r="1.1" fill="currentColor" stroke="none" />
      <rect data-face="" x="2.75" y="5.5" width="14.5" height="11.25" rx="4.75" />
    </>
  ),
  tasks: (
    <>
      <path data-part="check" pathLength={1} d="m2.75 6 1.6 1.6 3-3.2" />
      <path data-part="check" pathLength={1} d="m2.75 13.6 1.6 1.6 3-3.2" />
      <path data-back="" d="M10.75 6h6.5M10.75 13.75h6.5" />
    </>
  ),
  routines: (
    <>
      <circle data-face="" cx="10" cy="10" r="7.25" stroke="none" />
      <g data-part="round">
        <path d="M16.9 7.6A7.25 7.25 0 1 0 17.25 10" />
        <path d="M17.3 3.9v3.8h-3.8" />
      </g>
      <path data-part="hands" d="M10 6.4V10l2.4 1.5" />
    </>
  ),
  workRecord: (
    <>
      <rect data-face="" x="3.25" y="2.75" width="13.5" height="14.5" rx="3.5" />
      <path data-part="check" pathLength={1} d="m6.6 8 1.6 1.6 3-3.2" />
      <path data-back="" d="M6.75 13.4h6.5" />
    </>
  ),
  usage: (
    <>
      <rect data-face="" data-part="bar" x="2.75" y="10.25" width="3.6" height="6.75" rx="1.5" />
      <rect data-face="" data-part="bar" x="8.2" y="3" width="3.6" height="14" rx="1.5" />
      <rect data-face="" data-part="bar" x="13.65" y="7" width="3.6" height="10" rx="1.5" />
    </>
  ),
  marketplace: (
    <>
      <rect data-face="" x="2.75" y="2.75" width="6" height="6" rx="1.75" />
      <rect data-face="" x="2.75" y="11.25" width="6" height="6" rx="1.75" />
      <rect data-face="" x="11.25" y="11.25" width="6" height="6" rx="1.75" />
      <rect data-face="" data-part="loose" x="11.5" y="2.4" width="5.6" height="5.6" rx="1.6" />
    </>
  ),
  settings: (
    <g data-part="nut">
      <path
        data-face=""
        d="M10 2.53c1.23 0 1.39 1.52 2.31 1.9.92.38 2.1-.58 2.97.29.87.87-.09 2.05.29 2.97.38.92 1.9 1.08 1.9 2.31s-1.52 1.39-1.9 2.31c-.38.92.58 2.1-.29 2.97-.87.87-2.05-.09-2.97.29-.92.38-1.08 1.9-2.31 1.9s-1.39-1.52-2.31-1.9c-.92-.38-2.1.58-2.97-.29-.87-.87.09-2.05-.29-2.97-.38-.92-1.9-1.08-1.9-2.31s1.52-1.39 1.9-2.31c.38-.92-.58-2.1.29-2.97.87-.87 2.05.09 2.97-.29.92-.38 1.08-1.9 2.31-1.9Z"
      />
      <circle cx="10" cy="10" r="2.4" />
    </g>
  ),
};

const INBOX_DOTS = [0, 1, 2] as const;

/**
 * An icon of the navigation rail. Each has one small movement that plays when the pointer arrives.
 * With `live`, the bot looks around and messages keep landing in the inbox: agents are at work.
 */
export function RailIcon({
  name,
  live = false,
  notched = false,
  className,
}: {
  readonly name: RailIconName;
  readonly live?: boolean;
  /** Leaves room at the corner for a count. */
  readonly notched?: boolean;
  readonly className?: string;
}) {
  return (
    <span
      ref={live ? observeVisibleAnimation : undefined}
      aria-hidden
      data-rail-icon={name}
      data-live={live || undefined}
      data-notched={notched || undefined}
      className={cn("relative block size-5 shrink-0", className)}
    >
      <svg focusable="false" viewBox="0 0 20 20">
        {DRAWINGS[name]}
      </svg>
      {/* What keeps moving is a layer of its own, so the compositor can run it alone. */}
      {name === "bots" ? (
        <svg data-part="eyes" className="absolute inset-0" focusable="false" viewBox="0 0 20 20">
          <path strokeWidth={1.8} d="M7.5 10.2v1.9M12.5 10.2v1.9" />
        </svg>
      ) : null}
      {name === "inbox"
        ? INBOX_DOTS.map((dot) => (
            <span
              key={dot}
              data-part="message"
              style={{ "--dot": dot } as CSSProperties}
              className="absolute top-1.5 size-0.5 rounded-full bg-current"
            />
          ))
        : null}
    </span>
  );
}
