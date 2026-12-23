import { useGT } from "gt-react";
import { ClipboardListIcon, MessageSquareIcon, WaypointsIcon, type LucideIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export type BotComposerMode = "chat" | "task" | "swarm";

/** What sending will do. The active mode opens to its name; the others stay as small as an icon. */
export function BotComposerModes({
  mode,
  swarmAvailable,
  disabled,
  onChange,
}: {
  readonly mode: BotComposerMode;
  readonly swarmAvailable: boolean;
  readonly disabled: boolean;
  readonly onChange: (mode: BotComposerMode) => void;
}) {
  const gt = useGT();
  const modes: ReadonlyArray<{
    readonly value: BotComposerMode;
    readonly icon: LucideIcon;
    readonly label: string;
    readonly hint: string;
  }> = [
    {
      value: "chat",
      icon: MessageSquareIcon,
      label: gt({ context: "bot composer mode" })`Chat`,
      hint: gt`Talk it over. The bot just answers.`,
    },
    {
      value: "task",
      icon: ClipboardListIcon,
      label: gt({ context: "bot composer mode" })`Task`,
      hint: gt`Hand over work. It is tracked until there is a result.`,
    },
    ...(swarmAvailable
      ? [
          {
            value: "swarm" as const,
            icon: WaypointsIcon,
            label: gt({ context: "bot composer mode" })`Swarm`,
            hint: gt`Split one goal between several agents at once.`,
          },
        ]
      : []),
  ];
  return (
    <div
      role="group"
      aria-label={gt({ context: "bot composer mode" })`Message or task`}
      className="flex shrink-0 items-center gap-0.5 rounded-full bg-foreground/5 p-0.5"
    >
      {modes.map(({ value, icon: Icon, label, hint }) => {
        const active = value === mode;
        return (
          <SharedTooltipTrigger
            key={value}
            render={
              <button
                type="button"
                aria-label={label}
                aria-pressed={active}
                disabled={disabled}
                // The caret stays in the message: switching modes is not leaving it.
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => onChange(value)}
                className={cn(
                  "flex h-7 min-w-7 cursor-pointer items-center justify-center rounded-full px-2 text-xs font-medium outline-hidden transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64 motion-reduce:transition-none sm:h-6 pointer-coarse:h-9 pointer-coarse:min-w-9",
                  active
                    ? "bg-background text-foreground shadow-xs dark:bg-foreground/12"
                    : "text-muted-foreground hover:text-foreground",
                )}
              />
            }
            label={hint}
          >
            <Icon
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 transition-[scale] duration-350 ease-spring-pop motion-reduce:transition-none",
                active && "scale-110",
              )}
            />
            <span
              aria-hidden
              className={cn(
                "grid transition-[grid-template-columns,opacity] duration-300 ease-drawer motion-reduce:transition-none @max-[20rem]:hidden",
                active ? "grid-cols-[1fr] opacity-100" : "grid-cols-[0fr] opacity-0",
              )}
            >
              <span className="min-w-0 overflow-hidden whitespace-nowrap">
                <span className="ps-1.5">{label}</span>
              </span>
            </span>
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );
}
