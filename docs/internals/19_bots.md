# Bots that lead bots

Bots stand in three levels: the master over every project, a captain for each project, and the bots below
it. The [user guide](../user/bots.md) says what that does. This page says what has to stay true.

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

- Work that a bot assigned is a queued task with `delegatedByTaskId`. A later turn that carries it on has
  `continuesTaskId`, always the original assignment and never the turn before.
- The assigner hears the result once: from the last turn of the assignment, when nothing it handed on is
  outstanding. A turn that ends with `needs_input` is reported at once, so a question climbs level by
  level until somebody can answer it.
- A failed result brings its reason, what the turn was about and what the bot had said so far
  (`renderReportPrompt`). `failedWorkInstructions` in `botPreamble` asks the assigner to find the cause, to
  hand the work on in a way that avoids it, and to report up only when it cannot. The master does not dig
  into a project for that, because its owner has to be able to reach it.
- A proposal for new bots does not climb. Its owner already sees it as a card, and the assignment counts
  as outstanding until the card is answered. Making that one bot by hand answers it too. A "yes" in words
  answers it through `approve`, and then no turn is queued if the owner said it in the conversation that
  asked, because that turn goes on by itself.
- An archived bot finishes the turn it is in and starts no other. What waits in its queue is not
  outstanding, so archiving a bot can be what lets a result climb.
- A result without a receipt still brings the bot's last words (`reply_excerpt`). Captains often leave
  the receipt out, and then those words are all there is.
- Bots pass work on as often as it takes, because nobody is there to let them go on past a limit.
  `bot_send` refuses only what leads nowhere: work handed back up its own chain past the bot that gave
  it, and a request whose last 20 hand-offs in a row failed, were stopped or were only words (`didWork`
  in `BotService`).

## One job, one turn

A captain with a dozen bots gets reports faster than it can read them one by one, and each of them has
gone stale by the time its turn comes, while new work stands behind all of them.

- `joinNews` in `BotDispatcher` lets the first waiting message about a job take the others about the same
  job along (`jobOf` in [`botWork.ts`](../../packages/shared/src/botWork.ts)): reports, word from the
  middle, and additions. They end as `done` with `joined_task_id`, have no turn of their own, and count
  nowhere as one. Every query for the last turn of a job has to leave them out.
- The master also takes along every report on work that was stopped, whichever request it was for. Its
  owner often stops many jobs at once and would hear of each in a turn of its own. A captain does not,
  because each of its assignments owes the bot above a report.
- Only the first start of a turn takes others along. What a turn was told is stored by its message id
  and the first write wins, so nothing that joins a later try would be read.
- Clients get them apart from the tasks (`setJoinedApart` in the client runtime), because every list of
  turns would be wrong with them. The chat shows them above the one answer.
- What the owner says in chat starts ahead of everything else in the line of its bot. So turns run out of
  the order of their `ordinal`, and screens sort by `turnAt`.

## Words for work at hand

Bots that could only assign work tried other tools on each other's threads, and were refused.

- `bot_send` with a `taskId` adds to a job that is not over (`addToTask`). An assignment nobody has read
  takes the words in. A turn that runs gets them as a steer (`joinRunning`), and a provider that cannot
  take one starts over with them inside the same run. Anything else is a later turn of that job, with both
  `delegatedByTaskId` and `continuesTaskId` set. It is no part of its own, so nobody waits for it.
- A steer can come as the turn ends. The orchestrator then gives it a run of its own, and `followLate`
  makes that run the turn of the addition. Without this, nobody would see what came of it.
- `bot_send` to the bot that gave the work is word from the middle of it (`tellGiver`): a report with
  `interim`, which is left out wherever a query asks whether the work has been reported. The result still
  climbs at the end.

## Stopping work

- `bots.stop` and the tool `bot_stop` both go through `stopWork`. It writes `stop_json` on all that is left
  of the named work, also at other bots, in one transaction, so that nothing starts because something else
  left the line. `endStopped` ends what carries it at every wake and at every slice of a wait, so a stop
  outlives a restart. What stopped work still hands on is stopped from its first moment.
