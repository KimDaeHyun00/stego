import type { EnvironmentProject } from "@stego-dev/client-runtime/state/models";
import type { Bot, EnvironmentId, WorkflowRun } from "@stego-dev/contracts";
import { T } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { botComposerParentKey, useSwarmDraft } from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { botToneStyle } from "./BotMessage";
import { BotSwarmComposer } from "./BotSwarmComposer";
import { BotSwarmRun, SwarmRunFrame } from "./BotSwarmRun";
import { BotSwarmRunList, NEW_SWARM_KEY } from "./BotSwarmRunList";
import {
  MASTER_SWARM_APPROVE_ASK,
  isMasterSwarmRunOfBot,
  masterSwarmBotTag,
  masterSwarmQuestionBotId,
  masterSwarmRunsOfBot,
  readRecordedSwarmRunIds,
  readSelectedSwarmRunId,
  recordSwarmRunId,
  rememberSelectedSwarmRunId,
  rememberSwarmPlan,
} from "./masterSwarm.logic";

// The list keeps its own column from this width on; below it, a run opens over the list.
const SWARM_WIDE_LAYOUT_MIN_WIDTH = 640;

const pageClassName =
  "flex min-h-0 min-w-0 flex-1 flex-col transition-[translate,opacity] duration-350 ease-drawer motion-reduce:transition-none data-[from=back]:starting:-translate-x-8 data-[from=back]:starting:opacity-0 data-[from=forward]:starting:translate-x-8 data-[from=forward]:starting:opacity-0 data-[from=beside]:starting:opacity-0";

/** A run between its start and the first word the server has about it. */
function justStarted(bot: Bot, runId: string, request: string): WorkflowRun {
  const now = new Date().toISOString();
  return {
    runId,
    workflow: "stego-master-swarm",
    version: 2,
    title: request,
    status: "running",
    detail: null,
    result: null,
    pauses: 0,
    retired: false,
    resumesAt: null,
    parentRunId: null,
    parentStep: null,
    tags: [masterSwarmBotTag(bot.id)],
    startedAt: now,
    updatedAt: now,
    endedAt: null,
  };
}

function Centered({ children }: { readonly children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-5 py-10 text-center">
      {children}
    </div>
  );
}

/**
 * The master bot's other surface: its swarms on one side, and on the other either the one being
 * read or the page that starts a new one. A run is shown only while it is provably this bot's.
 */
