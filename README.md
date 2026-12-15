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

**Stego is a local workspace for Claude Code, Codex, and Gemini CLI.** Work directly in Code or hand a task to a bot. When an account reaches its limit, a configured pool can continue the thread on another eligible account.

## Bots workspace

Ask why the search field loses focus. Turn the question into a task, edit the plan before it runs, and queue a mobile check while you review.

_Screenshots use sample conversations and test results. [What's new in Stego v0.3.0](https://github.com/KimDaeHyun00/stego/releases/tag/v0.3.0)_

![Stego waiting for approval on a three-step plan to restore search focus](./apps/marketing/public/bots/en/plan.webp)

Choose from **21 felt characters**. Each bot has its own conversation and task queue. Open a completed task to see what the bot changed and how it checked the result.

<a href="./apps/marketing/public/bots/en/characters.webp"><img src="./apps/marketing/public/bots/en/characters.webp" width="49%" alt="The walking dinosaur and 21 choices in the character picker" /></a> <a href="./apps/marketing/public/bots/en/results.webp"><img src="./apps/marketing/public/bots/en/results.webp" width="49%" alt="Nemo showing keyboard and mobile test results" /></a>

[Explore Bots](https://kimdaehyun00.github.io/stego/#bots) · [Chat](./apps/marketing/public/bots/en/chat.webp) · [Task queue](./apps/marketing/public/bots/en/queue.webp) · [History](./apps/marketing/public/bots/en/history.webp)

Stego starts from the MIT-licensed T3 Code codebase and is now an independent, community-maintained fork focused on quota-aware orchestration, a Rust-native hot path, and a fast multi-surface control plane.

> Stego is an unofficial fork. It is not affiliated with or endorsed by T3 Tools, Inc. See [NOTICE.md](./NOTICE.md) and [TRADEMARK.md](./TRADEMARK.md).

## What makes Stego different

### Multi-account pools that fail over, not just rotate

- **One-click pool creation.** When Settings finds two or more accounts for the same provider driver, it can create a pool from those accounts in one click. A pool spans accounts of one driver; supported shapes include Claude Code, Codex, Gemini CLI through ACP, and other configured provider instances.
- **Sticky thread affinity.** An active thread stays on the same account while that account remains eligible, preserving provider-side prompt-cache locality instead of rotating every message.
- **Quota-aware automatic failover.** Usage windows, quota cooldowns, rate-limit cooldowns, error backoff, and account priority feed deterministic selection policies (`leastUsed`, `earliestReset`, `roundRobin`, or `priority`). When the active account hits a quota wall, the pool can select another member automatically.
- **Context survives the move.** A compatible same-driver move can restart and resume; otherwise Stego creates a full-context handoff from the visible thread history. Crossing providers always uses that handoff shape and can consume tokens.

### Cross-provider failover chains

- Ordered chains can span pools or concrete provider accounts: for example, **Claude pool → Codex pool → Gemini-capable ACP account**.
- A thread opts in by starting on the first hop. Later hops are tried only after the current route is exhausted.
- Chain cursors move forward, repeated targets and loops are skipped, and failover is visible in the thread timeline rather than hidden as a silent provider change.

### Rust-native core, with measured numbers

`stego-poold` is a Rust sidecar daemon that owns deterministic pool selection, cooldown and affinity state, and high-performance transcript scanning. The Node control plane keeps durable state and rehydrates the daemon, while Rust handles the hot path.

Measured end to end on the usage/transcript scanning path with the M1 scan-cache pushdown (synthetic provider-shaped corpora of about 52 MiB each, median of three timed runs after warm-up, a Windows i7-13700 machine):

- **Claude usage scan:** TypeScript baseline 142.8 ms → scan-cache path 25.1 ms, **5.68x faster end to end**.
- **Codex usage scan:** TypeScript baseline 182.0 ms → scan-cache path 31.3 ms, **5.82x faster end to end**.
- **82–90% smaller wire payload** than the previous full-object daemon response, using compact scan-cache rows; decoded results remain byte-exact against the TypeScript output.
- Raw scan-engine microbenchmarks still show parallel scanning up to **11.31x** for Claude and **11.11x** for Codex, plus peak RSS **7.16x** lower for Claude and **8.21x** lower for Codex; those narrower numbers are secondary to the end-to-end measurements above.

These are measurements on one machine with synthetic provider corpora, not a cross-platform guarantee. Methodology, raw data, and caveats are in [crates/transcript-scan/RESULTS.md](./crates/transcript-scan/RESULTS.md).

### Multi-surface and remote-ready

- Local-first WebSocket control plane with typed contracts shared by clients.
- Web client, inherited Electron desktop compatibility surface, and React Native/Nitro mobile clients.
- Remote-ready architecture for controlling a workstation from another device.
- A lightweight Tauri v2 shell exists in `apps/desktop-tauri` as an explicitly in-progress foundation; its production gaps are documented rather than hand-waved.

### Deliberate boundaries

Stego does not create spare provider accounts, bypass provider quota rules, or hide account selection. Pool membership is explicit user configuration over provider instances the user is entitled to use.

## Architecture

```mermaid
flowchart LR
  Web["Web client"] --> Server["Node control-plane server"]
  Desktop["Desktop shells<br/>Electron today · Tauri v2 dev"] --> Server
  Mobile["Mobile clients"] --> Server
  Server --> Orchestrator["Event-sourced orchestrator"]
  Orchestrator --> Poold["stego-poold<br/>Rust sidecar"]
  Poold --> Selection["Quota-aware selection<br/>sticky affinity + cooldowns"]
  Poold --> Scanner["Parallel transcript scanner"]
  Orchestrator --> Chains["Ordered failover chains<br/>full-context handoff"]
  Orchestrator --> Claude["Claude Code instances"]
  Orchestrator --> Codex["Codex instances"]
  Orchestrator --> Acp["ACP agents<br/>including Gemini CLI"]
```

The TypeScript server remains the product control plane: provider supervision, persistence, auth, remote access, and client synchronization. Rust is introduced where ownership is narrow and measurable. `packages/contracts` remains the wire boundary so web, desktop, mobile, and future shell implementations can evolve without forking the protocol.

See [docs/ARCHITECTURE.md](./docs/ARCHITECTURE.md) for the current architectural boundaries and transition plan.

## Install and download

### Prebuilt downloads

Get packaged builds from the [GitHub Releases page](https://github.com/KimDaeHyun00/stego/releases). Do not trust repackaged binaries.

### Build from source

Prerequisites:

- Git
- [Vite+](https://viteplus.dev/guide/) (`vp` installs and uses the repository-pinned Node version)
- Rust stable, required for the pool daemon, transcript scanner, and native helpers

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

Open the pairing URL printed by the dev runner. The first dev start also tries to build `stego-poold`; if you want to build it explicitly, run:

```sh
vp run build:pool-core
```

For a bundled local server build rather than the development server:

```sh
vp run build:desktop
node apps/server/dist/bin.mjs
```

Packaged builds expose that entrypoint as the `stego` command; the direct `node` invocation above is the source-tree equivalent. Internal workspace packages use the `@stego-dev/*` scope.

Runtime state belongs under `~/.stego` in normal use, with `STEGO_HOME` available for explicit isolation. Use separate homes for experiments and never point a development server at a live production state directory.

## Documentation

- [Architecture](./docs/ARCHITECTURE.md) — current control-plane, pool daemon, failover, and desktop boundaries
- [Development runbook](./docs/operations/00_development.md) — setup, ports, checks, dev servers, and local artifact builds
- [Transcript scanner results](./crates/transcript-scan/RESULTS.md) — conformance corpus, benchmark method, measurements, and caveats
- [Tauri desktop shell](./apps/desktop-tauri/README.md) — honest dev-foundation status and production replacement criteria
- [User guide index](./docs/user/README.md) — product guides for threads, providers, remote access, settings, and workflows
- [Brand kit](./docs/BRAND.md) — Stego marks, colors, and usage rules

## Community and contributing

- **Bug reports:** use the [bug report form](https://github.com/KimDaeHyun00/stego/issues/new?template=bug_report.yml) with a minimal reproduction and redacted logs.
- **Feature ideas:** open a [feature request](https://github.com/KimDaeHyun00/stego/issues/new?template=feature_request.yml) before opening a large PR.
- **Security:** follow the [security policy](./.github/SECURITY.md) and do not disclose vulnerabilities publicly before maintainers have a reasonable chance to respond.
- **Pull requests:** keep one problem per PR, include verification results, and run `vp run check:changed` before handing off. Read the [development runbook](./docs/operations/00_development.md) first.

The highest-value contributions right now are reproducible bug reports, measured performance data, documentation corrections, and focused fixes that respect the architecture boundaries.

## License and attribution

Stego's source code is available under the [MIT License](./LICENSE). The original T3 Code copyright and license attribution are preserved in [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md). Stego is unofficial and uses its own name and pixel-art brand; see [TRADEMARK.md](./TRADEMARK.md) for the upstream trademark boundary.
