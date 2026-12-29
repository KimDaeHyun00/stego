# Work rules and questions before work

Tell Stego once how you like to work, and choose how much an agent asks before it starts. Both apply inside Stego only. They change no settings of Claude, Codex, or any other provider.

## Work rules

When you tell an agent how to work from now on, for example "From now on, always write the tests first", a card above the message box asks **Do it this way from now on?** Your message goes out as usual, and no work waits for your answer.

- **Just this time** keeps nothing.
- **Remember** makes it a rule.
- **Don't ask again** keeps nothing either, and Stego stops asking about it.

Nothing becomes a rule without your answer. The card also stands in **Settings → Work rules** until you decide, for up to 30 days. Stego notices such sentences in Korean and English. In other languages, write the rule yourself with **New rule** in the settings.

The cards and the settings are on web and desktop. The mobile apps follow your rules too, except for the model: a new session there starts on the one the app shows.

### Where a rule holds, and what it may do

The card asks about each part on its own. You can also reword the rule first.

- **Where**: this project or all of them, and code sessions, bots, or both. It starts with the place where you said it.
- **Skill**: whether agents use the skill you named.
- **Model** and **Reasoning level**: what new sessions start on, and bots without a model of their own. A rule about design sets them for design requests only. When your words name other work, such as planning or reviews, the model stays off until you switch it on, because it would then start all new work.
- **Start helper agents without asking** and **Start a swarm without asking**: both use more of your plan, so they stay off until you switch them on, even when your words ask for them. Only a captain bot can start a [swarm](./live-swarms.md).

### How a rule is followed

Your messages carry the rules that hold where you write them, except for messages that start with a `/` command. **Work rules** in the **+** menu says how many there are. What you ask for in the message itself always comes first, and so does a model you pick yourself.

Stego never puts something else in the place of what a rule asks for:

- **The model is missing.** A new session asks what to use before your message goes out. A bot stops and links to your rules.
- **The skill is missing.** The agent says so and uses no other.

Scheduled tasks, and sessions that an agent starts or that you start from a pull request or an issue, keep the model chosen there.

### Change or remove a rule

**Settings → Work rules** lists every rule with the conversation it came from. Switch one off, or choose **Edit**, **Open conversation**, or **Delete** in its menu. **Not asked about again** holds what you turned down, and **Ask again** takes that back.

A rule has up to 400 characters, and the rules that hold in one place up to 3,000 together, because every message carries them. A rule with a password or key in it is refused. A rule stays when you delete the conversation it came from.

To stop the cards altogether, switch off **Offer to remember what you say**.

## Questions before work

When a request leaves something open, an agent has to guess or ask. **Questions before work** says which:

| Choice              | What happens                                                                                                   |
| ------------------- | -------------------------------------------------------------------------------------------------------------- |
| **Fast**            | The agent takes the likeliest reading, says which, and starts. It still asks for permission where it needs it. |
| **Smart** (default) | One question, and only when something important is open.                                                       |
| **Grill Me**        | The agent goes through every open decision with you, one at a time, and changes nothing before you say go.     |

Set the default in **Settings → Work rules**. For one conversation, choose it in the **+** menu beside the message box. While it differs from the default, a button in the message box shows it, and there you can change it back.

With **Smart**, Stego holds the first message of new work when a wrong guess would cost you: what to delete, where a release goes, which database to change, how much code to rewrite, or what "make it better" means. The question stands above the message box with three answers, the recommended one first. Press its number, write your own answer, or choose **Send it as I wrote it**. Your answer goes out as part of your message. The × takes you back to the message without sending it.

Follow-ups go out at once. If one of them leaves something important open, the agent asks instead.
