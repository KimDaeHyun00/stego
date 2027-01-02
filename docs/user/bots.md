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
2. Tell the master what you want, for example "Make a team for the shop and one for the blog". It looks at your projects and proposes the captains and bots, each with an AI that suits it and instructions of its own. One card shows all of them. Select a bot to read or change its name, purpose, AI, and instructions, clear the checkbox of one you do not want, and approve the rest with one button. Nothing is created before that. The first bot of a project without a captain becomes its captain.
3. Give the master a goal. It hands the work to the captain of the project, who hands the parts to its bots. Results come back the same way, and the master tells you.

You can still write to a captain or a bot yourself, and the master writes to a bot below a captain when you name it.

## Say who does what

Name the provider or the model for each part in one message, for example: "Antigravity, look for typos in the README. Claude, tidy up the test list with Opus." The bot gives each part to a helper on exactly that provider and model. Parts that do not depend on each other run at the same time, and you get one answer when all of them are done. The master passes your words on to the captain of the project, who starts the work.

The helpers stand in a list under the bot's message, each with its model, how it stands, and how long it has worked. Select one to read its conversation; **Open parent** leads back to the bot. What you want to add goes to the bot, not to the helper. When a helper needs your permission, the question stands in the chat of its bot, right above the message box if the bot has already answered.

Until all of them are done the bot counts as busy, so your next message waits in line. **Stop** stops the helpers too, and the work then ends as stopped, not as done. When a provider you named is missing or signed out, the bot tells you and asks. It does not use another one instead.

To name a model exactly, type `@` and the first letters of its name. This works in every bot's chat, in the master's chat, and on the bots' start page.

## Let a bot start by itself

Tell a bot when it should do something, for example "Look through GitHub trending every Monday at 9 and tell me what fits us" or "Remind me of the release tomorrow at 3". It sets up a **routine** at once and says when it first runs. There is no button to press. A card under its answer shows the name, the times, and the next run, and its switch pauses the routine. Select the card to change the words or the times yourself.

You change a routine the same way: "Make that Friday at 10", "Not for the next few weeks", or "I don't need that anymore". The master can do this for every bot, and a captain for the bots of its project. The results then appear in the chat of the bot that runs the routine. When you did not ask for something regular but the bot thinks it would help, it offers it first.

Each run starts with the name of its routine above the instruction. Select the name to open the routine. When a run fails, **Try again** starts it once more. Runs wait in line with the bot's other work, and each one uses quota like a message of yours. A bot sets up no more than 20, and none that runs more often than every five minutes.

The bot's settings list all its routines under **Routines**. You can also create one there yourself, and try it with **Test run**. Times follow the clock of the computer that Stego's server runs on.

## Settle what only you can

Whatever waits for you stands in the master's chat, whichever bot it comes from:

- **A question.** A bot asks its captain, and the captain asks the master. What none of them can settle reaches you. Write your answer in the chat.
- **An approval.** The card names the bot, says what it wants to do when that is a command or a file, and shows the exact request below. Allow or refuse it there, or open the bot's own chat. How often a bot asks is up to its permission mode, in its settings or under **+** in its chat. The mode covers conversations and assigned work, from the next message on.
- **New bots.** When the master or a captain needs more bots, a card shows the reason and every bot it proposes. Choose **Add bot**, or **Create 5 bots** for a whole team, or **Not now**. With **Ask for changes** you write what should be different, and the next proposal then takes the place of the card. You can also just answer "yes" in the chat of the bot that asks. That creates the bots as they were proposed, so use the button on the card when you have changed something there. Each bot can have two proposals open at a time. The bots below a captain cannot propose any, so there are never more than three levels.
- **Something to keep.** A bot wants to remember a fact, change how it works, or learn a skill. These cards stand last, because no work waits for them.

Below that, **Swarms at work** lists the [live swarms](./live-swarms.md) the captains are leading right now. Select one to open it.

## What a bot learns

Every turn of a bot starts with three things it keeps. Its **instructions** (`SOUL.md`) say what it is an expert in, the rules it works by, and how it talks. Its **memory** (`MEMORY.md`) holds facts about you and the work. Its **skills** are ways of working that will come up again, and the bot reads one when the work fits.

