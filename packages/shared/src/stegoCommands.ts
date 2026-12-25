import {
  isCompactionCommandMessage,
  parseGoalCommand,
  type ServerProvider,
  type ServerProviderSlashCommand,
} from "@stego-dev/contracts";

import { USAGE_LIMITS_COMMAND } from "./usageLimits.ts";

/** `/name` at the start of a message, alone or before white space. Provider names may hold spaces. */
export function opensWithCommand(text: string, name: string): boolean {
  const draft = text.trimStart();
  return (
    draft.slice(0, name.length + 1).toLowerCase() === `/${name}` &&
    !/\S/u.test(draft.charAt(name.length + 1))
  );
}

const driverOf = (providers: readonly ServerProvider[], instanceId: string | null | undefined) =>
  providers.find((provider) => provider.instanceId === instanceId)?.driver;

/**
 * The commands an account's agent takes in this folder. An account that has not run yet knows none,
 * so it lists what the other accounts of the same agent know.
 */
export function providerSlashCommands(
  providers: readonly ServerProvider[],
  instanceId: string | null | undefined,
  cwd: string | null | undefined,
): readonly ServerProviderSlashCommand[] {
  const commandsOf = (provider: ServerProvider) =>
    (cwd ? provider.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd) : undefined)
      ?.slashCommands ?? provider.slashCommands;
  const selected = providers.find((provider) => provider.instanceId === instanceId);
  if (!selected) return [];
  const own = commandsOf(selected);
  // Registry agents share one driver without being the same agent.
  if (
    own.some(({ name }) => name !== USAGE_LIMITS_COMMAND.name) ||
    selected.driver === "acpRegistry"
  )
    return own;
  const known = providers
    .filter((provider) => provider.driver === selected.driver)
    .flatMap(commandsOf);
  return [...new Map(known.map((command) => [command.name.toLowerCase(), command])).values()];
}

/**
 * Lower-case names of `providerSlashCommands`, without the one Stego's server adds itself. Null while
 * they are not known: Antigravity and the registry agents tell theirs only in a session.
 */
export function providerCommandNames(
  providers: readonly ServerProvider[],
  instanceId: string | null | undefined,
  cwd: string | null | undefined,
): ReadonlySet<string> | null {
  const names = new Set(
    providerSlashCommands(providers, instanceId, cwd)
      .map(({ name }) => name.toLowerCase())
      .filter((name) => name !== USAGE_LIMITS_COMMAND.name),
  );
  const driver = driverOf(providers, instanceId);
  return names.size === 0 && (driver === "antigravity" || driver === "acpRegistry") ? null : names;
}

export function opensWithProviderCommand(text: string, names: ReadonlySet<string> | null): boolean {
  return names !== null && [...names].some((name) => opensWithCommand(text, name));
}

/**
 * Whether the agent runs a bot's message as its own command, which it does only when the message
 * reaches it bare. Never `/logout`: nothing checks a bot's work for the right to manage providers.
 */
export function isNativeBotCommand(
  message: { readonly text: string; readonly attachments?: ReadonlyArray<unknown> | undefined },
  providers: readonly ServerProvider[],
  instanceId: string | null | undefined,
  cwd: string | null | undefined,
): boolean {
  // Codex reads no commands: Stego carries these two out for it, and only without files.
  if (driverOf(providers, instanceId) === "codex")
    return (
      parseGoalCommand(message) !== null || isCompactionCommandMessage({ role: "user", ...message })
    );
  return (
    !opensWithCommand(message.text, "logout") &&
    opensWithProviderCommand(message.text, providerCommandNames(providers, instanceId, cwd))
  );
}

/**
 * Everything Stego adds is `/stg…`; other names are the provider's. A draft that opens with the name
 * one of `own` had before the prefix gets the new one, unless the provider has a command of that
 * name or its commands are not known yet.
 */
export function renamedStegoCommand(
  text: string,
  own: readonly string[],
  names: ReadonlySet<string> | null,
): { readonly name: string; readonly text: string } | null {
  if (names === null || opensWithProviderCommand(text, names)) return null;
  const name = own.find((candidate) => opensWithCommand(text, candidate));
  return name === undefined
    ? null
    : { name, text: `/stg${name}${text.trimStart().slice(name.length + 1)}` };
}
