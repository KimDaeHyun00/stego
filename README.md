<p align="center">
  <img src="./assets/brand/bots-banner.webp" alt="Stego and six felt bots under a starry sky" width="100%" />
</p>

<p align="center">
  English | <a href="./README.ko.md">한국어</a> | <a href="./README.ja.md">日本語</a> | <a href="./README.zh.md">中文</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-346bf1.svg" /></a>
  <a href="https://github.com/KimDaeHyun00/stego/releases"><img alt="Latest release" src="https://img.shields.io/github/v/release/KimDaeHyun00/stego?color=346bf1" /></a>
  <img alt="Core: Rust + TypeScript" src="https://img.shields.io/badge/core-Rust%20%2B%20TypeScript-4f7cff.svg" />
</p>

# Stego

**Stego is a workspace on your own computer for Claude Code, Codex, Antigravity, Grok Build, OpenCode, and other coding agents.** Code with an agent yourself, or hand the work to a team of bots. When an account reaches its usage limit, another one goes on with the work.

[Homepage](https://kimdaehyun00.github.io/stego/) · [Download](https://github.com/KimDaeHyun00/stego/releases/latest) · [User guide](./docs/user/README.md) · [What changed since v0.3](#what-changed-since-v03)

![The org chart: one master, three captains, and their bots, each with an AI of its own](./apps/marketing/public/bots/en/chart.webp)

_Real screens of Stego v0.19.0. The projects, conversations, and test results are made up._

> Stego is an independent, community-maintained fork of the MIT-licensed T3 Code. It is not affiliated with or endorsed by T3 Tools, Inc. See [NOTICE.md](./NOTICE.md) and [TRADEMARK.md](./TRADEMARK.md).

## What you can do with it

### Keep working when an account is used up

A thread or a bot's task that stops at a usage limit goes on by itself, with nothing to set up. Stego looks for the same model on another account first, then your own fallback model, then other models and other providers.

- Another provider gets the conversation so far as text. A line in the thread says from where to where it moved, and why.
- When every account is full, the thread goes on at the first reset. A bot's task ends and tells you when that is.
- Accounts that bill per use are never picked for you.
- To switch it off, use **Settings → Threads → Usage limits**. To decide the order yourself, set up [pools and chains](#account-pools-and-fallback-chains).

### Lead a whole team through one chat

- **One master, one captain for each project.** Tell the master what you want. It gives the work to the captain of the project, who gives the parts to the bots below. Every bot can run on a different AI, and you move bots by dragging their cards on the org chart.
- **Live swarms.** Type `/stgswarm` and a goal in a captain's chat, and a team works on it in the same folder, up to 16 agents at once. They write to each other on one board. You can watch who talks with whom, write to any of them, and pause the swarm.
- **Bots with a memory and a voice.** What a bot wants to remember or learn waits for your approval, and you can take it back. It brings you news in its own voice. There are 21 felt characters to choose from.

<a href="./apps/marketing/public/bots/en/chat.webp"><img src="./apps/marketing/public/bots/en/chat.webp" width="49%" alt="The master reports a fixed coupon bug, with a plan to approve and a swarm at work below" /></a> <a href="./apps/marketing/public/bots/en/swarm.webp"><img src="./apps/marketing/public/bots/en/swarm.webp" width="49%" alt="The graph of a live swarm: who works, who waits, and who talks with whom" /></a>

### See what was done, and whether it was checked

- **Playbook.** Every agent works in the same order, whichever AI it is. Small jobs are done right away, normal ones get a goal, a task list, and a check, and large ones get a second look from another AI if you have one. When nothing ran after the last code edit, Stego sends the agent back once to check. It is on by default, in **Settings → Labs**. What we know so far: in 170 practice runs it did not slow small jobs down noticeably, but we have no proof yet that it makes them better.
- **Work record.** One checklist of what you asked for, how far it is, and what came of it. Next to it, every link you shared and why you shared it.
- **Work rules.** Say "from now on, always write the tests first", and a card asks whether to keep that as a rule. You also choose how much an agent asks before it starts.

<a href="./apps/marketing/public/bots/en/code.webp"><img src="./apps/marketing/public/bots/en/code.webp" width="49%" alt="A coding thread with its task list beside it, three of five steps done" /></a> <a href="./apps/marketing/public/bots/en/record.webp"><img src="./apps/marketing/public/bots/en/record.webp" width="49%" alt="The work record with what goes on now, what is done, and one entry in full" /></a>

### Get more out of one message

- **Several AIs at once.** "Antigravity, look for typos in the README. Claude, tidy up the test list with Opus." Each part goes to exactly that AI, and you get one answer.
- **Pictures and videos.** Agents draw the pictures a page needs with the ChatGPT account you use in Codex. That uses the plan's allowance and costs nothing extra. Short silent videos are made right on your computer.
- **Commands of its own.** `/stgswarm`, `/stgplan`, `/stgreview`, and `/stggrill-me` stand beside the commands your AI already has.
- **Files and links beside the chat.** Pictures, PDFs, and web pages open in a panel next to the conversation.

More in the [user guide](./docs/user/README.md): [bots](./docs/user/bots.md), [live swarms](./docs/user/live-swarms.md), [usage limits](./docs/user/usage.md#when-an-account-is-used-up), [work record](./docs/user/work-record.md), [work rules](./docs/user/work-rules.md).

## How fast it is

Median times before and after each change, on one Windows 11 PC (Intel i7-13700), with made-up conversations and copies of repositories. The links lead to the method, the cases that did not get faster, and the limits. Your numbers will differ.

| What takes the time                                                        | Before |      After | Since                                                     |
| -------------------------------------------------------------------------- | -----: | ---------: | --------------------------------------------------------- |
| Each update while a 100 KB answer with many file links grows               | 121 ms | **5.4 ms** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/67)  |
| Opening a long conversation until you can read it                          | 209 ms | **147 ms** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/72)  |
| Going on with a Claude thread that has 8 slow local tool servers           |  6.6 s |  **2.5 s** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/65)  |
| First visit from another device's browser, 40 ms away                      |  1.5 s |  **0.6 s** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/85)  |
| What Stego reads after each answer in a 3,000-turn conversation            | 276 ms |  **13 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/112) |
| The check before an agent writes to a 3,000-turn conversation              | 524 ms | **7.3 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/113) |
| Reading a 1,000-turn conversation to hand it to another account            |  1.1 s |  **0.6 s** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/118) |
| The save point after an answer, in a project with 3 untouched repositories |  1.6 s |  **0.7 s** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/90)  |
| The same, in a repository with 625 Git packs                               |  4.5 s |  **2.6 s** | [v0.18.0](https://github.com/KimDaeHyun00/stego/pull/89)  |
| Changed files and line counts in a repository with 35,816 files            |  1.3 s |  **0.7 s** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/92)  |
| Checking 8 known repositories again (24 Git programs → none)               | 607 ms | **2.8 ms** | [v0.19.0](https://github.com/KimDaeHyun00/stego/pull/107) |
| Rust: reading 52 MiB of Claude history for the usage page                  | 143 ms |  **25 ms** | [results](./crates/transcript-scan/RESULTS.md)            |
| Rust: the same for Codex                                                   | 182 ms |  **31 ms** | [results](./crates/transcript-scan/RESULTS.md)            |
| Rust: until terminal output shows                                          | 399 ms |  **91 ms** | [results](./crates/provcore/RESULTS.md)                   |

The Rust part also took 64–79% off the main thread's CPU time in heavy turns.

## What changed since v0.3

| Version                                                                                                                                 | Date             | What is new                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| [v0.20.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.20.0)                                                                   | 2027-01-02       | Bots that get past limits and failures by themselves, and always stop when told. Suggested replies in the message box, and a right panel joined to the page. |
| [v0.19.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.19.0)                                                                   | 2027-01-01       | The playbook: every AI works in the same order, and goes back once when nothing was checked. Long conversations and Git got faster.                          |
| [v0.18.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.18.0)                                                                   | 2026-12-30       | Sidebar and content joined into one surface, a details card that folds away, bots that report in their own voice, and the biggest round of speed-ups so far. |
| [v0.17.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.17.0)                                                                   | 2026-12-29       | The work record as a checklist with outcomes, the task list beside the chat, and the reason you shared each link.                                            |
| [v0.16.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.16.0)                                                                   | 2026-12-29       | Work record, work rules, questions before work, short videos, and the [Ponytail](https://github.com/DietrichGebert/ponytail) rules for less code.            |
| [v0.15.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.15.0)                                                                   | 2026-12-27       | Agents and bots draw the pictures they need.                                                                                                                 |
| [v0.14.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.14.0)                                                                   | 2026-12-27       | Work goes on with another account at a usage limit, without a pool. Frosted sidebar, and a line that shows how busy the PC is.                               |
| [v0.13.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.13.0)                                                                   | 2026-12-26       | Project memory: earlier decisions and failures carry over to new conversations. Long conversations use less memory.                                          |
| [v0.12.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.12.0)                                                                   | 2026-12-26       | The master proposes a whole team on one card. Bots become experts with a `SOUL.md`. One message can go to several AIs. Commands start with `/stg`.           |
| [v0.11.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.11.0)                                                                   | 2026-12-24       | One master for every project, with a captain in each. Sidebar sorted by project, right-click menus, a new app icon.                                          |
| [v0.10.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.10.0)                                                                   | 2026-12-24       | Live swarms, with a board and a graph. The **+** menu in the message box.                                                                                    |
| [v0.7.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.7.0)–[v0.8.1](https://github.com/KimDaeHyun00/stego/releases/tag/v0.8.1) | 2026-12-23 to 24 | Bot mode redesigned, moving status marks, the horizon background, and a new loading screen.                                                                  |
| [v0.4.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.4.0)–[v0.6.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.6.0) | 2026-12-20 to 22 | Bots that hand work to each other, routines, one page for all your AI accounts, and a model picker sorted by provider.                                       |

All versions are on the [releases page](https://github.com/KimDaeHyun00/stego/releases).

## Account pools and fallback chains

Work goes on at a usage limit without them. Set them up when you want to decide the order.

- **Pool.** Several accounts of one provider, put together in Settings with one click. A thread stays on its account, so the provider's prompt cache keeps working, and moves only when that account is used up. You choose how the next account is picked: `leastUsed`, `earliestReset`, `roundRobin`, or `priority`.
- **Chain.** An order across pools and accounts, for example **Claude pool → Codex pool → Antigravity**. A later step is tried only when the ones before it are used up. Loops are skipped, and every change shows in the thread.
- **What moves along.** Between accounts of one provider, the session can often be resumed. Otherwise the next agent reads the conversation so far, which uses tokens.

Stego does not create accounts for you, get around a provider's quota rules, or hide which account it uses.

## Architecture

```mermaid
flowchart LR
  Web["Web client"] --> Server["Node control-plane server"]
  Desktop["Desktop shells<br/>Electron today · Tauri v2 dev"] --> Server
  Mobile["Mobile clients"] --> Server
  Server --> Orchestrator["Event-sourced orchestrator"]
  Server --> Bots["Master, captains, bots<br/>live swarms"]
  Bots --> Orchestrator
  Orchestrator --> Poold["stego-poold<br/>Rust sidecar"]
  Poold --> Selection["Quota-aware selection<br/>sticky affinity + cooldowns"]
  Poold --> Scanner["Parallel transcript scanner"]
  Orchestrator --> Chains["Usage-limit handover<br/>pools and fallback chains"]
  Orchestrator --> Claude["Claude Code"]
  Orchestrator --> Codex["Codex"]
  Orchestrator --> Others["Antigravity · Grok Build · OpenCode<br/>Kiro · Pi · Muse Code · fx · ACP agents"]
```

The TypeScript server remains the product control plane: provider supervision, persistence, auth, remote access, and client synchronization. Rust is used where ownership is narrow and measurable: `stego-poold` picks accounts and reads usage history. `packages/contracts` is the wire boundary, so web, desktop, and mobile clients can evolve without forking the protocol.

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the current boundaries and the transition plan.

## Install

### Download

| System                  | File on the [latest release](https://github.com/KimDaeHyun00/stego/releases/latest) |
| ----------------------- | ----------------------------------------------------------------------------------- |
| Windows, x64            | `Stego-<version>-x64.exe`                                                           |
| Linux, x64              | `Stego-x86_64.AppImage`, or `Stego-<version>-amd64.deb` for Debian and Ubuntu       |
| Server and command line | `stego-<version>-win32-x64.zip`, `stego-<version>-linux-x64.tar.gz`                 |

The desktop app finds new versions by itself. You need at least one agent: the Welcome page installs Claude Code, Codex, or Antigravity for you and walks you through signing in.

For a server, or to use Stego in a browser without the desktop app, install the `stego` command with one line. It needs no Node and no compiler, and `stego update` brings it up to date:

```sh
curl -fsSL https://raw.githubusercontent.com/KimDaeHyun00/stego/main/scripts/install.sh | sh
# Windows PowerShell: irm https://raw.githubusercontent.com/KimDaeHyun00/stego/main/scripts/install.ps1 | iex
```

The Windows installer is not signed yet, so Windows may warn you before it starts. `SHA256SUMS` on the release lets you check a file. There are no ready-made files for macOS, ARM, or phones yet: build those from source.

### Build from source

You need Git, [Vite+](https://viteplus.dev/guide/) (`vp` brings the right Node version), and stable Rust for the pool daemon, the transcript scanner, and native helpers.

Install Vite+ if needed:

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

Clone and run the development build:

```sh
git clone -c core.longpaths=true https://github.com/KimDaeHyun00/stego.git
cd stego
vp i
vp run dev
```

Open the pairing URL printed by the dev runner. The first dev start also tries to build `stego-poold`; to build it explicitly, run:

```sh
vp run build:pool-core
```

For a bundled local server build rather than the development server:

```sh
vp run build:desktop
node apps/server/dist/bin.mjs
```

Packaged builds expose that entrypoint as the `stego` command. Internal workspace packages use the `@stego-dev/*` scope.

Runtime state belongs under `~/.stego` in normal use, with `STEGO_HOME` available for explicit isolation. Use separate homes for experiments and never point a development server at a live production state directory.

## Documentation

- [User guide](./docs/user/README.md): threads, bots, providers, remote access, and settings
- [Architecture](./docs/ARCHITECTURE.md): control plane, pool daemon, failover, and desktop boundaries
- [Development runbook](./docs/operations/00_development.md): setup, ports, checks, dev servers, and local artifact builds
- [Transcript scanner results](./crates/transcript-scan/RESULTS.md): conformance corpus, benchmark method, measurements, and caveats
- [Tauri desktop shell](./apps/desktop-tauri/README.md): what the development foundation can and cannot do yet
- [Brand kit](./docs/BRAND.md): Stego marks, colors, and usage rules

## Community and contributing

- **Bug reports:** use the [bug report form](https://github.com/KimDaeHyun00/stego/issues/new?template=bug_report.yml) with a minimal reproduction and redacted logs.
- **Feature ideas:** open a [feature request](https://github.com/KimDaeHyun00/stego/issues/new?template=feature_request.yml) before opening a large PR.
- **Security:** follow the [security policy](./.github/SECURITY.md) and do not disclose vulnerabilities publicly before maintainers have a reasonable chance to respond.
- **Pull requests:** keep one problem per PR, include verification results, and run `vp run check:changed` before handing off. Read the [development runbook](./docs/operations/00_development.md) first.

The most useful contributions right now are reproducible bug reports, measured performance data, documentation corrections, and focused fixes that respect the architecture boundaries.

## License and attribution

Stego's source code is available under the [MIT License](./LICENSE). The original T3 Code copyright and license attribution are preserved in [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md). Stego is unofficial and uses its own name and pixel-art brand; see [TRADEMARK.md](./TRADEMARK.md) for the upstream trademark boundary.
