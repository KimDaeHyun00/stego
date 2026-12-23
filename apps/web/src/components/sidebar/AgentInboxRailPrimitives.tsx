import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import type { MouseEventHandler, ReactNode } from "react";

import { cn } from "~/lib/utils";

import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function NavigationRailButton({
  active = false,
  className,
  render,
  children,
  ...props
}: useRender.ComponentProps<"button"> & { readonly active?: boolean }) {
  const typeValue = render ? undefined : ("button" as const);
  const defaultProps = {
    className: cn(
      "relative flex size-11 cursor-pointer items-center justify-center rounded-xl outline-hidden ring-ring transition-colors motion-reduce:transition-none data-popup-open:bg-sidebar-row-active data-popup-open:text-sidebar-foreground pointer-fine:size-9 focus-visible:ring-2 focus-visible:ring-inset",
      active
        ? "bg-sidebar-row-active text-sidebar-foreground dark:bg-sidebar-foreground/10"
        : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground active:bg-sidebar-row-active",
      className,
    ),
    type: typeValue,
    "data-rail-tile": "",
    children,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

/** `highlightKey` names it for the rail's one sliding marker, which then paints the active state. */
export function NavigationRailTooltipButton({
  label,
  active = false,
  highlightKey,
  opensDialog = false,
  onClick,
  children,
}: {
  readonly label: string;
  readonly active?: boolean;
  readonly highlightKey?: string;
  readonly opensDialog?: boolean;
  readonly onClick: MouseEventHandler<HTMLButtonElement>;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <NavigationRailButton
          active={active}
          aria-current={active ? "page" : undefined}
          aria-haspopup={opensDialog ? "dialog" : undefined}
          aria-label={label}
          data-highlight-key={highlightKey}
          onClick={onClick}
          className={cn(
            "group/rail",
            active && highlightKey !== undefined && "bg-transparent dark:bg-transparent",
          )}
        />
      }
      label={label}
      side="right"
    >
      <span className="flex transition-[scale] duration-350 ease-spring-pop group-active/rail:scale-85 motion-reduce:transition-none">
        {children}
      </span>
    </SharedTooltipTrigger>
  );
}
