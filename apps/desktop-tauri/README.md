# Stego Tauri desktop shell (dev foundation)

`apps/desktop-tauri` is a minimal Tauri v2 shell used to evaluate a future Electron replacement. It is **not** a production desktop app and does not replace `apps/desktop` yet.

The shell owns one Stego server sidecar:

1. selects a free loopback port;
2. creates/uses an isolated `STEGO_HOME`;
3. starts `apps/server/src/bin.ts --bootstrap-fd 0` with Node;
4. writes one `DesktopBackendBootstrap` JSON line plus newline to stdin and closes it;
5. mirrors the server's stdout/stderr in the shell console;
6. waits for `/.well-known/t3/environment` to return HTTP 200 (up to 90 seconds);
7. navigates the WebView from a local loading page to `http://127.0.0.1:<port>`;
8. kills and reaps the server when the shell exits. On Windows the server is assigned to a kill-on-close Job Object so a force-closed shell does not intentionally leave it running.

The shell does not inject `desktopBridge`. The web app therefore uses its window-origin target fallback instead of the Electron desktop integration surface.

## Prerequisites

- A source checkout with dependencies already installed.
- A repo-supported Node runtime on `PATH` (or `STEGO_TAURI_NODE`). Source-mode execution relies on Node's native TypeScript support, matching the proven Tauri spike. The repo currently declares Node `26.13.1`; older Node runtimes may work for narrow smoke tests but are not the declared supported configuration.
- A built web client:

```powershell
vp run --filter @stego-dev/web build
```

## Run

```powershell
vp run dev:tauri
```

Equivalent direct command:

```powershell
cargo run --locked --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml
```

Useful checks:

```powershell
vp run check:tauri     # cargo check + clippy -D warnings + fmt --check
vp run build:tauri     # cargo build --locked
```

The Tauri crate is intentionally standalone under `src-tauri/`; it is not part of the `crates/` workspace, whose target directory is reserved for shared/native Rust services. Its lockfile is checked in because this is an executable crate.

## Runtime state and configuration

The default server home is:

```text
%TEMP%\stego-desktop-tauri\dev-<checkout-hash>
```

(on Unix-like systems, the corresponding temporary-directory path). It is stable for a checkout but isolated from `~/.stego` and `~/.stego`. Delete that directory to reset the dev shell's server state.

Environment overrides:

| Variable                   | Meaning                                                       |
| -------------------------- | ------------------------------------------------------------- |
| `STEGO_TAURI_HOME`         | exact isolated server `STEGO_HOME`                            |
| `STEGO_TAURI_NODE`         | Node executable used for the source-tree server               |
| `STEGO_TAURI_REPO_ROOT`    | source checkout root                                          |
| `STEGO_TAURI_SERVER_ENTRY` | server entrypoint (defaults to `apps/server/src/bin.ts`)      |
| `STEGO_TAURI_PROVIDER_CWD` | server/provider working directory (defaults to the repo root) |

The shell strips inherited `STEGO_*` transport/mode/bootstrap variables that would otherwise override the bootstrap envelope, as well as dev Vite URL variables and service-launcher markers. It does not strip `STEGO_POOLD_PATH`. When no override is set, the server can already discover a checked-out `stego-poold` in `crates/target/{debug,release}` through `PooldBinary`; the Tauri shell therefore does not copy or rebuild the daemon.

Non-secret runtime metadata (`tauriPid`, `sidecarPid`, port, paths) is written to `tauri-runtime.json` inside the isolated home for diagnostics. Bootstrap credentials are deliberately not written there.

## Authentication bridge

The shell generates a random per-launch `desktopBootstrapSecret`, derives the current HMAC-SHA256 window token using the same algorithm as `packages/shared/src/desktopBootstrapToken.ts`, and passes both secret and token in the bootstrap envelope. The WebView is then navigated to:

```text
http://127.0.0.1:<port>/#token=<token>
```

The web auth gate consumes that fragment and replaces it with its normal browser-session credential. This is sufficient for the dev foundation, but it is **not** the production desktop bridge:

- the token is briefly present in a navigation URL/WebView history and can appear in platform diagnostics;
- there is no `window.desktopBridge`, so desktop-managed bootstrap refresh, environment IPC, window controls, updater state, shell integration, and other Electron desktop behavior are unavailable;
- there is no custom protocol or preload/IPC boundary mediating navigation and secrets.

## Production gaps

The foundation deliberately leaves these unresolved. They are the replacement criteria, not small polish items:

1. **Server packaging/runtime:** source-tree execution uses system Node plus TypeScript sources and installed dependencies. Production needs a versioned runtime story (packaged server entry, bundled/managed runtime, dependency graph, integrity validation, and update compatibility).
2. **Static client packaging:** source mode expects `apps/web/dist`. Production must version, package, validate, and serve release-matched web assets; server startup currently resolves the static directory once.
3. **Desktop bridge/auth:** implement a real Tauri IPC/preload-compatible bridge rather than fragment-token navigation, including rotating token refresh and the full `DesktopEnvironmentBootstrap` contract expected by the web client.
4. **Protocol/navigation security:** Electron uses `stego://`/`stego-dev://` with navigation policy and CSP. Tauri currently direct-navigates to loopback. Production needs protocol/asset serving, navigation/deny rules, CSP, deep links, and a threat-model review.
5. **Supervision:** the child is killed on shell exit but there is no restart supervisor, exponential backoff, crash-loop handling, or migration-aware readiness budget comparable to Electron's roughly three-minute window.
6. **Port race:** the shell closes an ephemeral listener before the server binds. The server schema intentionally rejects port 0, so either server-side ephemeral ownership or another race-free handoff is needed.
7. **Multi-instance/state ownership:** nothing prevents two shells from using the same override home, and there is no server state-dir ownership UI/recovery flow. Server exit codes 77/78 need product handling.
8. **Posix lifecycle:** kill-on-close Job Objects are Windows-only. macOS/Linux need process-group/session design, descendant reaping, signal behavior, and orphan verification.
9. **Descendant cleanup:** Job Objects cover direct server descendants best on Windows but do not constitute a complete cross-platform provider/process-tree cleanup design.
10. **Pool/resource-monitor packaging:** the dev server discovers `stego-poold` from `crates/target`; production needs platform-specific packaging, signing, update compatibility, and a resource-monitor packaging strategy.
11. **Updater/signing/notarization/WebView2:** no installer, code signing, auto-updater, Windows WebView2 runtime validation, macOS signing/notarization, or Linux packaging exists. `bundle.active` is deliberately false.
12. **Icons/branding:** checked-in icons are generated from `assets/brand/logo-icon.svg` for dev. Production needs a maintained cross-platform generation pipeline, including `.icns`, installer artwork, and trademark review.
13. **Desktop feature parity:** no desktop menus, window state persistence, single-instance behavior, tray, notifications, share/pairing flows, Tailscale/LAN exposure controls, CLI/update integration, terminal/browser fds, resource monitor path, or observability bootstrap options.
14. **Performance:** no startup, memory, WebView2, or shutdown benchmark comparison against Electron.
15. **Compatibility hardening:** unicode paths are exercised by this checkout, but long paths, antivirus interference, offline/slow migrations, corporate proxies, WSL, remote desktop, and multiple monitor/DPI configurations need explicit test coverage.

These gaps should be closed or explicitly rejected before calling Tauri an Electron replacement.
