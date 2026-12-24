# Master, captains, and bots

A bot is an agent with a name, a job, a memory, and an AI of its own. Bots can lead each other, so that you talk to one of them and the work reaches all of them.

| Who         | Leads                   | How many             | Works with                             |
| ----------- | ----------------------- | -------------------- | -------------------------------------- |
| **Master**  | Every project           | One                  | You and every captain                  |
| **Captain** | The bots of one project | One for each project | The master and the bots of its project |
| **Bot**     | Nobody                  | As many as you need  | The captain and bots of its project    |

Bots of two projects do not write to each other. What one project needs from another goes through the master.

## Set it up

1. In bot mode choose **Create a bot** → **Master**, and pick the AI it runs on.
2. Ask the master for captains, for example "Add a captain to the shop on ChatGPT and one to the admin page on Claude". A bot you ask for is added right away. In a project without a captain, it becomes the captain.
3. Give the master a goal. It hands the work to the captain of the project, who hands the parts to its bots. Results come back the same way, and the master tells you.

You can still write to a captain or a bot yourself, and the master writes to a bot below a captain when you name it.

## Settle what only you can

Whatever waits for you stands in the master's chat, whichever bot it comes from:

- **A question.** A bot asks its captain, and the captain asks the master. What none of them can settle reaches you. Write your answer in the chat.
- **An approval.** Allow or refuse it on the card, or open the bot's own chat from there.
- **A new bot.** When a captain needs one more bot, a card shows its project, AI, job, and the reason. Choose **Add bot** or **Not now**. A captain can have two requests open at a time. The bots below it cannot add any, so there are never more than three levels.

## See who leads whom

**Org chart** in the bots' sidebar shows everyone, what they work on, and who needs you. Point at a card to see only its lines, and select it to open that chat.

To move a bot, drag its card onto another one. A label says what happens when you let go: the two trade places, or the bot joins the other one's team. Cards it cannot go to turn pale, and Esc lets go of it. A right click on a bot, here or in the sidebar, offers the same: **Make it the master**, **Make it the captain**, or **Move to another project**. **Undo** in the notice takes the move back.

A bot can leave its project once it has finished its work there. In the new one it works in that project's folder and starts a new conversation with its AI. Your earlier messages stay in its chat.

## Usage

Every bot is a conversation with its own AI, so each level uses quota. Give small work straight to one bot: that is faster and costs less. For a larger piece a captain can also lead a [live swarm](./live-swarms.md).
