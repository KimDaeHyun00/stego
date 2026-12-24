import { LIVE_SWARM_OWNER, type LiveSwarm } from "@stego-dev/contracts";
import { UserIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { BotAvatar } from "../bots/BotAvatar";
import { BotLiveText } from "../bots/BotLiveText";
import { compactBotPreviewText } from "../bots/BotStatus.logic";
import { DotMatrix } from "../DotMatrix";
import {
  memberFace,
  memberMark,
  phaseMarks,
  type LiveSwarmPhase,
  type ShownMember,
  type ShownState,
} from "./liveSwarm.logic";
import type { SwarmPeople } from "./useSwarmPeople";
import type { LiveSwarmWords } from "./useLiveSwarmWords";

/** The person the bots work for: no bot's face, so nobody takes them for one. */
export function OwnerFace({ className }: { readonly className?: string | undefined }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-full bg-message text-message-foreground [&_svg]:size-3/5",
        className,
      )}
    >
      <UserIcon />
    </span>
  );
}

/** Whoever wrote something, at rest: what they do right now is told elsewhere. */
export function PersonFace({
  handle,
  people,
  className,
}: {
  readonly handle: string;
  readonly people: SwarmPeople;
  readonly className?: string | undefined;
}) {
  const person = people.find(handle);
  if (person === undefined)
    return handle === LIVE_SWARM_OWNER ? <OwnerFace className={className} /> : null;
  return <BotAvatar hue={person.hue} still className={className} />;
}

/** A member with the face that goes with what it does right now. */
export function MemberFace({
  member,
  className,
}: {
  readonly member: Pick<ShownMember, "avatarHue" | "state" | "activity">;
  readonly className?: string | undefined;
}) {
  const away = member.state === "retired" || member.state === "planned";
  return (
    <span
      className={cn(
        "flex shrink-0 transition-[opacity,filter] duration-500 motion-reduce:transition-none",
        away && "opacity-55 grayscale-50",
      )}
    >
      <BotAvatar
        hue={member.avatarHue}
        face={memberFace(member)}
        still={member.state !== "working" && member.state !== "starting"}
        className={className}
      />
    </span>
  );
}

/** The team in a few faces, the master first. Whoever does not fit is counted. */
export function FaceStack({
  swarm,
  most,
  className,
  faceClassName,
}: {
  readonly swarm: Pick<LiveSwarm, "faces" | "memberCount" | "status">;
  readonly most: number;
  readonly className?: string | undefined;
  readonly faceClassName: string;
}) {
  const faces = swarm.faces.slice(0, most);
  const more = swarm.memberCount - faces.length;
  return (
    <span aria-hidden className={cn("flex shrink-0 items-center gap-1", className)}>
      <span className="flex -space-x-1">
        {faces.map((face) => (
          <span
            key={face.handle}
            className="flex transition-[opacity,scale] duration-300 ease-spring starting:scale-50 starting:opacity-0 motion-reduce:transition-none"
          >
            <MemberFace
              member={{
                avatarHue: face.avatarHue,
                state: swarm.status === "done" ? "finished" : face.state,
                activity: null,
              }}
              className={faceClassName}
            />
          </span>
        ))}
      </span>
      {more > 0 ? (
        <span className="text-2xs text-muted-foreground tabular-nums">{`+${more}`}</span>
      ) : null}
    </span>
  );
}

const memberTones: Partial<Record<ShownState, string>> = {
  needs_owner: "text-info-foreground",
  paused: "text-warning-foreground",
  failed: "text-error-foreground",
};

/**
 * What a member does right now: its mark, and the words, which change in place. In a list a finished
 * member says how its work ended, because "Done" is the same for all of them.
 */
export function MemberStanding({
  member,
  words,
  listed = false,
  children,
  className,
}: {
  readonly member: Pick<ShownMember, "state" | "activity" | "heldBy" | "resumesAt"> &
    Partial<Pick<ShownMember, "lastWords">>;
  readonly words: LiveSwarmWords;
  readonly listed?: boolean;
  /** What stands behind the words, such as how long it has been. */
  readonly children?: ReactNode;
  readonly className?: string | undefined;
}) {
  const label = words.member(member);
  const working = member.state === "working";
  const ending =
    listed && member.state === "finished" ? compactBotPreviewText(member.lastWords) : null;
  return (
    <span
      ref={working ? observeVisibleAnimation : undefined}
      className={cn(
        "flex min-w-0 items-center gap-2 text-xs leading-4.5 text-muted-foreground",
        className,
      )}
    >
      <DotMatrix mark={memberMark(member)} />
      <span
        // A new file is not a new state, so only a change of state rises into place.
        key={working ? (member.activity?.kind ?? "working") : member.state}
        className={cn("min-w-0 truncate motion-safe:animate-label-in", memberTones[member.state])}
      >
        {working ? (
          <BotLiveText className="truncate">{label}</BotLiveText>
        ) : ending === null ? (
          label
        ) : (
          <>
            <span className="sr-only">{`${label}, `}</span>
            {ending}
          </>
        )}
      </span>
      {children}
    </span>
  );
}

export function PhaseMark({
  phase,
  className,
}: {
  readonly phase: LiveSwarmPhase;
  readonly className?: string | undefined;
}) {
  return (
    <DotMatrix
      mark={phaseMarks[phase]}
      className={cn(phase === "stopped" && "text-warning-foreground", className)}
    />
  );
}

/** The phase in a word. It has a color when it needs someone. */
export function PhaseWord({
  phase,
  words,
}: {
  readonly phase: LiveSwarmPhase;
  readonly words: LiveSwarmWords;
}) {
  return (
    <span
      key={phase}
      className={cn(
        "shrink-0 motion-safe:animate-label-in",
        phase === "asking"
          ? "text-info-foreground"
          : phase === "failed"
            ? "text-error-foreground"
            : (phase === "approval" ||
                phase === "stalled" ||
                phase === "stopped" ||
                phase === "partial" ||
                phase === "blocked") &&
              "text-warning-foreground",
      )}
    >
      {words.phase(phase)}
    </span>
  );
}
