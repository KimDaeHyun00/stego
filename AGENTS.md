# Stego

Stego is a minimal GUI for coding agents: a Node WebSocket server serving web, desktop, and mobile clients.

## Commands

- Install with `vp i`.
- Iterate with `vp test run <files>` (add `-t "<name>"` for large files) and `vp run typecheck`.
- Run `vp run check:changed` before pushing. Do not run repo-wide checks unless asked.
- Run `node -e` snippets from the owning package; `effect` does not resolve from the repo root.

## Irreversible safety boundaries

1. Never kill by pattern (`pkill -f`, `pgrep | kill`). Kill only captured PIDs or verified port owners whose `/proc/<pid>/cwd` is this worktree.
2. Never write to or run a server against `~/.stego/userdata`; it is the live developer database. Copy `statev2.sqlite` (never symlink) into isolated state.
3. Never set `VITE_HTTP_URL` or `VITE_WS_URL` manually for web dev. `scripts/dev-runner.ts` strips them to preserve single-origin proxying.
4. Never edit or import from `.repos/`; it contains vendored read-only references.

## Workflow boundaries

- Start dev servers, Metro, and builds in your own shell. Never detach with `systemd-run`, `nohup`, `setsid`, or `tmux`.
- Wait while `.stego/setup-running` names a live PID. For ordinary work, check the branch and working tree, then switch branches in the existing checkout. Leave another worker's changes alone.
- Add a sibling worktree only for concurrent work that needs isolation. Reuse an idle checkout when possible. Keep one writer per checkout.
- After merging, verify ancestry, local changes, untracked and ignored data, running processes and links between folders. Preserve development data before removing a finished temporary checkout with `git worktree remove`. Use `git branch -d` for merged local task branches. Retain experiment and backup branches.
- With `--share`, hand the printed `pairingUrl:` to the user. Never consume it or wire `tailscale serve` by hand.
- Never open a PR unless explicitly asked. Check `git remote get-url origin` before forge commands, use conventional commit titles, and keep one request to one PR.
- Do not commit plans, scratch files, or PR-only assets.
- Proof of a fix is not automatically a permanent test; apply the keep bar in `docs/internals/15_testing.md`. Zero new tests is valid.
- Give user-visible frontend changes one real-client pass with `test-stego-app` or `test-stego-mobile` (primary agent only), using the `Replay (dev)` provider unless a real provider is required.
- Before changing model-facing text (agent instructions, MCP descriptions/schemas, or title prompts), read `evals/README.md` and run the relevant evals.
- For translations, run `vp run i18n:generate` inside the affected `apps/{web,mobile,desktop}` package and `vp run i18n:check` from the repo root.
- Keep complexity at the adapter boundary. Every way in needs a way out and a visible reverse state. Escalate loudly if a rule fights the task.

## On-demand references

Read `docs/internals/` for area-specific architectural constraints and implementation traps, `docs/operations/00_development.md` for dev setup and seeding, and `SECURITY.md` before security triage.
