import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@stego-dev/client-runtime/state/runtime";
import type { Bot, BotRoutine, BotTask, EnvironmentId } from "@stego-dev/contracts";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { BotRoutineClock } from "./BotRoutineClock";
import { useScheduleLabel } from "./BotRoutines";

const Answered = Schema.Array(Schema.String);

/**
 * A recommended bot comes with a time it could work at, switched off. Once it has finished
 * something, its owner knows whether that is worth having every day, so that is when to ask. Each
 * routine asks once.
 */
export function BotRoutineOffer({
  environmentId,
  bot,
  routines,
  tasks,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly routines: ReadonlyArray<BotRoutine>;
  /** The bot's own. */
  readonly tasks: ReadonlyArray<BotTask>;
}) {
  const gt = useGT();
  const scheduleText = useScheduleLabel(environmentId);
  const setEnabled = useAtomCommand(serverEnvironment.setBotRoutineEnabled, {
    label: "bot routine toggle",
    reportFailure: false,
  });
  const [answered, setAnswered] = useLocalStorage(
    "t3code:bots:routine-offers-answered",
    [],
    Answered,
  );
  const [saving, setSaving] = useState(false);
  const routine = routines.find(
    (candidate) =>
      candidate.botId === bot.id &&
      !candidate.enabled &&
      candidate.lastRunAt === null &&
      // One that a bot set up has a switch of its own in the chat, and off is the owner's answer.
      candidate.changedInTaskId === undefined &&
      candidate.schedule.type !== "once" &&
      !answered.includes(candidate.id),
  );
  const latest = tasks.toSorted((a, b) => b.ordinal - a.ordinal)[0];
  if (routine === undefined || latest?.kind !== "task" || latest.status !== "done") return null;

  const turnOn = async () => {
    setSaving(true);
    const result = await setEnabled({ environmentId, input: { id: routine.id, enabled: true } });
    setSaving(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const failure = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Could not turn on the routine.`,
      description: failure instanceof Error ? failure.message : undefined,
    });
  };

  return (
    <section
      aria-label={gt`Start by itself`}
      className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-2 glass-panel rounded-xl py-2 ps-3 pe-2 transition-[opacity,translate] duration-450 ease-spring starting:translate-y-2 starting:opacity-0 motion-reduce:transition-none"
    >
      <BotRoutineClock schedule={routine.schedule} className="size-4" />
      <span className="flex min-w-0 flex-1 basis-52 flex-col">
        <span className="text-sm leading-5 text-pretty text-foreground">
          {gt`Should ${{ bot: bot.name }} do this by itself from now on?`}
        </span>
        <span className="text-xs leading-4.5 text-muted-foreground">
          {scheduleText(routine.schedule)}
        </span>
      </span>
      <span className="ms-auto flex shrink-0 items-center gap-1">
        <Button
          size="xs"
          variant="ghost-muted"
          disabled={saving}
          onClick={() => setAnswered((current) => [...current, routine.id])}
        >
          <T>Not now</T>
        </Button>
        <Button size="xs" variant="outline" disabled={saving} onClick={() => void turnOn()}>
          {saving ? <Spinner size="sm" /> : null}
          {gt({ context: "button, switches a routine on" })`Turn on`}
        </Button>
      </span>
    </section>
  );
}
