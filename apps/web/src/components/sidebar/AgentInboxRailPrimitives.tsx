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
      "relative flex size-11 cursor-pointer items-center justify-center rounded-lg outline-hidden ring-ring transition-colors motion-reduce:transition-none data-popup-open:bg-sidebar-row-hover data-popup-open:text-sidebar-foreground pointer-fine:size-10 focus-visible:ring-2 focus-visible:ring-inset",
      active
        ? "bg-sidebar-row-active text-sidebar-foreground dark:bg-sidebar-foreground/10"
        : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground active:bg-sidebar-row-active",
      className,
    ),
    type: typeValue,
    children,
  };

  return useRender({
    defaultTagName: "button",
    props: mergeProps<"button">(defaultProps, props),
    render,
  });
}

export function NavigationRailTooltipButton({
  label,
  active = false,
  onClick,
  children,
}: {
  readonly label: string;
  readonly active?: boolean;
  readonly onClick: MouseEventHandler<HTMLButtonElement>;
  readonly children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <NavigationRailButton
          active={active}
          aria-current={active ? "page" : undefined}
          aria-label={label}
          onClick={onClick}
        />
      }
      label={label}
      side="right"
    >
      {children}
    </SharedTooltipTrigger>
  );
}