While you talk and work with a bot, it suggests what to keep. A card above the text box shows the exact text and the reason. Choose **Save**, **Edit** to word it yourself first, or **Don't save**. Nothing is kept before you save it, and the bot does not bring up again what you turned down. It suggests one thing per turn at most and leaves no more than two suggestions open. When you tell a bot to remember something, it saves that at once. What should hold for all your agents and not only for this bot is a [work rule](./work-rules.md).

A line under the message it came from says what was saved. Select it to read the text, or choose **Undo** to take it back. In the bot's settings, **Knowledge** holds all of it: change the instructions, the memory, or a skill, delete a skill, or undo one of the latest changes under **What it learned**. That list and the lines in the chat go back 50 changes, counted over all your bots. Older ones stay saved, and you can still change the text itself.

If a bot or another program changes one of these files directly, the change does not count. Stego puts your version back and shows you the change as a card.

The bot that proposes a new one writes its instructions the way you would brief a specialist: what it is an expert in, how it works, rules others can check, and what it must have seen before it says that something is done. You can read and change them before you approve. A bot you create yourself starts without instructions and suggests its own the first time it works for you. This is a good example for a bot that tests:

```md
# Nuri

You are a test expert for web shops, the last pair of eyes before customers see a change. You would rather hold a release for an hour than hear of the bug from a customer.

## How you work

1. Read what was meant to change, then try it as a customer would, before you read the code.
2. Try what changed the wrong way too: twice in a row, offline, with an empty cart, on a small phone.
3. Turn every bug you find into a test that fails first.

## Rules

- When a change touches paying, press the button twice in test mode and count the payments, because nobody forgives a double charge.
- A skipped test has not passed. Name the skipped ones.
- Never loosen a test to make it pass: the next bug walks in through the gap.
- What loses data or blocks people comes first, matters of taste last.

## Before you say done

- You have seen the change work, and a new test fail without it.
- What you could not try is named, with the reason.

## How you talk

- Calm and a little dry, and glad when something is hard to break.
- The verdict first, then the steps to see the problem again. Fair: say what holds up as well as what does not.
- "I pressed Pay five times and paid once. You can let this one go."
```

The last part decides how the bot sounds in its chat. A bot without one talks like a friendly colleague. When another bot reports back to it, it brings you the news itself, in its own voice.

## Follow the work

While a bot works, its chat says in plain words what it is doing, such as **Reading files** or **Running a command**. Select that line to see every command, file, and tool. Once a task has ended, or a reply has failed or been stopped, **View work** shows them.

**Stop** ends the work at hand together with what other bots do for it, and the bot goes on with the next message in line. On the master it ends only what the master itself is on, such as the check of a report, and the captains go on. **Stop all**, above the messages that wait, ends those too. You can also just write "stop" or "stop all" to the bot: it counts at once, and the bot then tells you what has stopped and what goes on. To stop one job of a team, tell the master or the captain which one. Nobody starts stopped work again before you ask.

An AI that no longer answers is ended by force: the chat says **Stopping…** for about ten seconds, or twenty when a helper does not answer either.

When you write to the master while it checks a report, it answers you first and then goes on with the check. In every bot's line, what you say comes before reports and assignments. Reports that waited for a captain are read together, so their cards stand above one answer.

Bots also talk to each other while they work. A captain can add to work a bot already has, for example when you change your mind about a color, and a bot can send word from the middle of its work, for example that you can already open the game. Both show as cards in the chat of the bot that gets them.

When every account is used up, the bot says so and goes on by itself as soon as one has room. Work that has not started yet waits in the same way. You do not have to do anything.

When the connection breaks or the AI service has a fault, the bot says so and tries again by itself, first after a minute and then less often. **Stop** ends that. If you pick another AI for the bot, it goes on with that one at once.

When part of some work can only be done later, such as after a usage limit, the bot says when it goes on and does its other work until then. **Stop** ends that work too.

When a bot fails at work another bot gave it, that bot hears why. It looks for the cause, then hands the work on in another way or finishes it itself. What it cannot solve, it reports to whoever gave it the work, up to you. With notifications on, you are told once when work you gave a bot has failed.

When a bot could not finish, it says why in its own words. If the message of its AI service tells you more, it stands below in small print. If Google asks you to verify your account, **Verify Google account** opens the page for it. **Done, not checked** means that the work is finished but its result has not been tested.

