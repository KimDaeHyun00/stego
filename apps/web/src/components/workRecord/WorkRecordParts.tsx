import type { EnvironmentId, ProjectId, WorkSurface } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { BotIcon, SquareTerminalIcon } from "lucide-react";
import type { ReactNode } from "react";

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
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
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

/** Where something was said. Pressing the picked one again shows both. */
export function SurfaceFilter({
  value,
  onChange,
}: {
  readonly value: WorkSurface | null;
  readonly onChange: (value: WorkSurface | null) => void;
}) {
  const gt = useGT();
  return (
    <div role="group" aria-label={gt`Show by place`} className="flex flex-wrap gap-1.5">
      <FilterChip
        picked={value === "code"}
        onPick={() => onChange(value === "code" ? null : "code")}
      >
        <SquareTerminalIcon aria-hidden />
        <T>Code sessions</T>
      </FilterChip>
      <FilterChip picked={value === "bot"} onPick={() => onChange(value === "bot" ? null : "bot")}>
        <BotIcon aria-hidden />
        <T context="sidebar mode">Bots</T>
      </FilterChip>
    </div>
  );
}

const ALL_PROJECTS = "all";

/** Which project something was said in. With one project there is nothing to pick. */
export function ProjectFilter({
  environmentId,
  value,
  onChange,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: ProjectId | null;
  readonly onChange: (value: ProjectId | null) => void;
}) {
  const gt = useGT();
  const { nameOf, projects } = useRuleProjects(environmentId);
  if (projects.length < 2 && value === null) return null;
  return (
    <div className="w-44">
      <Select
        value={value ?? ALL_PROJECTS}
        onValueChange={(next) => onChange(projects.find(({ id }) => id === next)?.id ?? null)}
      >
        <SelectTrigger size="compact" aria-label={gt`Project`}>
          <SelectValue>{value === null ? gt`All projects` : nameOf(value)}</SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          <SelectItem value={ALL_PROJECTS}>
            <T>All projects</T>
          </SelectItem>
          {projects.map(({ id }) => (
            <SelectItem key={id} value={id}>
              {nameOf(id)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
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
