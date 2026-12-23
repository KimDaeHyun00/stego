import { useMessages, type Msg } from "gt-react";
import { ArrowDownIcon } from "lucide-react";

import { cn } from "~/lib/utils";

export interface BotStarter {
  readonly id: string;
  readonly label: string | Msg;
  /** What lands in the composer, for its owner to finish and send. */
  readonly prompt: string | Msg;
}

/** First lines to start from, as plain words: nothing here should outshine the composer. */
export function BotStarterRows({
  starters,
  shownId = null,
  disabled = false,
  onPick,
  onPreview,
  className,
}: {
  readonly starters: ReadonlyArray<BotStarter>;
  /** The one acted out elsewhere on the page right now. */
  readonly shownId?: string | null;
  readonly disabled?: boolean;
  readonly onPick: (starter: BotStarter) => void;
  readonly onPreview?: ((starter: BotStarter) => void) | undefined;
  readonly className?: string;
}) {
  const messages = useMessages();
  return (
    <ul className={cn("flex min-w-0 flex-col divide-y divide-border/60", className)}>
      {starters.map((starter) => (
        <li key={starter.id} className="flex min-w-0 list-none py-0.5">
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPick(starter)}
            onPointerEnter={onPreview === undefined ? undefined : () => onPreview(starter)}
            onFocus={onPreview === undefined ? undefined : () => onPreview(starter)}
            className={cn(
              "group/starter flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 text-start text-sm outline-hidden transition-colors duration-200 hover:bg-foreground/4 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none pointer-coarse:min-h-11",
              starter.id === shownId ? "text-foreground" : "text-muted-foreground",
            )}
          >
            <span className="min-w-0 flex-1 truncate">{messages(starter.label)}</span>
            <ArrowDownIcon
              aria-hidden
              className="size-3.5 shrink-0 text-icon-muted opacity-0 transition-opacity duration-150 group-hover/starter:opacity-100 group-focus-visible/starter:opacity-100 motion-reduce:transition-none"
            />
          </button>
        </li>
      ))}
    </ul>
  );
}
