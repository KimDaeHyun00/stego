# Suggested replies

Has a model write the [suggested reply](../../docs/user/composer.md#suggested-replies) to the last answer of a short conversation with the server's own prompt, and checks it: it answers what the agent asked, asks for the part that is still open, sounds like the person, and stays away where only the person knows the answer.

## Run

```sh
cd evals
pnpm suggested-replies --model <codex model> --out runs/replies
pnpm suggested-replies --model <codex model> --out runs/replies-new --baseline runs/replies/results.json
pnpm suggested-replies --provider claude --model <claude model> --out runs/replies-claude
```

- It uses your local Codex or Claude login, like the server does. One sample is one short request, six run at a time, and a full run takes two minutes at most.
- `--case <id>` limits the run to one case. Repeat the flag for multiple cases.
- `--samples <count>` sets how often each case is written. The default is 3. A case fails when half or more of its samples fail.
- A run prints every reply, how many samples of each case passed and how long they took, and writes them to `results.json`.

## Add a case

Add the conversation to `cases.ts`, oldest exchange first. `asked` is what the person wrote, or `null` for a scheduled run. `expect` says what the reply must have (`has`) and must not have (`lacks`), or that there should be none (`empty`), with replies that are fine all the same in `or`. Write the person's messages the way they would: the eval also checks that the reply keeps their tone.
