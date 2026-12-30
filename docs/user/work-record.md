# Work record

The work record answers two questions: what did you ask for and how far is it, and where is that link you once shared. It covers code sessions and [bots](./bots.md) alike.

On web and desktop, choose **Work record** in the narrow bar at the left, or run **Open work record** or **Find a link you shared** from the command palette (`Cmd/Ctrl+K`). With several machines connected, pick one at the top. Each machine keeps its own record.

## Checklist

**Checklist** lists what you asked for on the left and shows one entry in full on the right. The arrow keys go from entry to entry. In a narrow window the entry covers the list, and `Esc` goes back to it.

- **Now** is what goes on at this moment. Whatever waits for you comes first. Work with a task list shows the step it is on and how many are done.
- Below it, what is over stands by day and by conversation, newest first, with one line about what came of it.
- **Questions** holds what you only asked about that day. It stays folded and does not count as work done.
- An entry in full shows its outcome, its steps, and what you wrote. **Open conversation** goes to the message it came from.

| State           | Meaning                                                      |
| --------------- | ------------------------------------------------------------ |
| **Queued**      | Waits for its turn                                           |
| **In progress** | An agent or one of its helpers is at work                    |
| **Needs you**   | Waits for your answer or approval                            |
| **Done**        | Finished. **Verified** means the bot's own checks passed too |
| **Failed**      | Ended with an error, which the entry shows                   |
| **Stopped**     | You or somebody else ended it early                          |

The states come from the work itself and change while you watch, so there is nothing to tick off by hand.

- Short replies such as "go on" belong to the request before them. They count as its follow-ups instead of standing in the list on their own.
- Scheduled tasks, bot routines, guests, helper agents, and work that bots hand to each other are left out, because you did not ask for those yourself. So are commands that only look after the conversation, such as `/compact`.
- Narrow the list by state, or to code sessions, bots, or one project, or search for words you used. **Show older** goes further back.

## Tasks beside the chat

When an agent works through a task list, the list stands beside the conversation, and each step is checked off as it gets done. It is the first part of the thread details card.

- [Fold the card](./thread-sidebar.md#usage-limits-subagents-and-thread-details) to keep only the current step, in the chat's title row. Select the step to see the list alone. A window without room for the card shows the step there from the start.
- A finished list leaves with your next message. One that still has open steps stays a few turns longer.
- To hide it, turn off **Agent tasks** in **Settings → Appearance → Thread details**.

Agents decide for themselves whether work needs a list, so a short request often has none.

## Links

**Links** keeps every web address you gave to a session, a bot, or a [swarm](./live-swarms.md), and says for each what it is and why you shared it. Links stand by day, and those from one message stay together. Search covers the name, the description, and the address, and the words and the conversation around a link.

- **A link you gave more than once** stays one entry. **Shared 3 times** lists every place, and each opens its conversation.
- **Edit** puts the name, the purpose, or the kind right, such as repository, skill, or docs. Your version stays when the link comes up again.
- **Hide from the list** takes a link away. **Hidden** shows those and brings them back.

Some addresses are left out on purpose: those in code blocks, those on your own machine or network, pairing links, and webhooks. Sign-in details, secrets, and tracking are cut from an address before it is kept. Of a message with more than 20 links, the first 20 count.

## Who writes the titles and reasons

Your [text generation model](./text-generation.md) writes the short titles, outcomes, and steps, and what a link is and why you shared it. For that, Stego sends it your requests and what the agent answered, or your words beside a link. It opens no page.

- It writes only while the work record is open: once for each entry, and again when the work went on. The first time can take a minute.
- Until a short title is available, the list uses the current step, reported result or completed steps. With no execution details it uses the goal or conversation name. Open the entry to read the original request.

## Deleted conversations

When you delete a conversation, a bot, or a swarm, its requests leave the checklist, and what was written about them and its links is erased. A link that you also gave somewhere else stays, with what is known from there.