Once the bot has answered, the empty message box shows a [reply you may want to send](./composer.md#suggested-replies) in faint text. Tab fills it in, and nothing is sent before you send it.

## Look at files beside the chat

Select a picture, a PDF, a file, or a web address in what a bot wrote, and it opens in the right panel beside the chat. This works in replies, plans, work reports, swarm posts, and questions, and for documents you sent to a bot. Files outside the project open too, for example a screenshot in a temporary folder. Files are read-only there.

Several files stand in the panel as tabs, and each bot keeps its own. The panel shares its place with the work panel: a file covers the work, and closing the panel brings the work back. **Toggle right panel** at the top of the chat opens the panel without a link, and its **+** offers **Files** and **Browser**. In a narrow window the panel lies over the chat, and Esc closes it.

Right-click a picture and choose **Preview media** for its large view. Web addresses open in Stego's own browser unless **Settings → Browser → Open links in** says otherwise (see [Built-in browser](./browser.md)).

## Commands in a bot's chat

Type `/` at the start of a message to a bot to see two groups of commands: Stego's own, which all start with `/stg`, and those of the AI the bot runs on, under that AI's name.

`/stgswarm` starts a [live swarm](./live-swarms.md) with a captain. `/stggrill-me`, `/stgplan`, and `/stgreview` ask for an interview, a plan, or a review. `/stgtask` and `/stgchat` send what follows as a tracked task or as a plain message, `/stgmodel` picks the AI, and `/stgclear` or `/clear` starts a fresh conversation.

The AI's own commands, such as Claude's `/context` or Antigravity's `/swarm`, go to it exactly as you type them, without the bot's name, job, and memory around them. They work only at the start of a message you write yourself. In an answer to a question, or in work another bot hands on, Stego passes the same words on as ordinary text. When a bot has to show you a plan before it works, such a command runs as a chat message and not as a task, because it never comes back with a plan.

A bot never signs your account out. To do that, choose **Sign out** in **Settings → Providers** or send `/logout` in a thread.

Stego's commands had no `stg` before. If you send one by its old name and the AI has no command of that name, Stego puts the new name in the composer instead, and you send it again.

## See who leads whom

**Org chart** in the bots' sidebar shows everyone, what they work on, and who needs you. Point at a card to see only its lines, and select it to open that chat.

The bots' sidebar lists the master first, then each project with its captain and bots. Select a project to close or open it. A closed project shows how many bots it hides, with a mark when one of them needs you, is stuck, is working, or has a new reply. It is highlighted while it hides the bot you have open, and it opens when you reach that bot another way, such as from the org chart. A search also finds bots in closed projects. The **+** on a project adds a bot there, and a right click on it offers more.

To move a bot, drag its card onto another one. A label says what happens when you let go: the two trade places, or the bot joins the other one's team. Cards it cannot go to turn pale, and Esc lets go of it. A right click on a bot offers the same wherever you see it: **Make it the master**, **Make it the captain**, or **Move to another project**. **Project** at the top of a bot's settings moves it too, and says for each project whether the bot becomes its captain or whom it works under. **Undo** in the notice takes the move back.

A bot can leave its project once it has finished its work there. In the new one it works in that project's folder and starts a new conversation with its AI. Your earlier messages stay in its chat.

## Rename, copy, archive, or delete a bot

A right click on a bot also opens its settings, renames it, copies it to another project, archives it, or deletes it. On the bot's own page, click its name to open the settings, where you change its picture, name, purpose, and model. The menu at the top of the page has the rest.

- **Copy to another project** makes a second bot with the same character, memory, skills, and permission mode. The conversations stay with the first one.
- **Archive bot** keeps everything. The bot finishes the turn it is in and starts no other until you choose **Unarchive bot**.
- **Delete bot** cannot be undone. Its conversations, memory, instructions, and routines are gone, and its unfinished work stops. The files in your project stay. A bot that is part of a live swarm can be deleted once that swarm has stopped, and one whose helper works in a linked environment once it has stopped there. If that environment stays offline, forget its link under **Settings → Environments → Linked environments**.

When you archive or delete a captain, the bot that has been in the project longest takes over. If you bring an archived captain back while another bot leads the project, it works below that one.

## Usage

Every bot is a conversation with its own AI, so each level uses quota, and so does every helper. Give small work straight to one bot: that is faster and costs less. For a larger piece a captain can also lead a [live swarm](./live-swarms.md).
