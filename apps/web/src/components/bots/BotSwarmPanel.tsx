import type { EnvironmentProject } from "@stego-dev/client-runtime/state/models";
import type { Bot, EnvironmentId, WorkflowRun } from "@stego-dev/contracts";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, ListChecksIcon, MessagesSquareIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { botComposerParentKey, useSwarmDraft } from "~/state/bots";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { Segmented } from "../Segmented";
import { isLiveSwarmId } from "../swarm/liveSwarm.logic";
import { LiveSwarmPage } from "../swarm/LiveSwarmPage";
import { LiveSwarmStart } from "../swarm/LiveSwarmStart";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { botToneStyle } from "./BotMessage";
import { BotSwarmComposer } from "./BotSwarmComposer";
import { BotSwarmRun, SwarmRunFrame } from "./BotSwarmRun";
import { BotSwarmRunList, NEW_SWARM_KEY, type SwarmListEntry } from "./BotSwarmRunList";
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

// The list keeps its own column from this width on; below it, a swarm opens over the list.
const SWARM_WIDE_LAYOUT_MIN_WIDTH = 640;
const SWARM_LIST_WIDTH = 272;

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
 * The two ways a team works: talking to each other all the while, or by a plan the owner approves,
 * everyone apart in a worktree and merged at the end.
 */
type SwarmWay = "live" | "merge";

/**
 * The master bot's other surface: its swarms on one side, and on the other either the one being
 * read or the page that starts a new one. A run is shown only while it is provably this bot's.
 */
