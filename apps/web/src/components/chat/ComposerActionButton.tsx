import { CheckIcon, CornerUpRightIcon, ListPlusIcon, PlayIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

type ComposerAction = "send" | "stop" | "queue" | "steer" | "resume" | "update" | "busy";

const GLYPHS: Record<ComposerAction, ReactNode> = {
  send: (
    <svg viewBox="0 0 16 16" fill="none">
      <path
        d="M8 13V3.25M3.75 7.5 8 3.25l4.25 4.25"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  ),
  stop: (
    <svg viewBox="0 0 16 16" fill="currentColor">
      <rect x="3.5" y="3.5" width="9" height="9" rx="2.25" />
    </svg>
  ),
  queue: <ListPlusIcon />,
  steer: <CornerUpRightIcon />,
  resume: <PlayIcon className="fill-current" />,
  update: <CheckIcon />,
  busy: <Spinner size="sm" />,
};

/**
 * The round button that ends a prompt box. Every prompt box uses it, so sending, stopping and
 * queueing look and move the same everywhere: the glyph is swapped in place when the action changes.
 */
export function ComposerActionButton({
  action,
  art,
  size = "icon-pill",
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, "children" | "variant" | "size"> & {
  action: ComposerAction;
  /** A picture that covers the button, for builds that wear artwork. */
  art?: ReactNode;
  size?: "icon-pill" | "icon-sm-pill";
}) {
  return (
    <Button size={size} className={cn(art && "isolate overflow-hidden", className)} {...props}>
      {art ? (
        <span aria-hidden className="pointer-events-none absolute inset-0 -z-10">
          {art}
        </span>
      ) : null}
      <span
        key={action}
        aria-hidden
        className={cn(
          "flex transition-[opacity,scale] duration-200 ease-drawer motion-safe:starting:scale-50 motion-safe:starting:opacity-0",
          art && "text-white",
        )}
      >
        {GLYPHS[action]}
      </span>
    </Button>
  );
}
