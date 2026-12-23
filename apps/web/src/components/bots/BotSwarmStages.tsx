import { workflowStepTime } from "@stego-dev/client-runtime/workflows";
import type { EnvironmentId } from "@stego-dev/contracts";
import { useGT, useMessages } from "gt-react";

import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";
import { WorkElapsed } from "./BotLiveTurn";
import { SwarmStageMark } from "./BotSwarmPhase";
import type { SwarmStage, SwarmStageState } from "./botSwarmRun.logic";
import { useSwarmStageWord } from "./useSwarmWords";

/** The stages every swarm goes through, on one line. In a narrow place only the current one is named. */
export function BotSwarmStages({
  stages,
  environmentId,
}: {
  readonly stages: ReadonlyArray<SwarmStage>;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const locale = useFormattingLocale();
  const word = useSwarmStageWord();
  const stateWord: Record<SwarmStageState, string> = {
    todo: gt({ context: "state of a swarm stage" })`not reached`,
    active: gt({ context: "state of a swarm stage" })`under way`,
    asking: gt({ context: "state of a swarm stage" })`waits for you`,
    paused: gt({ context: "state of a swarm stage" })`paused`,
    done: gt({ context: "state of a swarm stage" })`done`,
    failed: gt({ context: "state of a swarm stage" })`failed`,
    declined: gt({ context: "state of a swarm stage" })`turned down`,
    stopped: gt({ context: "state of a swarm stage" })`stopped`,
  };
  return (
    <ol aria-label={gt`Stages`} className="@container/stages flex min-w-0 items-center">
      {stages.map((stage, index) => {
        const reached = stage.state !== "todo";
        const live = stage.state === "active" || stage.state === "asking";
        const current = live || stage.state === "paused";
        const ms =
          stage.startedAt === null || stage.endedAt === null
            ? null
            : Date.parse(stage.endedAt) - Date.parse(stage.startedAt);
        return (
          <li
            key={stage.id}
            aria-current={current ? "step" : undefined}
            className="flex min-w-0 items-center"
          >
            {index === 0 ? null : (
              <span
                aria-hidden
                className="mx-2 h-px w-3 shrink-0 bg-border @md/stages:mx-2.5 @2xl/stages:w-5"
              >
                <span
                  data-reached={reached || undefined}
                  className="block size-full origin-left scale-x-0 bg-foreground/35 transition-[scale] duration-900 ease-drawer data-reached:scale-x-100 motion-reduce:transition-none rtl:origin-right"
                />
              </span>
            )}
            <SwarmStageMark id={stage.id} state={stage.state} />
            <span
              aria-hidden
              className={cn(
                "ms-1.5 shrink-0 text-xs leading-5 whitespace-nowrap transition-colors duration-300 motion-reduce:transition-none",
                current
                  ? "font-medium text-foreground"
                  : "hidden text-muted-foreground @md/stages:inline",
              )}
            >
              {word(stage.id)}
            </span>
            {live && stage.startedAt !== null ? (
              <span className="ms-1.5 flex shrink-0 items-center">
                <WorkElapsed startedAt={stage.startedAt} environmentId={environmentId} />
              </span>
            ) : ms !== null && ms >= 1000 ? (
              <span className="ms-1.5 hidden shrink-0 text-2xs whitespace-nowrap text-muted-foreground tabular-nums @2xl/stages:inline">
                {workflowStepTime(ms, messages, locale)}
              </span>
            ) : null}
            <span className="sr-only">{`${word(stage.id)}, ${stateWord[stage.state]}`}</span>
          </li>
        );
      })}
    </ol>
  );
}
