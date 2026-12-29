import type {
  EnvironmentId,
  ProjectId,
  WorkLogState,
  WorkSource,
  WorkSurface,
} from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { BotIcon, SquareTerminalIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import { Alert, AlertAction, AlertDescription } from "../ui/alert";
import { useRuleProjects } from "../workRules/useWorkRules";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Spinner } from "../ui/spinner";
import { Toggle } from "../ui/toggle";

/** Nothing to list, and why. */
export function WorkRecordEmpty({
  icon,
  title,
  description,
  action,
}: {
  readonly icon: ReactNode;
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly action?: ReactNode;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        {description === undefined ? null : <EmptyDescription>{description}</EmptyDescription>}
      </EmptyHeader>
      {action === undefined ? null : <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );
}

/** The first read is on its way. */
export function WorkRecordWaiting({ children }: { readonly children: ReactNode }) {
  return (
    <p className="flex min-h-64 items-center justify-center gap-2 text-sm text-muted-foreground transition-opacity delay-300 duration-300 starting:opacity-0 motion-reduce:transition-none">
      <DotMatrix mark="connecting" className="text-icon-muted" />
      {children}
    </p>
  );
}

/** A read that failed, over what was there before it. */
export function WorkRecordFailure({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry: () => void;
}) {
  return (
    <Alert variant="error">
      <AlertDescription>{message}</AlertDescription>
      <AlertAction>
        <Button size="xs" variant="outline" onClick={onRetry}>
          <T>Try again</T>
        </Button>
      </AlertAction>
    </Alert>
  );
}

/** One of a row of filters. */
export function FilterChip({
  picked,
  onPick,
  children,
}: {
  readonly picked: boolean;
  readonly onPick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <Toggle variant="outline" size="chip" pressed={picked} onPressedChange={onPick}>
      {children}
    </Toggle>
  );
}

/** Where something was said: anywhere, in code sessions, with bots, or in one project. */
export interface WorkPlace {
  readonly surface?: WorkSurface;
  readonly projectId?: ProjectId;
}

export function PlaceFilter({
  environmentId,
  value,
  withProjects = false,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: WorkPlace;
  readonly withProjects?: boolean;
  readonly onChange: (value: WorkPlace) => void;
}) {
  const gt = useGT();
  const { nameOf, projects } = useRuleProjects(environmentId);
  const places: ReadonlyArray<{ readonly place: WorkPlace; readonly label: string }> = [
    { place: {}, label: gt({ context: "filter: work from every place" })`Everywhere` },
    { place: { surface: "code" }, label: gt`Code sessions` },
    { place: { surface: "bot" }, label: gt({ context: "sidebar mode" })`Bots` },
    ...(withProjects && projects.length > 1
      ? projects.map(({ id }) => ({ place: { projectId: id }, label: nameOf(id) }))
      : []),
  ];
  const keyOf = ({ projectId, surface }: WorkPlace) => projectId ?? surface ?? "everywhere";
  const picked = places.find(({ place }) => keyOf(place) === keyOf(value));
  return (
    <Select
      value={keyOf(value)}
      onValueChange={(next) =>
        onChange(places.find(({ place }) => keyOf(place) === next)?.place ?? {})
      }
    >
      <SelectTrigger
        size="compact"
        variant="ghost"
        aria-label={gt`Show by place`}
        className="max-w-44 min-w-0"
      >
        <SelectValue>{picked?.label}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false} matchTriggerWidth={false}>
        {places.flatMap(({ label, place }, index) => [
          ...(index === 3 ? [<SelectSeparator key="projects" />] : []),
          <SelectItem key={keyOf(place)} value={keyOf(place)}>
            {label}
          </SelectItem>,
        ])}
      </SelectPopup>
    </Select>
  );
}

/** The conversation something came from, and its project. */
export function SourceName({
  source,
  projectTitle,
  className,
}: {
  readonly source: WorkSource;
  readonly projectTitle?: string | undefined;
  /** Placement only. */
  readonly className?: string;
}) {
  const Icon = source.surface === "bot" ? BotIcon : SquareTerminalIcon;
  return (
    <span className={cn("flex min-w-0 items-center gap-1.5", className)}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="min-w-0 truncate">
        {projectTitle === undefined ? source.title : `${source.title} · ${projectTitle}`}
      </span>
    </span>
  );
}

/**
 * Titles and reasons are being written, so what is on screen is about to read better. It stands
 * under the list, where it can come and go without moving a row somebody is about to press.
 */
export function WorkRecordTidying({ children }: { readonly children: ReactNode }) {
  return (
    <p
      role="status"
      className="flex min-w-0 shrink-0 items-center gap-2 border-t px-5 py-2 text-xs text-muted-foreground transition-opacity delay-300 duration-300 starting:opacity-0 motion-reduce:transition-none"
    >
      <DotMatrix mark="writing" className="text-muted-foreground" />
      <span className="min-w-0 truncate">{children}</span>
    </p>
  );
}

export function useWorkStateWord(): (state: WorkLogState, verified: boolean) => string {
  const gt = useGT();
  return (state, verified) => {
    switch (state) {
      case "queued":
        return gt({ context: "bot task status" })`Queued`;
      case "working":
        return gt`In progress`;
      case "needs_you":
        return gt`Needs you`;
      case "done":
        return verified
          ? gt({ context: "bot task outcome" })`Verified`
          : gt({ context: "bot task status" })`Done`;
      case "failed":
        return gt({ context: "bot task status" })`Failed`;
      case "stopped":
        return gt({ context: "the owner stopped the bot while it was working" })`Stopped`;
    }
  };
}

export function ShowOlder({
  loading,
  onClick,
}: {
  readonly loading: boolean;
  readonly onClick: () => void;
}) {
  return (
    <div className="flex justify-center pt-3">
      <Button variant="outline" size="sm" disabled={loading} onClick={onClick}>
        {loading ? <Spinner size="sm" /> : null}
        <T>Show older</T>
      </Button>
    </div>
  );
}
