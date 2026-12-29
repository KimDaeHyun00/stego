# Work record

The work record answers two questions: what did you ask for and how far is it, and where is that link you once shared. It covers code sessions and [bots](./bots.md) alike.

On web and desktop, choose **Work record** in the narrow bar at the left, or run **Open work record** or **Find a link you shared** from the command palette (`Cmd/Ctrl+K`). With several machines connected, pick one at the top. Each machine keeps its own record.

## Checklist

**Checklist** lists everything you asked for, by day with the newest first. Each day says how much of it is done.

A row shows your request, one or two lines about what came of it, and where you asked. Select it to open that conversation.

| State           | Meaning                                                      |
| --------------- | ------------------------------------------------------------ |
| **Queued**      | Waits for its turn                                           |
| **In progress** | An agent or one of its helpers is at work                    |
| **Needs you**   | Waits for your answer or approval                            |
| **Done**        | Finished. **Verified** means the bot's own checks passed too |
| **Failed**      | Ended with an error, which the row shows                     |
| **Stopped**     | You or somebody else ended it early                          |

The states come from the work itself and change while you watch, so there is nothing to tick off by hand.

- Short replies such as "go on" belong to the request before them. They count as its follow-ups instead of standing in the list on their own.
- Scheduled tasks, bot routines, guests, helper agents, and work that bots hand to each other are left out, because you did not ask for those yourself. So are commands that only look after the conversation, such as `/compact`.
- Narrow the list by state, by code sessions or bots, or by project, or search for words you used. **Show older** goes further back.

## Links

**Links** keeps every web address you gave to a session, a bot, or a [swarm](./live-swarms.md), so you can find it again by what it was for. Search covers its name, purpose, and address, and the words and the conversation around it.

- **What it says about a link** comes from the conversation alone. The name is the title you wrote in front of the link, or else what the address says. The purpose is what the agent's answer said about it, or else your own words next to it. Stego opens no page for this and sends nothing anywhere.
- **A link you gave more than once** stays one entry that lists every place. Each place opens its conversation.
- **Edit** puts the name, the purpose, or the kind right, such as repository, skill, or docs. Your version stays when the link comes up again.
- **Hide from the list** takes a link away. **Hidden** shows those and brings them back.

Some addresses are left out on purpose: those in code blocks, those on your own machine or network, pairing links, and webhooks. Sign-in details, secrets, and tracking are cut from an address before it is kept. Of a message with more than 20 links, the first 20 count.

## Deleted conversations

When you delete a conversation, a bot, or a swarm, its requests leave the checklist, and what it said about a link is erased. A link that you also gave somewhere else stays, with what is known from there.