- Stop on a turn names the whole job at that bot (`stopsFrom`), or the work would go on with the next
  report. On the master the button names only the turn, so that its owner can end a check of a report
  without the captains. It says how many other bots it reaches, by the same code.
- Nobody reports on work that was stopped together with the work it was part of. Whoever waits for a part
  that was stopped alone hears who did it and why, and not to hand it out again.
- A message that says only "stop" (`stopWord`, in the languages of the app) counts before the bot reads it.
  The job at hand ends with its parts, at the master too, and with "all" in it every job the bot has. The
  bot reads the word next, with what has stopped and what bots below it still do for others (`haltedBy`),
  and only says so. Asked to work that out by itself, a small model stopped other jobs as well.

## A task lasts as long as its helpers

A bot's task ends when its turn and everything that turn delegated have settled, because the turn that
starts helpers only announces them. `waitForTerminalRun` in
[`BotDispatcher`](../../apps/server/src/bots/BotDispatcher.ts) waits with `untilDelegatedWorkSettled` and
takes the answer from `resultRun`, the turn that the results woke. It ignores a `resultRun` older than
the task's own turn, which it gets when that turn never began or was rolled back.

- Stop can come when that turn has ended and only its helpers still work. The turn stays completed then,
  so `terminalArtifactForRun` ends the task as cancelled when the thread has a `run_interrupt_request`
  from after the turn began. It looks at the whole thread because Stop marks the newest turn, which can
  be a wake that never began.
- No other work of a bot starts before its turn has ended, so an AI that ignores Stop would hold the bot up
  for good. A code chat leaves **Force stop** to its reader. For a bot,
  [`watchBotStops`](../../apps/server/src/bots/botStops.ts) calls `forceStopThread` once ten seconds have
  passed without an answer, on every stopped thread by itself: helpers get a Stop of their own after their
  parent's. The chat says "Stopping…" by the same record (`stoppedAtMs`), for `STOPPING_MAX_MS` at most.
- At a usage limit the bot's own thread moves within its task. The sweep of `UsageLimitRecoveryWorker`
  leaves it alone, so `waitForTerminalRun` calls `UsageLimitRecovery.continuation`. With every account
  full that waits: for room on another one, for the reset, or for an hour where none was named. It gives
  up only when the thread cannot go on by itself, such as with the fallback switched off, and then the
  task ends as failed once no helper is at work.
- Nobody watches a bot's queue. Its message can be held there by a restart or a turn that failed, so each
  slice of `waitForTerminalRun` starts it once the thread is idle. Stop cancels it instead of holding it
  (`holdStoppedThread`), because its task is over by then. Servers before v0.20.0 held it, so the slice
  cancels what somebody had stopped since it was asked for.
- A helper's thread carries the `botId` of the bot that started it, but moves in the sweep like any other
  delegate. A helper that goes on hours later wakes the bot outside any task, and what the bot answers
  then does not show in its chat.
- A run that a finished helper wakes belongs to the task of the run that asked for the help: `taskRuns`
  follows `delegatedCompletion.parentRunId` of the message that started it, so pass it the messages of
  the same projection.

## Work that cannot start or breaks off

A live task with a `failureDetail` waits and goes on by itself. Every screen and `bot_tasks` read it that
way, so write one to a live task only for that.

- `whyNotStarted` in `BotDispatcher` tells refused starts apart. One that can pass puts the task back in
  line: for as long as it takes when every account of its pool is used up, otherwise for three minutes. A
  standing refusal fails the task at once. `started_at` is null on a failed task that never began.
- The task sends the same command again, so `Orchestrator` records no rejected receipt when the pool
  refuses. With one, that message could never be sent.
- `tryAgain` repeats a turn cut off from outside (`isPassingFailure`, such as a lost connection) with the
  same rules and `CONTINUE_PROMPT`: after one minute, then after as long as the trouble has lasted, at most
  an hour. A bot that waits for the work hears of it after an hour, because it may know another way. Where
  only the owner waits, it goes on for a day. A turn that got something done after a quarter of an hour
  starts that count anew. One that only hung for so long does not.
- A review follows the same rules, with the model of its own setting. `settleOwed` runs after every start
  that failed and every turn that ended, verdicts before reports. Work left in `reviewing`, or closed there
  without a report, stands until some other bot happens to wake. A review that somebody stopped closes its
  work unverified. Sent back, the work would start again right after the Stop.
