# Live swarms

A live swarm is a team of agents on one board, led by the [captain](./19_bots.md) of a project. The
[user guide](../user/live-swarms.md) says what it does. This page says what has to stay true.

## Pieces

- [`LiveSwarmStore`](../../apps/server/src/swarm/LiveSwarmStore.ts) holds every swarm in memory and
  writes each change through to SQLite. All writes go through `update`, one at a time for each swarm.
- [`LiveSwarmService`](../../apps/server/src/swarm/LiveSwarmService.ts) starts members, hands them
  their posts, and follows their threads.
- [`liveSwarm.logic.ts`](../../apps/server/src/swarm/liveSwarm.logic.ts) decides without I/O: who gets
  a post, who works next, who hears the end of a turn.
- [`liveSwarmWords.ts`](../../apps/server/src/swarm/liveSwarmWords.ts) is every word an agent reads.
  It is model-facing text, and so are the [tools](../../apps/server/src/mcp/toolkits/swarm/tools.ts).
- [`components/swarm`](../../apps/web/src/components/swarm) is the page, and
  [`liveSwarms.ts`](../../packages/client-runtime/src/state/liveSwarms.ts) folds the server's frames.

## A member is a thread

Each member, and the captain while it leads, has an ordinary thread that carries
`swarm: { swarmId, handle }`. A swarm therefore runs on every provider that can call Stego's MCP tools,
and no adapter knows about swarms. Do not add a swarm path to an adapter, and do not lean on a
provider's own team feature: its members would be invisible to the board.

Member threads belong to the swarm. They stay out of the thread lists, and a link to one opens the
member on the swarm's page.

The lead names a member's model with `target`, which the resolver of `delegate_task` checks
(`resolveModelTarget`), or with `model`, which takes one from the owner's list. All of them are
resolved before anybody is added, so one that is refused adds nobody. Without either, a teammate bot
runs on its own model and a new agent on the lead's. A member that comes back keeps the model it had
unless the lead names another, because the owner may have changed it on the page.

## Posts and turns

- Posts are numbered, and `seenSeq` says up to which one a member has read. `sendingSeq` is written
  before a delivery and the delivery's command id is built from it, so a crash in between sends the
  same words again under the same id and they arrive once.
- A post wakes whoever stands by and steers whoever works. Nobody polls or sleeps: a waiting member
  costs nothing, and a tool that lets one wait would keep a turn open for hours.
- The words that end a turn go to whoever is still owed an answer (`answersTo`). Each reader they wake
  costs a turn, so a colleague who is through with its own work and asked nothing is left alone. The
  lead hears the end of everything it asked for: without that a finished swarm stands still.
- An open question to the owner never holds the others up.

## Coming to an end

Something always has to happen next. When nobody works and nobody waits for anything, the lead is asked
to go on, and after that the swarm is `stalled` and the owner sees why. When the members only talk
(`idleTalk`: no task done, no file changed), the lead is told first, and then the swarm is paused.

A word from the owner opens a finished swarm again. `ended` keeps how it had ended, so an answer that
led to no new work puts it back there instead of asking the lead for a second ending.

A usage limit is the server's own recovery first: another account with room, or a restart at the
reset. Others hear of it only when neither helped. Each restart is a new message, so the swarm counts
the refusals in a row itself, in `retries`. Where no reset is known, or after 20 of them, the member asks
again each hour, so nobody has to wake it.

## The page

- Frames hold only the rows that changed, and a list nothing touched stays the same array. What shows
  only names takes `peopleKey` instead of the members, whose work changes several times a second.
- `shownSwarm` turns the members who were there at an end into `finished`. To the server they are
  `retired`, like anyone who left along the way.
- The master's chat lists running swarms from the same board as the bots home (`buildHomeBoard`,
  `working`). It has no start button and no board of its own, because a swarm works in the folder of
  one project.
- The replay reads `moments`, one row for each change of state. A new state that should show in it has
  to be written as a moment.
- [`SwarmStage`](../../apps/web/src/components/swarm/SwarmStage.tsx) also draws the start page's demo.
  [React Flow](https://reactflow.dev) is only its canvas (`Stage`, shared with the org chart of the
  bots): `swarmLayout` decides where everyone stands and how lines run. Its nodes carry their size and `handles`, because React Flow drops every line
  while it measures a node again, and here they change several times a second.
