# Bots that lead bots

Bots stand in three levels: the master over every project, a captain for each project, and the bots
below it. The [user guide](../user/bots.md) says what that does. This page says what has to stay true.

## Names

| On screen and to agents | Stored role | How many active             |
| ----------------------- | ----------- | --------------------------- |
| Master                  | `chief`     | One, in the scratch project |
| Captain                 | `master`    | One for each project        |
| Bot                     | `teammate`  | Any number                  |

The stored `master` is older than the levels, and other clients read it as the one that leads a project.
So it stays, and `BOT_ROLE_TITLE` in [`botPreamble.ts`](../../apps/server/src/bots/botPreamble.ts) turns
it into the word agents read. A new bot that takes a seat makes the bot that sat there a teammate
(`clearSeat` in [`BotService`](../../apps/server/src/bots/BotService.ts)).

## Who reaches whom

[`botReaches`](../../apps/server/src/bots/botReach.ts) is the only rule. It decides what `bot_send`
accepts and whom a bot sees in its roster, so an agent is never told of a bot it cannot write to.

## Work climbs back

- Work that a bot assigned is a queued task with `delegatedByTaskId`. A later turn that carries it on
  has `continuesTaskId`, always the original assignment and never the turn before.
- The assigner hears the result once: from the last turn of the assignment, when nothing it handed on
  is outstanding. A turn that ends with `needs_input` is reported at once, so a question climbs level
  by level until somebody can answer it.
- A request for a new bot does not climb. Its owner already sees it as a card, and the assignment
  counts as outstanding until the card is answered. Adding a bot with that name answers it too,
  because an owner may just type "yes".
- An archived bot finishes the turn it is in and starts no other. What waits in its queue is not
  outstanding, so archiving a bot can be what lets a result climb.

## The master has one thread

Every other bot has a thread for chat and one for its tasks. The master has one for both: its owner
answers by just typing, and an agent only understands "yes" in the thread where it asked. Permission
still follows the turn, so a chat asks before acting and a task runs in the bot's own mode.

## Adding bots

`bot_create` looks at the turn that calls it, not at what the agent says. In a turn its owner asked
for, the bot is made. In one another bot assigned, it becomes a `BotSuggestion` with `hire` for the
owner to answer. Teammates cannot call it, which is what keeps the depth at three. A bot added to a project
without a captain takes that seat, because the master reaches a project only through its captain.

## Moving bots

A bot's place is its role and its project, nothing else. `update` in `BotService` keeps every team led
when one of them changes:

- Whoever sits in the seat a bot takes gets the place that bot leaves.
- A captain that leaves its team hands it to the bot that has been there longest.
- A bot changes its project only once nothing is left to finish there. Its turns, the work it handed
  on, the bots it asked for and a swarm it is part of belong to that project. A role within the
  project can change at any time.
- In its new project a bot starts a new thread, because a thread belongs to one folder. Its chat still
  shows the old messages.

`alsoMoved` names the other bot of such a trade, which is what lets a client take the move back. Older
servers do none of this, so clients offer moves only with the `botPlaces` capability.

## The org chart

[`botChartLayout`](../../apps/web/src/components/bots/botChartLayout.ts) decides where everyone stands,
and [`Stage`](../../apps/web/src/components/swarm/Stage.tsx) is the canvas it shares with the swarm
graph. Every card has to contain `Ports`: React Flow draws no line to a card without handles.

[`dropOf`](../../apps/web/src/components/bots/botPlaces.ts) decides what a card dropped on another one
does. The card is drawn where the pointer holds it, not where React Flow says it is: `Stage` controls the
view, and React Flow loses count of a view it does not control while it pans at the edge.
