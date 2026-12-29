# Work record and work rules

The work record lists what the user asked for and which links they gave
([user guide](../user/work-record.md)). Work rules are what they want to hold from now on, and the intent
check is how much an agent asks first ([user guide](../user/work-rules.md)). Clients show any of it only
for a server with the `workRecord` capability. This page says what has to stay true.

## Only the user's own words count

[`ownMessage.ts`](../../apps/server/src/workRecord/ownMessage.ts) and
[`ownerTask.ts`](../../apps/server/src/bots/ownerTask.ts) say which messages, threads, and bot tasks are
the user's own. A new way to write into a conversation has to be told apart there. Otherwise a schedule
fills the checklist, or the words of an agent or a guest are offered as a rule.

## The checklist copies nothing but its notes

[`WorkLog`](../../apps/server/src/workRecord/WorkLog.ts) reads runs, bot tasks, and swarms each time, so
the state it shows cannot differ from the work. One entry is everything an instruction led to: its run or task,
the restarts and wakes after it, and short replies such as "go on" (`carriesOn`). The state of the entry
is that of the last one, and it is at work while any helper is. Commands such as `/compact`
(`isHousekeeping`) are passed over, because Stego sends them too and a failed one is not failed work.

## Notes are written for whoever looks

[`WorkNotes`](../../apps/server/src/workRecord/WorkNotes.ts) has the text generation model put an entry into
a title, an outcome, and steps, and a link into a name and a reason. Everything has to read well without
a note too: the model may be missing, slow, or down.

- `WorkLog.subscribe` and `WorkLinks.list` hand over what has no note yet, so nothing is written while
  nobody looks. The list asks again whenever some work moves on, so a failure pauses the writing for ten
  minutes.
- `work_notes.basis` is when the work had ended as the note was written. Work that ended anew gets a new
  note and keeps the old one until then.
- A note holds what a conversation said, so it goes with it. `work_notes` is one of
  `DELETED_THREAD_CONTENT_TABLES`, and `BotService` and `LiveSwarmStore` delete the notes of theirs.
- Only a note says that an entry was just a question. Clients do not guess it from the words.
- [`workNoteText.ts`](../../apps/server/src/workRecord/workNoteText.ts) is model-facing text. Run
  [`evals/work-notes`](../../evals/work-notes/) after a change.

## A link belongs to the conversations it was given in

- `work_link_sources` holds what one conversation said about a link: its words, the name, kind, and
  purpose read from them, and the note. `work_links` holds only what the user typed in the list. So deleting a
  conversation (`DELETED_THREAD_CONTENT_TABLES`), a bot, or a swarm takes everything said there along, and a
  trigger drops the link when no place is left. Do not move conversation text to `work_links`.
- Opening the list reads what was written since the last time. Nothing runs while nobody looks.
- No page is ever fetched. [`workLinks.ts`](../../packages/shared/src/workLinks.ts) cuts sign-in details
  and secrets from an address before it is stored, and leaves out addresses that are a secret themselves.

## A rule needs a yes from the user

- [`findStandingInstructions`](../../packages/shared/src/workPreferences.ts) only finds what to ask about.
  A rule comes from a decision in the UI. No MCP tool makes or changes one, so an agent cannot agree to
  something in the user's place.
- Every grant is agreed to on its own. Helpers and swarms spend more of the user's plan, so the card
  leaves both off even when the words ask for them, and the agent is told what was not agreed to.
- "Don't ask again" is a decision too. It outlives its conversation as a rule does, while a suggestion
  that still waits goes with it.

## Where rules take effect

[`AppliedWorkRules`](../../apps/server/src/workRules/AppliedWorkRules.ts) is the only place: `modelFor` for
new work, `noteFor` for each message.

- A model the user picked comes first, then a rule, then the project's default, then the last one used. A
  client that shows the model of a new thread sends it with the thread, so it has to resolve the rules
  itself with the shared `resolveWorkRuleModel`. The web composer does. The mobile ones do not yet.
- A model that is missing is an error with a way out, never a fallback. The composer asks before it sends,
  and a bot's task fails with `work_rule_model_missing`.
- Every message carries the note, because rules change and a context gets compacted. A command goes
  without it, since it would take the note for its arguments. So does a helper: the agent that delegates
  passes on what matters.
- [`workRuleNotes.ts`](../../apps/server/src/workRules/workRuleNotes.ts) is model-facing text.

## One question, asked once

In Smart the web composer holds the first message of new work and asks by itself, which is instant and
costs nothing ([`findIntentGap`](../../packages/shared/src/intentCheck.ts)). `settled` in the message's
context then keeps the server from having the agent ask again. Everything that does not pass that composer,
such as follow-ups and mobile, gets the same question through the server's note.

The answers are translated although an agent reads them. They go out inside the user's own message, which
the user has to be able to read.

## The detectors lean towards silence

A card or a question about an ordinary request does more harm than a missed one, which the user can still
write down and the agent can still ask. After a change to their patterns, try them on real-looking messages
of both kinds, in Korean and in English.
