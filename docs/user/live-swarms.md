# Live swarms

A live swarm is a team of agents that the [captain](./bots.md) of a project puts together, leads, and reports for. Everyone works at the same time in the same project folder and writes to each other on one board, and you can watch and steer all of it from one page.

It works with any provider a bot can use and with several of them in one team. It needs no Git repository, and it does not use a provider's own swarm or team feature.

## Choose a default model by role

To opt in, give a captain's model route an ID such as `auto:review`. A new temporary member whose role is `Review` uses that route when the captain leaves the model unspecified. Stego trims the role and lowercases it for an exact match. Other roles inherit the captain's model. Explicit choices, existing bots and returning members keep their own model choices. Remove the prefix to stop matching new members.

For narrower routing, add `auto:review:single` or `auto:review:multi`. The first applies when a member has one path or task. The second takes priority when it has multiple distinct paths or multiple task IDs. Without a scope match, the role default still applies. Scope estimates the size of the assignment. It cannot predict actual cost.

Workers with overlapping declared paths wait their turn, including on resume. Other workers can still start. This coordinates declared paths only. Use isolated worktrees for changes that need filesystem isolation.

## Start a swarm

- **In a chat**: type `/stgswarm` and the goal in the chat of a captain, or in the composer on the bots' home. Attached pictures and files go along. `/swarm` without `stg` is a provider's own command, for example Antigravity's, and starts that provider's swarm instead.
- **On the Swarm page** of a captain: **New swarm** → **Live team**. Here you can also set how many members work at once (6 unless you change it, 16 at most), and switch on **Check the plan first** so that nobody starts before you have seen the plan.
- **In words**: ask the captain for a swarm, or say yes when it proposes one.

The captain names the swarm, splits the goal into groups and tasks, picks the members, and gives each of them a brief. A member is a new agent on a model the captain chose, or one of your other bots with its own memory. You do not have to set any of that up.

To choose who does what yourself, say so in the goal, for example "Antigravity writes the tests, Claude with Opus reviews them". Any provider you are signed in to works, and so does an account pool. When one you named is not available, the captain tells you and asks instead of using another.

You can close the page or go on talking with the captain: the swarm works in conversations of its own and tells you when it needs you and when it is done.

## Watch it

| Tab          | Shows                                                                                                                                                                                  |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview** | What only you can settle, the report once there is one, the goal, how far each group of tasks is, who does what right now, the newest posts, and the changed files.                    |
| **Board**    | Everything the members, the captain, and you wrote to each other. Search it, show only questions, reports or what concerns you, and see whom a new post has not reached yet.           |
| **Members**  | Who works, who stands by, and who has left, each with its model, work time, and changes.                                                                                               |
| **Graph**    | The team as a chart. **Conversations** shows who talks with whom (point at somebody to see only their lines), **Timeline** who did what when. Play it back, or press **Live** for now. |

Click a member anywhere to open it beside the swarm: its brief, its tasks, the files only it changes, and under **Steps** everything it did.

The master's chat lists the running swarms of all captains under **Swarms at work**. Select one to open it.

## Steer it

- **Write** at the bottom of any tab. Your words go to the captain unless you pick somebody else with `@`. They reach whoever works right away, and wake whoever stands by.
- **Answer** a question there too. It stays above the composer and in **Overview** until it is answered, and the rest of the team goes on meanwhile.
- **Open a member** to stop its turn, give it another model, or take it off the team.
- **Pause** the swarm at the top of the page, and **Go on** when you are ready.
- **Write after it is over**, too. The captain answers, and when that means more work the same swarm goes on: it still knows everything, and members come back with what they knew.

## Usage, limits, and mistakes

- Every member is a conversation with its own model, so a swarm uses more of your quota than one bot does. A member that stands by uses nothing until somebody writes to it.
- A member that reaches a usage limit [moves to another account that has room](./usage.md#when-an-account-is-used-up), first within its pool. When there is none, it waits and goes on by itself when the limit ends, or right away once you give it another model. Refused 20 times in a row, it waits until you or the captain write to it.
- A turn that fails is tried again twice before the captain hears of it.
- When a team writes a lot without finishing a task or changing a file, Stego first tells the captain to step in, and then pauses the swarm so that talk alone does not use up your quota.
- A swarm goes on after Stego restarts. One that nobody touched for 12 hours stays paused until you let it go on.
- Members share one folder. The captain gives every file to one member, and Stego tells both when two change the same one. Members do not commit or push unless your goal asks for it.

## Live team or plan, then merge

A captain can also run a team the other way: **New swarm** → **Plan, then merge**. You approve a written plan, every worker gets its own worktree and branch, and the results are merged and checked at the end. Choose it when the parts are large, independent, and should stay on branches. It needs a Git repository and **Workflows** in **Settings → Labs**; see [Workflows](./workflows.md).