- Stop ends the wait. A new message, or another model picked for the bot, ends the pause. A provider's own
  command is not sent twice.
- A broken try is no ending, so `ThreadNotificationCoordinator` is quiet about failed and limited turns of
  a bot's thread. `botNotifications` tells the owner once per account without room, and once about failed
  work that no bot above hears of.

## Work a bot sets aside

A bot does one task at a time, so a turn that sleeps until a usage limit resets holds up everything behind
it. Its receipt can name a time instead (`continueAt`): at least five minutes after the turn's end, at most
a day, and never beside a question. With a later time the work ends as `failed`, so whoever waits for it
hears that it is not done. `stego_background_wait` answers a bot with the same rule, which also reaches
conversations that began without it.

- `setTaskAside` puts the task back in line with that receipt in `outcome_detail_json` and the code
  `waits_until` in its `failureDetail`. A queued task with a receipt is therefore one that has begun
  (`isSetAside` in the web app). It keeps its thread and its `started_at`.
- `claimNextQueuedTask` passes over it until its time, so later work goes first. `waitForDue` sets the wake
  whenever the bot has nothing else to start, also after a restart.
- It goes on with a message id of its own (`:at:<time>`), the words `GO_ON`, and what it wrote when it
  stopped. A plan gate does not ask again.
- Nobody gets a report before the work is whole. Later turns of the same assignment can run meanwhile, so
  `reconcileReports` goes by when turns ran and not by `ordinal`, and waits for every open one.
  `turnOrder` is that rule for the bots' own task list and for the work record.
- An archived bot goes on with nothing. What it had set aside ends as `failed` with what it has, and is
  reported.

## The master has one thread

Every other bot has a thread for chat and one for its tasks. The master has one for both: its owner
answers by just typing, and an agent only understands "yes" in the thread where it asked. Both run in the
bot's own permission mode. What keeps a conversation from changing files is its instructions, not the
mode.

Besides its working folder, a bot may read its own home without asking. The master may also read every
live project, and a captain the folder its project's worktrees live in. They travel as `readRoots` of the
runtime workspace, never as `extraRoots`, so a sandboxed Codex cannot write to them. Claude, OpenCode and
the ACP providers that read files through Stego honour them; Codex, Cursor and Muse do not get them.
Claude has one list for reading and editing, so in a mode that accepts edits it may edit there too.
OpenCode would have the same gap in Auto-accept edits, so in that mode it does not get them and asks
before it reads there.

What the owner allows for the session outlives an idle provider process. It ends with a change of the
permission mode or a server restart.

With one thread, a check of a report would keep the owner waiting. `answerOwnerFirst` breaks off whatever
the master is on that its owner did not ask for themselves, as soon as they write. The turn goes back in
line like work set aside, with `OWNER_FIRST` for a receipt, and goes on right after the answer. It is no
steer, because what a turn hands on belongs to what that turn is about, and a new request would end up
under an old one.

## A provider's own command

A bot turn normally gets the operating input that
[`BotDispatcher`](../../apps/server/src/bots/BotDispatcher.ts) renders and stores under the message id,
and `ProviderTurnStartService` sends that in place of the message. When the message opens with a command
that the bot's provider runs, `BotDispatcher` stores nothing, so the bare text goes out.

- `isNativeBotCommand` in [`stegoCommands.ts`](../../packages/shared/src/stegoCommands.ts) decides this
  for the dispatcher and for the composer. A command the account advertises counts, with or without
  files. Codex reads no commands itself: Stego carries out `/goal` and `/compact` for it, and only
  without files, so nothing else counts there. `/logout` never counts, because in a thread it takes the
  right to manage providers, which the bot methods do not ask for.
- Only the owner's own words qualify, and so does the instruction of a [routine](#routines) the owner
  wrote. A planning turn, a review or its revision, an answer to a question, a routine a bot wrote, work
  another bot assigned, and a result that climbs back are always wrapped, so a provider that reads
  commands only at the start of a prompt runs none of them. Antigravity looks for commands in the whole
  prompt, so the dispatcher also breaks up a `/logout` that opens a wrapped message; any other command in
  wrapped text can still start there.
