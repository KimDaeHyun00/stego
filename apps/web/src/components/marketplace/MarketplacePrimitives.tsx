import { ChevronDownIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

import "./MarketplaceRows.css";

export function MarketplaceGroup({
  id,
  title,
  count,
  action,
  compactColumns = false,
  children,
}: {
  readonly id: string;
  readonly title: string;
  readonly count: number;
  readonly action?: ReactNode;
  readonly compactColumns?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      data-marketplace-group=""
      className="space-y-3"
    >
      <div className="flex min-h-6 items-center justify-between gap-3 px-1">
        <div className="flex min-w-0 items-baseline gap-2">
          <h2 id={`${id}-title`} className="truncate text-sm font-medium text-foreground">
            {title}
          </h2>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>
        </div>
        {action}
      </div>
      <div data-marketplace-group-grid="" data-compact-columns={compactColumns ? "" : undefined}>
        {children}
      </div>
    </section>
  );
}

type MarketplaceAppRowProps = Readonly<{
  icon: ReactNode;
  title: string;
  tagline: string;
  status?: ReactNode;
  action: ReactNode;
  secondaryActions?: ReactNode;
}> &
  (
    | { readonly details: ReactNode; readonly detailsLabel: string }
    | { readonly details?: undefined; readonly detailsLabel?: undefined }
  );

export function MarketplaceAppRow({
  icon,
  title,
  tagline,
  status,
  action,
  secondaryActions,
  details,
  detailsLabel,
}: MarketplaceAppRowProps) {
  return (
    <Collapsible data-marketplace-app-row="">
      <div data-marketplace-app-row-layout="">
        <span data-marketplace-icon-tile="">{icon}</span>
        <div data-marketplace-app-row-copy="">
          <div data-marketplace-app-row-heading="">
            <h3
              data-marketplace-app-row-title=""
              className="text-sm leading-5 font-medium text-foreground"
            >
              {title}
            </h3>
            {status ? <div data-marketplace-app-row-status="">{status}</div> : null}
          </div>
          <p
            data-marketplace-app-row-tagline=""
            className="mt-0.5 text-xs leading-4 text-muted-foreground"
          >
            {tagline}
          </p>
        </div>
        <div data-marketplace-app-row-actions="">
          {action}
          {secondaryActions}
          {details ? (
            <CollapsibleTrigger
              render={<Button size="icon-sm" variant="ghost-muted" />}
              aria-label={detailsLabel}
            >
              <ChevronDownIcon
                aria-hidden
                className="size-3.5"
                data-marketplace-row-details-chevron=""
              />
            </CollapsibleTrigger>
          ) : null}
        </div>
      </div>
      {details ? (
        <CollapsiblePanel animate={false}>
          <div data-marketplace-app-row-details="">{details}</div>
        </CollapsiblePanel>
      ) : null}
    </Collapsible>
  );
}

export function MarketplaceCard({
  icon,
  title,
  description,
  status,
  actions,
  children,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly status?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <article className="flex min-w-0 flex-wrap items-center gap-x-3.5 gap-y-2 rounded-lg px-2.5 py-2.5 transition-colors hover:bg-muted/50 focus-within:bg-muted/50">
      <div className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted/60 text-muted-foreground">
        {icon}
      </div>
      <div className="min-w-40 flex-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
          <h3 className="min-w-0 flex-1 break-words text-sm leading-5 font-medium text-foreground">
            {title}
          </h3>
          {status ? <div className="shrink-0">{status}</div> : null}
        </div>
        <SharedTooltipTrigger
          render={
            <p className="line-clamp-2 break-words text-xs leading-4 text-muted-foreground" />
          }
          label={description}
          align="start"
        >
          {description}
        </SharedTooltipTrigger>
        {children ? <div className="mt-1 min-w-0">{children}</div> : null}
      </div>
      {actions ? (
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-1.5">
          {actions}
        </div>
      ) : null}
    </article>
  );
}

export function MarketplaceEmpty({
  icon,
  title,
  description,
  action,
}: {
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border/70 bg-card">
      <Empty size="compact">
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyHeader>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
        </EmptyHeader>
        {action ? <EmptyContent>{action}</EmptyContent> : null}
      </Empty>
    </div>
  );
}

export function MarketplaceNotice({
  tone = "info",
  action,
  children,
}: {
  readonly tone?: "info" | "warning" | "error";
  readonly action?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-xl border px-3 py-2 text-xs",
        tone === "info" && "border-info/24 bg-info/6 text-info-foreground",
        tone === "warning" && "border-warning/28 bg-warning/8 text-warning-foreground",
        tone === "error" && "border-destructive/28 bg-destructive/8 text-destructive-foreground",
      )}
    >
      <div className="min-w-0 flex-1 leading-5">{children}</div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
