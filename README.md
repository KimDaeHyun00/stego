<p align="center">
  <img src="./assets/brand/banner-github.svg" alt="Stego" width="100%" />
</p>

<p align="center">
  English | <a href="./README.ko.md">한국어</a> | <a href="./README.ja.md">日本語</a> | <a href="./README.zh.md">中文</a>
</p>

<p align="center">
  <a href="./LICENSE"><img alt="MIT License" src="https://img.shields.io/badge/license-MIT-346bf1.svg" /></a>
  <img alt="Multi-account pools" src="https://img.shields.io/badge/multi--account-pools-22e58a.svg" />
  <img alt="Rust + Tauri v2 roadmap" src="https://img.shields.io/badge/rust%20%2B%20tauri%20v2-roadmap-4f7cff.svg" />
  <img alt="i18n EN KO JA ZH" src="https://img.shields.io/badge/i18n-EN%20%C2%B7%20KO%20%C2%B7%20JA%20%C2%B7%20ZH-ff2e63.svg" />
</p>

# Stego

Stego is an open-source, Rust-accelerated control plane for running coding agents across multiple accounts. It is being built for people who use Claude Code, Codex, Gemini, and other terminal-native agents heavily enough to hit rate limits, context-switching costs, and workstation sprawl.

Stego starts from the excellent MIT-licensed T3 Code codebase and turns it into an independent, community-maintained project with a sharper focus: quota-aware multi-account pools, a fast local control plane, and a pixel-dithered obsidian interface.

> Stego is an unofficial fork. It is not affiliated with or endorsed by T3 Tools, Inc. See [NOTICE.md](./NOTICE.md) and [TRADEMARK.md](./TRADEMARK.md).

## Why Stego?

- **Multiple accounts, one cockpit.** Rotate Claude Code, Codex, and Gemini work across isolated official CLI profiles while keeping every thread auditable.
- **Quota-aware by design.** Account pools are planned around usage windows, cooldowns, health, and provider-specific constraints instead of naive round-robin.
- **Local-first and remote-ready.** Run the control plane on your workstation, connect from another device, and keep provider credentials in their official CLI homes.
- **Fast path in Rust.** Phase 2 moves pool selection, process supervision, and hot-path state into a Cargo workspace, with a Tauri v2 desktop shell planned after that.
- **Deliberate interface.** Dark obsidian surfaces, electric cobalt accents, crisp pixel artwork, and localization for English, Korean, Japanese, and Chinese.

## Feature overview

- Multi-thread agent control plane inherited from T3 Code's production-grade WebSocket architecture
- Web client today; desktop and mobile compatibility retained while the fork is reworked
- Account pool model for Claude Code, Codex, and Gemini (Phase 2)
- Isolated official CLI profiles rather than credential extraction or token harvesting
- Pixel-dithered Stego brand system and Capy-inspired empty-state hero artwork
- MIT-licensed open source with transparent fork attribution

## Architecture

```mermaid
flowchart LR
  Web[Web client] --> Server[Node control-plane server]
  Desktop[Tauri v2 desktop shell<br/>Phase 2] --> Server
  Server --> Rust[Rust crates<br/>Phase 2]
  Rust --> Pool[pool-core<br/>quota + account selection]
  Server --> Claude[Claude Code CLI profiles]
  Server --> Codex[Codex CLI profiles]
  Server --> Gemini[Gemini CLI profiles]
```

The current monorepo is intentionally close to upstream so fixes can still be ported while Stego's account-pool architecture lands behind stable contracts.

## Repository structure

```text
apps/
  web/          React control-plane UI
  server/       WebSocket server and provider orchestration
  desktop/      Current Electron shell (legacy compatibility)
  mobile/       React Native client (legacy compatibility)
crates/         Planned Rust Cargo workspace (Phase 2)
packages/       Shared contracts, runtime, providers, and integrations
assets/brand/   Stego SVG brand kit
docs/           Architecture, brand, operations, and internals documentation
```

## Development quick start

Prerequisites: Git, Node via Vite+, pnpm through Vite+, and Rust for upcoming native crates.

```powershell
git clone -c core.longpaths=true <your-stego-remote> stego
cd stego
vp i
vp run dev --home-dir "C:/path/to/.stego-dev-home"
```

Useful checks:

```powershell
vp run i18n:check
vp run check:changed
vp run typecheck
```

## Roadmap

### Phase 1 — independent foundation

- Stego brand system, README translations, notices, and repository documentation
- Obsidian/cobalt web UI refresh for home and draft-thread hero states
- Clean separation from T3 Code trademarks while preserving MIT attribution

### Phase 2 — Rust account pools

- `crates/pool-core` for account health, quota windows, cooldowns, and selection policies
- Official CLI profile isolation for Claude Code, Codex, and Gemini
- Initial Tauri v2 shell in `apps/desktop-tauri`

### Phase 3 — product depth

- Pool-aware routing in the orchestrator and UI
- Localized product copy across the full interface
- Migration tooling, release packaging, and compatibility tests

## License and attribution

Stego is MIT licensed. The original T3 Code copyright and license attribution are preserved in [LICENSE](./LICENSE) and [NOTICE.md](./NOTICE.md). T3 Code trademarks, logos, and branding are not used as Stego branding; see [TRADEMARK.md](./TRADEMARK.md).
