# Work notes

Has a model write the notes of the [work record](../../docs/user/work-record.md) with the server's own prompts, and checks each one: the title names the work, the outcome is what came of it, a question is told from work, only finished steps are checked off, and a link says why it was shared.

## Run

```sh
cd evals
pnpm work-notes --model <codex model> --out runs/notes
pnpm work-notes --model <codex model> --out runs/notes-new --baseline runs/notes/results.json
pnpm work-notes --provider claude --model <claude model> --out runs/notes-claude
```

- It uses your local Codex or Claude login, like the server does. One sample is two short requests, and a run takes about a minute.
- `--case <id>` limits the run to one case. Repeat the flag for multiple cases.
- `--samples <count>` sets how often each case is written. The default is 3. A case fails when half or more of its samples fail.
- A run prints how many samples of each case passed and what was wrong with the rest, and writes them with the notes to `results.json`.

## Add a case

Add what the person asked and what the agent answered to `workCases` in `cases.ts`, or a link with the words around it to `linkCases`. `expect` says what a field must have (`has`) and must not have (`lacks`). Steps are checked as text: `[x] Copy the images` is done and `[ ] Delete the old bucket` is open.
