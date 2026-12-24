import { LIVE_SWARM_EVERYONE, LIVE_SWARM_OWNER, type LiveSwarmMember } from "@stego-dev/contracts";
import { useGT } from "gt-react";

export interface SwarmPerson {
  readonly handle: string;
  readonly name: string;
  readonly hue: number;
  readonly groupId: string | null;
}

export interface SwarmPeople {
  /** The members in the order they joined. */
  readonly members: ReadonlyArray<SwarmPerson>;
  readonly find: (handle: string) => SwarmPerson | undefined;
  /** Null for a name nobody in the swarm has. */
  readonly known: (handle: string) => string | null;
  readonly nameOf: (handle: string) => string;
  readonly names: (handles: ReadonlyArray<string>) => string;
}

/**
 * Who is who, as one string. A member's work changes many times a second and its name never, so what
 * only shows names is given this and does not render along with it.
 */
export const peopleKey = (
  members: ReadonlyArray<Pick<LiveSwarmMember, "handle" | "name" | "avatarHue" | "groupId">>,
) =>
  JSON.stringify(
    members.map(({ avatarHue, groupId, handle, name }) => [handle, name, avatarHue, groupId]),
  );

export function useSwarmPeople(key: string): SwarmPeople {
  const gt = useGT();
  const members = (
    JSON.parse(key) as ReadonlyArray<readonly [string, string, number, string | null]>
  ).map(([handle, name, hue, groupId]) => ({ handle, name, hue, groupId }));
  const byHandle = new Map(members.map((member) => [member.handle, member]));
  const find = (handle: string) => byHandle.get(handle);
  const known = (handle: string) =>
    handle === LIVE_SWARM_OWNER
      ? gt({ context: "the person reading, as one party of a conversation" })`You`
      : handle === LIVE_SWARM_EVERYONE
        ? gt({ context: "everybody in a swarm, as the receiver of a message" })`Everyone`
        : (byHandle.get(handle)?.name ?? null);
  const nameOf = (handle: string) => known(handle) ?? handle;
  return {
    members,
    find,
    known,
    nameOf,
    names: (handles) => handles.map(nameOf).join(", "),
  };
}