export function BotSwarmPanel({
  bot,
  environmentId,
  workspaceProject,
  canOperate,
  providersLoaded,
  noModelsConnected,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly workspaceProject: EnvironmentProject | undefined;
  readonly canOperate: boolean;
  readonly providersLoaded: boolean;
  readonly noModelsConnected: boolean;
}) {
  const live = useEnvironmentQuery(serverEnvironment.workflowsLive({ environmentId, input: {} }));

  // The recorded ids are read fresh each render: every write, a started swarm or a verified
  // approval, already re-renders through what caused it.
  const recordedIds = readRecordedSwarmRunIds(environmentId, bot.id);
  const questions = live.data?.questions ?? [];
  const proven = questions.filter((question) => masterSwarmQuestionBotId(question) === bot.id);
  const provenRunIds = new Set(proven.map((question) => question.runId));
  const provenKey = [...provenRunIds].sort().join("\n");
  const keepProven = useStableCallback(() => {
    for (const { runId, name, request } of proven) {
      recordSwarmRunId(environmentId, bot.id, runId);
      if (name !== MASTER_SWARM_APPROVE_ASK) continue;
      rememberSwarmPlan(runId, (request as { readonly data?: unknown } | null)?.data);
    }
  });
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- keeps what the live subscription verified in browser storage, so a proven run stays this bot's and keeps its plan after its question closes
  useEffect(() => {
    if (provenKey !== "") keepProven();
  }, [keepProven, provenKey]);
  // A list leaves a long result out. Once a finished run was read, its row says how it went.
  const [read, setRead] = useState<ReadonlyMap<string, WorkflowRun>>(new Map());
  const runs = masterSwarmRunsOfBot(live.data?.runs ?? [], bot.id, recordedIds, provenRunIds).map(
    (entry) => read.get(entry.runId) ?? entry,
  );

  const layoutRef = useRef<HTMLDivElement | null>(null);
  const [layoutWidth, setLayoutWidth] = useState<number | null>(null);
  // oxlint-disable-next-line stego/no-unreasoned-state-sync -- measures the surface so list and page follow its real width rather than the viewport
  useLayoutEffect(() => {
    const layout = layoutRef.current;
    if (layout === null) return;
    const measure = () => setLayoutWidth(layout.clientWidth);
    measure();
    return observeResize(layout, measure);
  }, []);
  const wide = layoutWidth !== null && layoutWidth >= SWARM_WIDE_LAYOUT_MIN_WIDTH;

  // What the owner picked stays through live updates and remounts, for this bot on this
  // environment. On a narrow screen it opens only when they ask for it here and now.
  const [picked, setPicked] = useState<string | null>(() =>
    readSelectedSwarmRunId(environmentId, bot.id),
  );
  const [entered, setEntered] = useState(false);
  const [from, setFrom] = useState<"forward" | "back" | null>(null);
  const [started, setStarted] = useState<WorkflowRun | null>(null);
  const draft = useSwarmDraft(botComposerParentKey(environmentId, bot.id)).request.trim();
  const loading = live.isPending && live.data === null;
  const empty = !loading && live.error === null && runs.length === 0 && started === null;
  // A goal someone is still writing stays in front of them, whatever else starts meanwhile. Until
  // the list is here nothing opens by itself, so no page is swapped for another under their hands.
  const page =
    picked ?? (draft !== "" ? NEW_SWARM_KEY : (runs[0]?.runId ?? (loading ? null : NEW_SWARM_KEY)));
  const listVisible = wide || (!entered && !empty);
  const pageVisible = wide || entered || empty;
  const runId = page === NEW_SWARM_KEY ? null : page;

  const open = (key: string) => {
    setPicked(key);
    rememberSelectedSwarmRunId(environmentId, bot.id, key === NEW_SWARM_KEY ? null : key);
    setFrom("forward");
    setEntered(true);
  };
  const back = () => {
    setFrom("back");
    setEntered(false);
  };

  const detail = useEnvironmentQuery(
    runId === null || !pageVisible
      ? null
      : serverEnvironment.workflowRun({ environmentId, input: { runId } }),
  );
  // An answer is shown only while it proves this bot's ownership by the same strict rule as the
  // list, never for its id alone.
  const answered =
    runId !== null && detail.data?.run.runId === runId ? (detail.data?.run ?? null) : null;
  const owned =
    answered === null ||
    isMasterSwarmRunOfBot(answered, bot.id, recordedIds) ||
    provenRunIds.has(answered.runId);
  const run =
    answered ??
    runs.find((entry) => entry.runId === runId) ??
    (started?.runId === runId ? started : null);
  if (answered !== null && owned && answered.endedAt !== null && !read.has(answered.runId)) {
    setRead(new Map(read).set(answered.runId, answered));
  }

  const newPage = (
    <BotSwarmComposer
      bot={bot}
      environmentId={environmentId}
      workspaceProject={workspaceProject}
      canOperate={canOperate}
      providersLoaded={providersLoaded}
      noModelsConnected={noModelsConnected}
      onStarted={(id, request) => {
        recordSwarmRunId(environmentId, bot.id, id);
        setStarted(justStarted(bot, id, request));
        open(id);
      }}
    />
  );

  return (
    <div
      ref={layoutRef}
      style={botToneStyle(bot.avatarHue)}
      className="bot-tone flex min-h-0 flex-1 overflow-hidden"
    >
      {layoutWidth !== null && listVisible ? (
        <div
          data-from={wide ? undefined : (from ?? undefined)}
          className={cn(
            "min-h-0 overflow-y-auto",
            wide ? "w-68 shrink-0 border-e border-border/60" : pageClassName,
          )}
        >
          <BotSwarmRunList
            runs={runs}
            questions={questions}
            botName={bot.name}
            draft={draft}
            activeKey={wide ? page : null}
            loading={loading}
            error={live.data === null ? live.error : null}
            onRetry={live.refresh}
            onSelect={open}
            onNew={() => open(NEW_SWARM_KEY)}
          />
        </div>
      ) : null}
      {layoutWidth !== null && pageVisible ? (
        <div
          key={page ?? "loading"}
          data-from={from === null ? undefined : wide ? "beside" : from}
          className={pageClassName}
        >
          {page === null ? (
            <Centered>
              <Spinner size="sm" />
            </Centered>
          ) : runId === null ? (
            wide || empty ? (
              newPage
            ) : (
              <SwarmRunFrame
                narrow
                onBack={back}
                heading={
                  <h2 className="text-base leading-7 font-semibold text-foreground">
                    <T>New swarm</T>
                  </h2>
                }
              >
                {newPage}
              </SwarmRunFrame>
            )
          ) : !owned ? (
            <Centered>
              <p className="max-w-72 text-sm leading-6 text-pretty text-muted-foreground">
                <T>
                  This run could not be verified as one of this bot's swarms, so it stays closed.
                </T>
              </p>
              {wide ? null : (
                <Button size="sm-touch" variant="outline" onClick={back}>
                  <ArrowLeftIcon />
                  <T>Back to runs</T>
                </Button>
              )}
            </Centered>
          ) : run !== null && (detail.error === null || answered !== null) ? (
            <BotSwarmRun
              bot={bot}
              environmentId={environmentId}
              run={run}
              steps={answered === null ? null : (detail.data?.steps ?? null)}
              questions={questions.filter((question) => question.runId === runId)}
              canOperate={canOperate}
              narrow={!wide}
              onBack={back}
            />
          ) : (
            <SwarmRunFrame narrow={!wide} onBack={back}>
              <Centered>
                {detail.error === null ? (
                  <Spinner size="sm" />
                ) : (
                  <>
                    <p role="alert" className="text-sm wrap-anywhere text-error-foreground">
                      {detail.error}
                    </p>
                    <Button size="sm-touch" variant="outline" onClick={detail.refresh}>
                      <T>Retry</T>
                    </Button>
                  </>
                )}
              </Centered>
            </SwarmRunFrame>
          )}
        </div>
      ) : null}
    </div>
  );
}
