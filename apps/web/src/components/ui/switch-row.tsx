import { useId } from "react";
import type * as React from "react";

import { cn } from "~/lib/utils";
import { Switch } from "./switch";

/** What can be turned on or off together, in one card. */
function SwitchRows({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      className={cn("glass-panel flex flex-col divide-y divide-border/60 rounded-xl", className)}
      data-slot="switch-rows"
      {...props}
    />
  );
}

/** One of them. A press anywhere on the row turns it. */
function SwitchRow({
  title,
  detail,
  ...props
}: Omit<React.ComponentProps<typeof Switch>, "title" | "children" | "className"> & {
  readonly title: React.ReactNode;
  readonly detail?: React.ReactNode;
}) {
  const id = useId();
  const hasDetail = detail !== null && detail !== undefined;
  return (
    <label className="flex min-w-0 cursor-pointer items-center gap-4 px-3 py-2.5 text-sm has-data-disabled:cursor-not-allowed has-data-disabled:text-muted-foreground">
      <span className="min-w-0 flex-1">
        <span id={`${id}-title`} className="block font-medium wrap-anywhere">
          {title}
        </span>
        {hasDetail ? (
          <span
            id={`${id}-detail`}
            className="mt-0.5 block text-xs leading-4 text-pretty wrap-anywhere text-muted-foreground"
          >
            {detail}
          </span>
        ) : null}
      </span>
      <Switch
        aria-labelledby={`${id}-title`}
        aria-describedby={hasDetail ? `${id}-detail` : undefined}
        {...props}
      />
    </label>
  );
}

export { SwitchRow, SwitchRows };
