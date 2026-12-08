# CLI reference (`stego`)

The `stego` command runs and manages Stego servers, background services, remote access, threads, workflows, and diagnostics. Run `stego --help` or `stego <command> --help` for full flags.

See [Install Stego](./install.md) for source-build instructions. The examples below use the `stego` command name; from a source checkout, substitute `node apps/server/dist/bin.mjs` after `vp run build:desktop`.

## Running and connecting

| Command                        | Description                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `stego [path]` / `stego start` | Start a foreground server and open the web app (optionally in a project directory).                                              |
| `stego serve`                  | Start the server without opening a browser (`--lan`, `--tailscale-serve`, `--host`, `--port`, `--base-dir`).                     |
| `stego app [path]`             | Open a directory as a project/thread in the running desktop app.                                                                 |
| `stego up`                     | Interactive setup for remote access (T3 Connect and/or LAN) plus background service (`--connect`, `--lan`, `--no-lan`, `--yes`). |
| `stego connect`                | Manage T3 Connect (`stego connect`, `--for <email>`, `request`, `status`, `login`, `logout`, `link`, `unlink`).                  |
| `stego status`                 | Show how other devices can reach this host (`--json`).                                                                           |
| `stego pair`                   | Generate a one-time pairing URL / QR code (`--tailscale`, `--scope <scope>`).                                                    |

## Background service and updates

| Command                             | Description                                                                                                                                                                      |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stego service`                     | Manage the background service (`install`, `status`, `restart`, `uninstall`, `protect [--undo]`). See [Background service](./background-service.md).                              |
| `stego update [version]`            | Inherited packaged-release update machinery. Stego does not publish release channels yet, so do not use this to install upstream artifacts; see [Updating Stego](./updating.md). |
| `stego install` / `stego uninstall` | Install or remove the `stego` launcher and background service (keeps `~/.stego/userdata`).                                                                                       |

## Threads, projects, and workflows

| Command          | Description                                                                                                                                                                                                      |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stego thread`   | Script threads on the host (`start`, `send`, `show`, `list`; supports `--wait`, `--json`, `--worktree`, `--provider`, `--model`, `--option`). See [Host scripts](./outside-agents.md#host-scripts-stego-thread). |
| `stego project`  | Manage projects on the host (e.g. `stego project add <path> --track <folder>`).                                                                                                                                  |
| `stego workflow` | Start and steer durable workflows (`start`, `list`, `show`, `resume`, `cancel`, `questions`, `signal`, `withdraw`, `hooks`, `store`). See [Workflows](./workflows.md).                                           |

## Environments, auth, themes, and policy

| Command             | Description                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stego environment` | Name this environment on every device (`stego environment name "Big Box"`, `--reset`), or link peer environments (`link <addr> --pairing-code <code> --access <mode>`, `--from <file>`). |
| `stego auth`        | Manage pairing codes, sessions, and T3 Connect device approvals (`pairing create`, `session list/revoke/issue`, `connect-device list/approve/revoke`).                                   |
| `stego theme`       | Manage server-published themes (`set <id>`, `clear`, `show`). See [Appearance](./appearance.md#environment-themes).                                                                      |
| `stego policy`      | Validate, inspect, and generate MDM/GPO templates for [managed policies](./managed-policy.md) (`check`, `show`, `settings`, `templates`).                                                |

## Diagnostics and maintenance

| Command               | Description                                                                                                |
| --------------------- | ---------------------------------------------------------------------------------------------------------- |
| `stego doctor`        | Inspect database size and reclaim disk space (`--dry-run`, `--fix`).                                       |
| `stego browser setup` | One-time Linux host setup (AppArmor sandbox profile, libraries, fonts) for the headless preview browser.   |
| `stego trace summary` | Summarize local server trace latency and errors (`--since 30m`, `--limit 50`).                             |
| `stego triage`        | Launch Claude Code, Codex, or Antigravity in your terminal with the Stego triage playbook.                 |
| `stego feedback`      | Send or inspect agent feedback reports (`list [--json]`, `--kind`, `--subject`, `--expected`, `--actual`). |
