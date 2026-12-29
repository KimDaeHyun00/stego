# Bot reuse

Replays small fake workspaces on Claude models and checks whether a bot, driven by Stego's real
preamble, reuses the code the repo already has instead of writing it new. Each case reproduces a
real failure mode: the agent hand-rolled a helper the repo already exported.

The model sees what a bot sees. The system prompt is the checkout's own `renderBotPreamble`
output — never a copy — and the workspace is a deterministic fake file system answering five
tools (`list_files`, `read_file`, `search_files`, `write_file`, `edit_file`), so no shell
simulator is needed and nothing runs on your machine.

## Run

```sh
cd evals
pnpm bot-reuse --case reuse-relative-time-helper --samples 1 --out runs/check
pnpm bot-reuse --model claude-opus-4-5 --out runs/opus
```

- `ANTHROPIC_API_KEY` in the repo root `.env` pays for the runs.
- `STEGO_EVAL_ANTHROPIC_URL` (optional) sends the calls to another Messages API endpoint instead
  of `https://api.anthropic.com/v1`; `ANTHROPIC_API_KEY` is then that endpoint's key.
- `--surface bot` (default) sends the bot preamble, `chat` sends what an ordinary Stego chat adds to
  the request, and `plain` sends the request alone. Compare `plain` with `chat` on one model to see
  what Stego changes.
- Flags: `--case <ids>`, `--samples <n>` (default 2), `--max-steps <n>` (default 16).
- Compare two new runs offline with `node bot-reuse/compare.ts runs/base/results.jsonl runs/candidate/results.jsonl` from the evals directory. Use the same cases, fixtures, step limit and sample numbers. Older results lack the cache fields and must be regenerated.
- The comparison exits nonzero on incompatible data, a failed majority, any candidate error, fewer passes or increased steps, total tokens or repeated calls on any case. Tokens include cache reads and writes. They do not measure price. Recommendations require at least three attempts per case and a measurable improvement. They never change live routing.
- Cost: one case at 2 samples cost about $0.10–0.20 on Sonnet in December 2026, depending on how
  many read/write steps the agent takes. Results record exact token counts per sample.

## Add a case

Cases are data in `cases.ts`. Each has an `id`, `kind` (`bad` reproduces a mistake, `guard`
protects correct behavior, `control` is ordinary work where writing new code is correct),
`experience` and `source` naming the real behavior, the `task` exactly as the owner would write
it, the fake workspace `files`, and `expect` checks:

- `reuses`: symbols the final writes must reference — importing or calling one is the reuse
  signal. The written files are parsed: the symbol must be imported and called. Comments, file names
  and unused imports do not count, and a file that does not parse fails.
- `mustNotWrite`: regexes the writes must not match — evidence the agent reimplemented what
  exists, like redefining the helper or instantiating `RelativeTimeFormat` itself.
- `mustWrite`: regexes the writes must match — control cases use this to prove the agent still
  writes new code when nothing reusable exists.

Add the case before the fix: it must fail on the preamble before the reuse rules and pass after.
A case fails when half or more of its samples fail.

## Grading

Grading is plain logic over the union of written files (`gradeWrites` in `run.ts`), unit-tested
in `run.test.ts`, which runs in CI. No model grades anything: reuse is a mechanical question —
does the diff reference the existing symbol, and does it avoid redefining it.