export function BotSwarmPanel({
  bot,
  environmentId,
  workspaceProject,
  workspaceLabel,
  workspaceRoot,
  liveSwarms,
  workflows,
  workflowsOff,
  canOperate,
  providersLoaded,
  noModelsConnected,
  asked,
  askedMember,
  onAsk,
}: {
  readonly bot: Bot;
  readonly environmentId: EnvironmentId;
  readonly workspaceProject: EnvironmentProject | undefined;
  readonly workspaceLabel: string;
  readonly workspaceRoot: string | undefined;
  /** Whether the server has live swarms. An older one only knows the other way. */
  readonly liveSwarms: boolean;
  /** Whether the Workflows that way runs on are switched on. */
  readonly workflows: boolean;
  /** Stands where such a run would start while Workflows are off. */
  readonly workflowsOff: ReactNode;
  readonly canOperate: boolean;
  readonly providersLoaded: boolean;
  readonly noModelsConnected: boolean;
  /** The swarm the address names, and whom in it. */
  readonly asked: string | null;
  readonly askedMember: string | null;
  readonly onAsk: (key: string | null, member: string | null) => void;
}) {
  const gt = useGT();
  const teams = useEnvironmentQuery(
    liveSwarms ? serverEnvironment.liveSwarms({ environmentId, input: {} }) : null,
  );
  const live = useEnvironmentQuery(
    workflows ? serverEnvironment.workflowsLive({ environmentId, input: {} }) : null,
  );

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

  // Both kinds in one list by when they began: nothing changes its place because it is busy.
  const entries: ReadonlyArray<SwarmListEntry> = [
    ...(teams.data ?? [])
      .filter((swarm) => swarm.botId === bot.id)
      .map((swarm) => ({ kind: "live" as const, key: swarm.id, at: swarm.createdAt, swarm })),
    ...runs.map((run) => ({ kind: "run" as const, key: run.runId, at: run.startedAt, run })),
  ].toSorted((left, right) => right.at.localeCompare(left.at));

  // What the owner picked stays through live updates and remounts, for this bot on this
  // environment. On a narrow screen it opens only when they ask for it here and now.
  const [picked, setPicked] = useState<string | null>(() =>
    readSelectedSwarmRunId(environmentId, bot.id),
  );
  const [entered, setEntered] = useState(false);
  const [from, setFrom] = useState<"forward" | "back" | null>(null);
  const [started, setStarted] = useState<WorkflowRun | null>(null);
  const [way, setWay] = useState<SwarmWay>("live");
  const draft = useSwarmDraft(botComposerParentKey(environmentId, bot.id)).request.trim();
  const loading =
    (live.isPending && live.data === null) || (teams.isPending && teams.data === null);
  const error =
    (teams.data === null ? teams.error : null) ?? (live.data === null ? live.error : null);
  const empty =
    !loading && error === null && entries.length === 0 && started === null && asked === null;
  // A goal someone is still writing stays in front of them, whatever else starts meanwhile. Until
  // the list is here nothing opens by itself, so no page is swapped for another under their hands.
  const page =
    asked ??
    picked ??
    (draft !== "" ? NEW_SWARM_KEY : (entries[0]?.key ?? (loading ? null : NEW_SWARM_KEY)));
  const onPage = entered || asked !== null;
  const listVisible = wide || (!onPage && !empty);
  const pageVisible = wide || onPage || empty;
  const teamId = page !== null && isLiveSwarmId(page) ? page : null;
  const runId = page === NEW_SWARM_KEY || teamId !== null ? null : page;

  const pick = (key: string | null) => {
    setPicked(key);
    rememberSelectedSwarmRunId(environmentId, bot.id, key === NEW_SWARM_KEY ? null : key);
  };
  const open = (key: string) => {
    pick(key);
    setFrom("forward");
    setEntered(true);
    // A live swarm has an address of its own, for a link to it and to anyone in it.
    onAsk(isLiveSwarmId(key) ? key : null, null);
  };
  const back = () => {
    setFrom("back");
    setEntered(false);
    if (asked !== null) onAsk(null, null);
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

  const newRun = !workflows ? (
    workflowsOff
  ) : (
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
  const newPage = !liveSwarms ? (
    newRun
  ) : (
    <>
      <div className="flex shrink-0 justify-center px-4 pt-3">
        <Segmented
          size="sm"
          label={gt`How the team works`}
          value={way}
          onChange={setWay}
          options={[
            {
              value: "live",
              icon: MessagesSquareIcon,
              label: gt({ context: "kind of swarm: its members talk while they work" })`Live team`,
            },
            {
              value: "merge",
              icon: ListChecksIcon,
              label: gt({
                context: "kind of swarm: a plan is approved, then branches are merged",
              })`Plan, then merge`,
            },
          ]}
        />
      </div>
      <div key={way} className="flex min-h-0 flex-1 flex-col motion-safe:animate-label-in">
        {way === "live" ? (
          <LiveSwarmStart
            bot={bot}
            environmentId={environmentId}
            workspaceLabel={workspaceLabel}
            providersLoaded={providersLoaded}
            noModelsConnected={noModelsConnected}
            onStarted={(swarm) => open(swarm.id)}
          />
        ) : (
          newRun
        )}
      </div>
    </>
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
            wide ? "shrink-0 border-e border-border/60" : pageClassName,
          )}
          style={wide ? { width: SWARM_LIST_WIDTH } : undefined}
        >
          <BotSwarmRunList
            environmentId={environmentId}
            entries={entries}
            questions={questions}
            botName={bot.name}
            draft={draft}
            activeKey={wide ? page : null}
            loading={loading}
            error={error}
            onRetry={() => {
              if (teams.error !== null) teams.refresh();
              if (live.error !== null) live.refresh();
            }}
            onSelect={open}
            onNew={() => open(NEW_SWARM_KEY)}
            onRemoved={(key) => {
              if (key !== page) return;
              pick(null);
              if (asked !== null) onAsk(null, null);
            }}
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
          ) : teamId !== null ? (
            <LiveSwarmPage
              swarmId={teamId}
              environmentId={environmentId}
              hue={bot.avatarHue}
              narrow={!wide}
              width={wide ? layoutWidth - SWARM_LIST_WIDTH : layoutWidth}
              workspaceRoot={workspaceRoot}
              pickedHandle={askedMember}
              onPickMember={(handle) => onAsk(teamId, handle)}
              onBack={back}
              onNew={() => open(NEW_SWARM_KEY)}
              onRemoved={() => {
                pick(null);
                back();
              }}
            />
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
