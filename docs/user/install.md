# Install Stego

Stego runs coding agents on your computer (or server) and lets you control them from connected desktop, web, and mobile clients. Install or run Stego on the machine where your agents will run first.

Stego is pre-release. There is no published Stego installer script, npm package, prebuilt desktop download, hosted web app, or mobile store build yet. Do not use upstream T3 Code installers or releases for this fork; build Stego from source instead.

## Requirements

- Git
- [Vite+](https://viteplus.dev/guide/) (`vp` installs and uses the repository-pinned Node version)
- Rust stable, required for the pool daemon, transcript scanner, and native helpers
- At least one installed, authenticated coding agent (provider) before starting a thread. You can launch Stego first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

Install Vite+ if needed:

```sh
curl -fsSL https://vite.plus | bash
# Windows PowerShell: irm https://vite.plus/ps1 | iex
```

## Build and run from source

On Windows, clone with long paths enabled (the flag is harmless elsewhere):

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

Run `node apps/server/dist/bin.mjs --help` for the CLI commands available in that build. The user guides write CLI examples as `stego`; in a source checkout, substitute this `node apps/server/dist/bin.mjs` invocation.

### Desktop app

There is no prebuilt Stego desktop release yet. During development, run the Electron shell from the repository root with:

```sh
vp run dev:desktop
```

Unsigned local desktop artifacts can be built on their host platforms:

```sh
vp run dist:desktop:dmg    # macOS
vp run dist:desktop:linux  # Linux AppImage
vp run dist:desktop:win    # Windows installer
```

Artifacts are written to `release/`. Platform prerequisites and additional architectures are documented in the [development runbook](https://github.com/KimDaeHyun00/stego/blob/main/docs/operations/00_development.md#desktop-artifacts).

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Sharing & access** to run agents and projects inside WSL (install provider CLIs inside that distro). Stego manages its own server runtime inside WSL automatically.

## Mobile app

There is no Stego App Store or Google Play release yet. The React Native and Nitro mobile clients are source-build development surfaces; see [apps/mobile README](https://github.com/KimDaeHyun00/stego/blob/main/apps/mobile/README.md) and [apps/mobile-nitro README](https://github.com/KimDaeHyun00/stego/blob/main/apps/mobile-nitro/README.md). A mobile client connects to a server on another machine via [remote access](./remote-access.md).

## Providers

Open **Settings → Providers** (web or desktop), select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**.

| Provider         | Install and authenticate                                                                                                                | Guide                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**        | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**       | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**   | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**  | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**     | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**         | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**           | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**    | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**           | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **ACP Registry** | Add GitHub Copilot and other agents in **Settings → Providers → Add provider → Show more**.                                             | [ACP](./providers-acp.md)                 |

- **Binary path**: If a CLI isn't on the server's `PATH` (common with version managers), set **Binary path** in the provider's settings.
- **Updates**: Click **Update now** on outdated provider cards (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during Stego's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
STEGO_CODEX_PROBE_TIMEOUT_MS=60000 STEGO_CLAUDE_PROBE_TIMEOUT_MS=60000 stego serve
```

| Provider     | Environment variable                  |
| ------------ | ------------------------------------- |
| Codex        | `STEGO_CODEX_PROBE_TIMEOUT_MS`        |
| Claude       | `STEGO_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build   | `STEGO_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity  | `STEGO_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro         | `STEGO_KIRO_PROBE_TIMEOUT_MS`         |
| fx           | `STEGO_FX_PROBE_TIMEOUT_MS`           |
| Pi           | `STEGO_PI_PROBE_TIMEOUT_MS`           |
| Muse Code    | `STEGO_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode     | `STEGO_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry | `STEGO_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Next steps

- [User guide index](./README.md): overview of how Stego works.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Updating Stego](./updating.md): keep apps, servers, and providers up to date.
