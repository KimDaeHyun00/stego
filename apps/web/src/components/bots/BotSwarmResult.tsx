import { T, msg, useGT } from "gt-react";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  FileCode2Icon,
  GitBranchIcon,
  GitCommitHorizontalIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { DotMatrix } from "../DotMatrix";
import type { DotMatrixMark } from "../dotMatrix.logic";
import { Button, InlineButton } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import type { SwarmIntegrationStatus, SwarmIntegrationView } from "./masterSwarm.logic";
import { useSwarmPathsText } from "./useSwarmWords";

const PATHS_SHOWN = 5;

const marks: Record<SwarmIntegrationStatus, DotMatrixMark> = {
  merged: "done",
  unchanged: "done",
  conflict: "problem",
  blocked: "failed",
};

function useIntegrationCopy(): (status: SwarmIntegrationStatus) => {
  readonly title: string;
  readonly text: string;
  readonly next: string;
} {
  const gt = useGT();
  return (status) => {
    switch (status) {
      case "merged":
        return {
          title: gt`Everything is on one branch`,
          text: gt`Worker changes were combined into one new local integration branch. Nothing was pushed, and the base branch and source checkout were not changed.`,
          next: gt`Review the branch and its commit, then merge or push it yourself when ready.`,
        };
      case "unchanged":
        return {
          title: gt`Nothing had to change`,
          text: gt`No worker changes differed from the approved base, so no integration branch was created.`,
          next: gt`If you expected changes, inspect the job evidence before starting another swarm.`,
        };
      case "conflict":
        return {
          title: gt`The branches collide`,
          text: gt`Overlapping or unresolved worker changes stopped automatic integration. The conflicted paths are kept for manual review; nothing was merged.`,
          next: gt`Resolve the listed paths in the worker worktrees, then integrate them manually or start a corrected swarm.`,
        };
      case "blocked":
        return {
          title: gt`Nothing was merged`,
          text: gt`Integration did not run, so no integration commit was created.`,
          next: gt`Fix the cause shown here or review the failed job evidence, then integrate manually or start a new swarm.`,
        };
    }
  };
}

const branchCopy = {
  target: "integration branch",
  unavailableMessage: msg("Clipboard API is unavailable while copying integration branch."),
  failureMessage: msg("Failed to copy integration branch to the clipboard."),
};
const commitCopy = {
  target: "integration commit",
  unavailableMessage: msg("Clipboard API is unavailable while copying integration commit."),
  failureMessage: msg("Failed to copy integration commit to the clipboard."),
};

function CopyValue({
  icon: Icon,
  label,
  value,
  target,
  copyLabel,
  copiedLabel,
}: {
  readonly icon: LucideIcon;
  readonly label: ReactNode;
  readonly value: string;
  readonly target: typeof branchCopy | typeof commitCopy;
  readonly copyLabel: string;
  readonly copiedLabel: string;
}) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target,
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy the integration value.`,
        description: error.message,
      });
    },
  });
  const actionLabel = isCopied ? copiedLabel : copyLabel;
  return (
    <div className="flex min-h-10 min-w-0 items-center gap-2.5 px-3 py-1">
      <Icon aria-hidden className="size-4 shrink-0 text-icon-muted" />
      <dt className="shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="ms-auto flex min-w-0 items-center gap-1">
        <span className="min-w-0 text-end font-mono text-xs leading-5 break-all text-foreground">
          {value}
        </span>
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={actionLabel}
              onClick={() => copyToClipboard(value)}
            />
          }
          label={actionLabel}
        >
          {isCopied ? <CheckIcon /> : <CopyIcon />}
        </SharedTooltipTrigger>
      </dd>
    </div>
  );
}

function PathList({ integration }: { readonly integration: SwarmIntegrationView }) {
  const gt = useGT();
  const pathsText = useSwarmPathsText();
  const [all, setAll] = useState(false);
  const { paths } = integration;
  if (paths.length === 0) return null;
  const shown = all ? paths : paths.slice(0, PATHS_SHOWN);
  const hidden = paths.length - PATHS_SHOWN;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <h4 className="text-2xs font-medium text-muted-foreground">{pathsText(integration)}</h4>
      <ul className="flex min-w-0 flex-col gap-1">
        {shown.map((path) => (
          <li
            key={path}
            className="flex min-w-0 items-start gap-1.5 text-xs leading-5 text-foreground/90"
          >
            <FileCode2Icon aria-hidden className="mt-0.75 size-3.5 shrink-0 text-icon-muted" />
            <span className="min-w-0 font-mono break-all">{path}</span>
          </li>
        ))}
      </ul>
      {hidden <= 0 ? null : (
        <span className="text-xs">
          <InlineButton
            tone="muted"
            touchTarget="padded"
            aria-expanded={all}
            onClick={() => setAll((current) => !current)}
          >
            {all ? gt`Show less` : gt`Show ${{ count: hidden }} more`}
            <ChevronDownIcon
              aria-hidden
              className={cn(
                "size-3 transition-transform duration-200 motion-reduce:transition-none",
                all && "rotate-180",
              )}
            />
          </InlineButton>
        </span>
      )}
    </div>
  );
}

/** What the swarm left behind, first thing on the page once it is over. */
export function BotSwarmResult({ integration }: { readonly integration: SwarmIntegrationView }) {
  const gt = useGT();
  const copy = useIntegrationCopy()(integration.status);
  const branch = integration.branch?.trim() || null;
  const commit = integration.commit?.trim() || null;
  const reason = integration.reason?.trim() || null;
  const problem = integration.status === "conflict" || integration.status === "blocked";
  return (
    <section className="flex min-w-0 flex-col gap-3 glass-panel rounded-xl px-3.5 py-3">
      <div className="flex min-w-0 items-start gap-2.5">
        <DotMatrix
          mark={marks[integration.status]}
          className={cn("mt-0.5", integration.status === "unchanged" && "text-muted-foreground")}
        />
        <div className="min-w-0 flex-1">
          <h3 className="text-sm leading-5 font-medium text-pretty text-foreground">
            {copy.title}
          </h3>
          <p className="mt-0.5 text-xs leading-5 text-pretty wrap-anywhere text-muted-foreground">
            {copy.text}
          </p>
        </div>
      </div>
      {reason === null ? null : (
        <p
          role={problem ? "alert" : undefined}
          className="rounded-lg bg-foreground/4 px-3 py-2 text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-foreground"
        >
          {reason}
        </p>
      )}
      {branch === null && commit === null ? null : (
        <dl className="flex min-w-0 flex-col divide-y divide-border/60 glass-panel rounded-lg">
          {branch === null ? null : (
            <CopyValue
              icon={GitBranchIcon}
              label={<T>Branch</T>}
              value={branch}
              target={branchCopy}
              copyLabel={gt`Copy integration branch`}
              copiedLabel={gt`Copied integration branch`}
            />
          )}
          {commit === null ? null : (
            <CopyValue
              icon={GitCommitHorizontalIcon}
              label={<T>Commit</T>}
              value={commit}
              target={commitCopy}
              copyLabel={gt`Copy integration commit`}
              copiedLabel={gt`Copied integration commit`}
            />
          )}
        </dl>
      )}
      <PathList integration={integration} />
      <p className="text-xs leading-5 text-pretty wrap-anywhere text-muted-foreground">
        {gt`Next step: ${{ action: copy.next }}`}
      </p>
    </section>
  );
}