- A turn under the plan gate has to return a plan, which a native command never does, so the composer
  sends such a command as chat.
- The same module decides whose a name is. Everything Stego adds starts with `/stg` and any other name is
  the provider's, so never add a Stego command without the prefix. An empty command list means that the
  provider has none, except for Antigravity and the registry agents, which report theirs only in a
  session: until then an old name goes out as typed.
- `inheritedModelSelection` in [`projectSettings.ts`](../../packages/shared/src/projectSettings.ts) picks
  the account of a bot without a model of its own, for the dispatcher and for the composer, so the menu
  lists the commands of the account that will run the turn.

## Adding bots

`bot_create` never makes a bot by itself. It puts one `BotSuggestion` with `hire.members` in front of the
owner, for one bot as for whole teams in several projects, whoever asked for them. Project, name, AI and
permission mode are checked before that, so a plan that cannot work goes back to the bot and the owner
never sees it. Teammates cannot call it, which is what keeps the depth at three.

- The order of `members` decides who leads. `addBot` seats the first bot of a project without a captain,
  because the master reaches a project only through its captain. Nothing else names the captain, so the
  tag on the card moves when the owner leaves one out.
- `decideSuggestion` makes all of the bots in one transaction or none, and then the card stays. The
  SOUL.md of a new bot is a row of `bot_files` from the same transaction. A bot whose name is already in
  the project is skipped, because the owner may have made it by hand while the card was waiting.
- A proposal belongs to the conversation it came from: the thread and the assignment its turn works on
  (`sameConversation`). A changed proposal from there takes the place of the open one without a turn, and
  an equal one, such as a retried call, finds the card that is there. A bot has at most `MAX_OPEN_HIRES`
  proposals open.
- A typed "yes" applies the stored proposal by its id (`approve`), never a text the agent writes again.
  The server accepts it only for the bot's own proposal and in a turn that was queued after the card, and
  refuses it in a report, a review, the run of a routine and a turn that another bot assigned. It cannot
  check that the owner's words were a yes. What the owner changed on the card exists only there until they
  approve there, so the card says so as soon as something is changed.
- How to choose an AI and how to write a SOUL.md stands in the descriptions of the fields `target` and
  `soul`, where the agent reads it while it fills them in. A description on a schema that trims its text
  never reaches an agent, so these fields put it on the text before the trimming (`describedText`), and
  `advertisedJsonSchema.test.ts` checks that every field is described.
