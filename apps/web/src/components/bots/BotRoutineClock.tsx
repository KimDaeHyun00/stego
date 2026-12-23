import type { BotRoutineSchedule } from "@stego-dev/contracts";
import { RepeatIcon } from "lucide-react";

import { cn } from "~/lib/utils";

function clockTime(schedule: BotRoutineSchedule): readonly [number, number] | null {
  if (schedule.type === "interval") return null;
  if (schedule.type === "once") {
    const date = new Date(schedule.runAt);
    return Number.isNaN(date.getTime()) ? null : [date.getHours(), date.getMinutes()];
  }
  const [hours, minutes] = schedule.timeOfDay.split(":").map(Number);
  return hours === undefined || minutes === undefined ? null : [hours, minutes];
}

const handClassName =
  "origin-center transition-[rotate] duration-600 ease-spring motion-reduce:transition-none";

/** A small clock set to when a routine runs. Its hands turn as the time is edited. */
export function BotRoutineClock({
  schedule,
  className,
}: {
  readonly schedule: BotRoutineSchedule | null;
  readonly className?: string;
}) {
  const time = schedule === null ? null : clockTime(schedule);
  if (time === null) {
    return (
      <RepeatIcon
        aria-hidden
        strokeWidth={1.75}
        className={cn("size-5 shrink-0 text-icon-muted", className)}
      />
    );
  }
  const [hours, minutes] = time;
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      className={cn("size-5 shrink-0 text-icon-muted", className)}
    >
      <circle cx="12" cy="12" r="9.5" />
      <line
        x1="12"
        y1="12"
        x2="12"
        y2="8.25"
        className={handClassName}
        style={{ rotate: `${(hours % 12) * 30 + minutes / 2}deg` }}
      />
      <line
        x1="12"
        y1="12"
        x2="12"
        y2="5.75"
        className={handClassName}
        style={{ rotate: `${minutes * 6}deg` }}
      />
    </svg>
  );
}
