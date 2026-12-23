import type { ComponentPropsWithoutRef } from "react";

import { cn } from "../lib/utils";

export type WorkspacePageWidth = "readable" | "wide" | "expanded";

const WIDTH_CLASS: Record<WorkspacePageWidth, string> = {
  readable: "max-w-4xl sm:px-6",
  wide: "max-w-5xl sm:px-6",
  // A list fills the page, so its edge is the title's edge.
  expanded: "max-w-6xl sm:px-(--workspace-page-gutter)",
};

export function WorkspacePageContainer({
  width = "readable",
  className,
  ...props
}: ComponentPropsWithoutRef<"div"> & { readonly width?: WorkspacePageWidth }) {
  return (
    <div
      className={cn(
        "mx-auto flex w-full flex-col gap-6 px-5 pt-6 pb-12",
        WIDTH_CLASS[width],
        className,
      )}
      {...props}
    />
  );
}