- `BOT_SOUL_GUIDE` asks for an expert with rules that can be checked and proof before "done". The word
  "expert" alone does not make a model better, so the rules are the part to keep when the guide changes.
  A bot reads its SOUL.md in every turn. Without a condition on each costly step ("when a query changed,
  ..."), a wording fix runs the whole programme. The sample sentence in its last section carries the voice:
  adjectives alone leave every bot sounding alike.
- The answer a task keeps (`reply_excerpt`) is every text the bot sent with `send_to_user` in the task's
  runs, then its last words (`wholeReply`). The bot is told not to repeat what it sent, so without those
  texts its owner reads "I summed it up above" with nothing above.

## What a bot keeps

The table `bot_files` holds SOUL.md, MEMORY.md and every `skills/<name>/SKILL.md` of a bot as its owner
approved them. The files in the bot's home are copies for the bot to read.
[`BotKnowledge`](../../apps/server/src/bots/BotKnowledge.ts) keeps the two in line, and a bot changes
them only through `bot_learn`.

- `reconcile` compares rows and files before a turn, when a turn ends, and before every read, save and
  decision. It writes a missing file from its row. A file that differs becomes one `BotSuggestion` with
  `learn.outside`, and the approved text goes back to the disk. The suggestion is committed before the
  file changes, so a crash in between loses no text.
- A later change from outside joins the suggestion that waits for the same file and gives it a new id, so
  a yes to what a screen still shows is refused instead of saving lines nobody has read. A file that
  already holds everything the suggestion adds is taken as it stands, because two runs of `reconcile` can
  find the same file before it is put back. Where the place of such a change is gone, only its new lines
  go to the end of the file.
- When a home has no rows yet, the MEMORY.md on disk counts as approved, because bots have always worked
  with it. A SOUL.md that says more than the bot's name and purpose becomes a question, because no model
  had read it before. It is marked `learn.earlier`: its owner may have typed it in an earlier version, so
  the card does not call it a change from outside.
- A bot its owner made by hand has no SOUL.md beyond the starter with its name and purpose. Its preamble
  tells it to propose a whole one by the same `BOT_SOUL_GUIDE` (`needsSoul`), until its owner has one in
  front of them or has refused one. A text that starts with a heading of its own takes the place of the
  starter; anything shorter is added below it.
- A copy of a bot (`copyOf`) starts with the approved files of the original, its permission mode and its
  gates. Memory comes too, as in Hermes' `profile create --clone`: it is part of who the bot is. The
  original is reconciled before the transaction that copies it, because a rollback would take back the
  question about a text from outside, but not what became of the file.
- `bot_learn` makes a card, whatever the agent says. The one exception is a memory note with `ownerAsked`
  whose every line stands in the message its owner wrote for this turn: it is saved at once and goes by
  its own words. A quote beside the note would prove nothing, because a page can fool a bot into giving
  one. Assignments, reports, the runs of routines and work started from a suggestion are not the owner's
  words.
- Neither saving a change nor taking it back queues a turn: the next preamble carries the new text. The
  row keeps the text that went and the text that came, so undo makes the same change backwards and
  refuses when the file has moved on.
- Every tenth turn since a bot last kept something or asked to, its preamble asks it to look back. That
  is part of a turn that runs anyway, never a turn of its own.

[`BotLearnCard`](../../apps/web/src/components/bots/BotLearnCard.tsx) is where the owner decides, so it
shows the whole text, as plain text and not as Markdown, and names every character that cannot be seen.
No work waits for such a card. It stands after everything that does, on the home, in the inbox and in the
master's chat. It sends no notification, does not change the bot's face and does not mark the bot's row
in the sidebar. The number on the inbox does count it.

- The owner edits a new skill without its header, and the server puts the header back. `SKILL_HEADER` in
  [`botKnowledge.logic.ts`](../../apps/web/src/components/bots/botKnowledge.logic.ts) and in
  [`botLearning.ts`](../../apps/server/src/bots/botLearning.ts) therefore has to stay the same. An answer
  carries at most `BOT_SKILL_LIMIT` characters, so the card offers no Edit for a longer text. The owner
  saves it as it is and changes it in the settings.
- The snapshot carries the 50 newest saved changes of all bots together, so What it learned speaks of the
  latest changes only.
- Writing an empty skill deletes it, so the editor never saves an emptied one. Only the delete button,
  which asks first, does.
- Clients show Skills and What it learned only with the `botLearning` capability. Without it, the pages
  for `SOUL.md` and `MEMORY.md` say that the bot can edit them itself, because on such a server it does.

## Routines

A routine is an instruction to one bot and the times it comes back, a row of `bot_routines`. The owner
sets one up in the bot's settings, and a bot with `bot_schedule`. When its time comes,
[`BotRoutineService`](../../apps/server/src/bots/BotRoutineService.ts) queues the instruction as a task of
that bot.

- `bot_schedule` counts at once. There is no card to approve, because the owner has just asked for it in
  words, and a card would send them to a button for what the bot can do. The way back is the switch in
  the chat, or a word to the bot.
- A bot sets up routines for itself and for the bots it leads (`botLeads`), which is narrower than whom it
  reaches. A run answers the owner in the chat of the bot that runs it. Before the words of one bot become
  the work of another, `requireNoWiderAccess` compares their MCP servers, as for `bot_send`.
- Every run is a whole turn on the owner's account. So `bot_schedule` stops at `MAX_BOT_ROUTINES` for one
  bot and at five minutes between two runs. The run of a routine can change or remove routines but never
  adds one, or one request could multiply by itself. None of this limits what the owner sets up by hand.
- `written_by_bot` says whose words the instruction is, and changes only together with the text: an owner
  who moves the time of a routine has not written it. What a bot wrote must never come back as the word of
  the owner. So "Try again" under a failed run starts the routine again instead of sending its text, and
  is gone once the routine is. A run whose text is no longer that of its routine, because it was rewritten
  or removed while the run waited, counts as nobody's words.
- `changed_in_task_id` is the turn in which a bot last set a routine up or changed it. The chat shows the
  routine under that turn and nowhere else
  ([`BotChatRoutines`](../../apps/web/src/components/bots/BotChatRoutines.tsx)), so it has one card, and
  the card always says how things stand now.
- A run carries the id of its routine in its own task id, and `routineOfTask` reads it from there.
- `schedule_task` does not bind to a bot's own chat. A scheduled run has no task there, so the chat would
  not show what came of it.
- Both tools say times in words, with the weekday and the time zone, and `bot_routines` says what time it
  is. A model that works out a weekday by itself often gets it wrong.

## Moving bots

A bot's place is its role and its project, nothing else. `update` in `BotService` keeps every team led
when one of them changes:

- Whoever sits in the seat a bot takes gets the place that bot leaves.
- A captain that leaves its team hands it to the bot that has been there longest, also when it leaves
  because it is archived or deleted. An archived captain that returns to a taken seat becomes a teammate.
- A bot changes its project only once nothing is left to finish there. Its turns, the work it handed on,
  the bots it asked for and a swarm it is part of belong to that project. A role within the project can
  change at any time.
- In its new project a bot starts a new thread, because a thread belongs to one folder. Its chat still
  shows the old messages.

`alsoMoved` names the other bot of such a trade, which is what lets a client take the move back. Older
servers do none of this, so clients offer moves only with the `botPlaces` capability.

## Deleting bots

`delete` in `BotService` keeps the row and sets `deleted_at` as well as `archived_at`. Work that another
bot waits for can still report back through it, and every rule for archived bots applies without another
condition. For everything that loads a bot through `BotService` it no longer exists, so no file call can
create its home again.

- What is only its own goes: its threads, its home, its rows in `bot_files`, its routines and
  suggestions, the finished swarms it led, and the work only its owner gave it.
- What other bots refer to stays: assignments it was given, reports it received, and tasks it handed work
  on from. `bots.tasks.list` still returns those rows, so a client lists work by the bots in the roster.
- Unfinished work is cancelled, and whoever assigned it hears so once. Work it handed on goes on, but its
  result reaches nobody, as after archiving.
- A live swarm refuses the deletion, whether the bot leads it or works in it. The check and the change
  share one transaction, so a refusal changes nothing. A helper in a linked environment refuses it too
  until that environment has carried out the Stop, because only the thread that sent the helper there
  can deliver it. A link that is forgotten or has expired leaves nothing to stop.
- The handler in `ws.ts` removes the finished swarms only after the bot is gone, because
  `LiveSwarmService` stands above `BotService`.
- What cannot be cleared away after that is only logged, because the bot is already gone for its owner.

Clients offer deletion only with the `botDelete` capability. No MCP tool deletes a bot, so an agent
cannot do it.

## What the chat says

The chat says what a person would say, and the work itself keeps every detail.

- The live line takes its words from `botDoingLabel` in
  [`BotWorkSteps.logic.ts`](../../apps/web/src/components/bots/BotWorkSteps.logic.ts), which never
  returns a path, a program, a tool name, or text of the model. The steps in **View work** and in the
  swarm panel take theirs from `botStepLabel`, which does. The live line of a chat turn opens the same
  panel, although the button in the header only appears once a bot has work.
- A permission card is the exception: it always shows the exact command or file, because that is what its
  owner allows. Engines file web and app tools under the request kind `command` as well, so the title of
  the card names the act only where the step of the tool, which shares the request's native id, bears it
  out.
- `useBotFailureText` returns our sentence and the engine's message apart, so that the message can stand
  below in small print. It leaves the message out only where the sentence already says all of it.

## Helpers in the chat

- `taskHelpers` lists whom a task's runs handed work to: the app-owned subagent records of those runs,
  each helper once with its newest record. `BotHelpers` shows them under the turn, while it runs and
  afterwards.
- What a helper needs from the owner shows on its bot, never on the helper's own thread:
  `botRuntimeWaits` reads `pendingSubagentRequest` of the bot's thread, which already includes the
  helpers of helpers. Any other question of a helper goes to the bot that started it.
- All turns of a chat share one thread, so a wait belongs to the turn that runs there. That turn shows
  every request of the thread, because a run that a helper wakes may belong to an earlier turn or to
  none.
- A wait without a running turn is one of `botActivity`'s `standaloneWaits`. It happens when a helper
  resumes after a usage limit, or when an older server ends the task with its first run. `BotDetailView`
  shows its cards above the composer, `buildHomeBoard` lists it under the bot's name, and the agent inbox
  puts it on the last turn of that thread. One wait is always one row.
- The words of a run that a helper's question woke show nowhere in the chat, and what the owner writes
  waits for the task to end. `DelegatedTaskQuestionReactor` therefore tells a bot to ask with its
  question tool, whose card does show.
- The live phase `waiting` without a step means that the owner is needed. With a step it means that the
  bot waits for something else: a helper, its turn in the thread, or what runs in the background.
- A helper's thread carries the `botId` of its bot, but `ThreadRouteView` opens it on its own page and
  not at the bot. The page shows a bar instead of a composer, because `ThreadMessageIntake` refuses
  messages to every thread with a `botId`; a question of the helper brings the composer back for the
  answer, and a permission is settled in the timeline. It offers no fork, because a fork keeps the
  `botId` and would open at the bot.
- The chat follows its end until the reader scrolls up. A scroll event that finds the view short of the
  end is no sign of that: more may have arrived since the jump there.

## The files panel belongs to the bot

What a bot's messages open stands in one right panel per bot. Its owner is an invented id,
`bot-panel-<bot id>` (`botPanelRef` in `rightPanelStore.ts`), because a bot changes threads: chat and
tasks have their own, and a cleared context or another project starts a new one. A panel keyed by a
thread would lose its tabs each time.

- `BotDetailView` sends the panel actions of the bot's newest thread to that owner with `hostRightPanel`.
  The server reads a project's files for a real thread only, so `file` and `files` tabs get that thread,
  and every other tab, the browser's included, gets the owner id.
- Open files cover the work panel, and in a narrow window the bot's settings too. Whatever opens one of
  those closes the files first: `inspectTask` and `navigateToSettings` in `BotDetailView`,
  `useBotTaskMenu`, and `useBotMenu`.
- Everything a bot wrote goes through `BotMarkdown`, which takes the thread and folder from
  `BotFilesContext`. Without that context, on a page with no panel, a file name stays a button with a
  copy menu.
- No chat takes comments there, so `composerDraftTarget` is null and files are read-only.

## The list in the sidebar

[`BotSidebar`](../../apps/web/src/components/bots/BotSidebar.tsx) draws each project with
`SidebarFolderRow`, the row code mode uses for its project folders, so both look and behave alike. Closed
projects are kept per device under `t3code:bot-sidebar:closed-projects`, apart from code mode's folders,
because closing a project's threads must not hide its team. Only a move to another bot opens the project
that hides it, so a project closed around the open bot stays closed, also after the sidebar remounts.

[`useBotMenu`](../../apps/web/src/components/bots/useBotMenu.ts) is the one menu of a bot, wherever it is
listed or drawn. It asks the bot's page to start something with `action=rename` or `action=copy` in the
address. The page takes that out as soon as it has started, so Back does not start it again. It also has
nothing left to change in the address when the rename ends, which matters because a modal over the page
owns the address by then. A bot is renamed in its settings, so `action=rename` comes with `settings=true`;
the panel remembers that it was opened for the name, because the address has dropped it by the time the
field is there.

## The org chart

[`botChartLayout`](../../apps/web/src/components/bots/botChartLayout.ts) decides where everyone stands,
and [`Stage`](../../apps/web/src/components/swarm/Stage.tsx) is the canvas it shares with the swarm
graph. Every card has to contain `Ports`: React Flow draws no line to a card without handles.

[`dropOf`](../../apps/web/src/components/bots/botPlaces.ts) decides what a card dropped on another one
does. The card is drawn where the pointer holds it, not where React Flow says it is: `Stage` controls the
view, and React Flow loses count of a view it does not control while it pans at the edge.
