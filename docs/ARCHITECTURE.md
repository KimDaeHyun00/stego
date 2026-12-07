# Stego architecture

Stego is currently a close fork of the T3 Code monorepo. That is deliberate: the existing WebSocket control plane, event-sourced orchestration, provider adapters, and multi-client contracts are production-tested. Stego's independent architecture lands in phases behind stable contracts rather than as a big-bang rewrite.

## Current monorepo

```text
apps/web       React/Vite control-plane UI
apps/server    Node WebSocket server, orchestration, persistence, provider supervision
apps/desktop   Inherited Electron shell
apps/mobile    Inherited React Native client
packages/      contracts, shared runtime, client runtime, providers, integrations
```

The server wraps official provider CLIs and exposes a typed event stream to clients. `packages/contracts` is the wire boundary. Client state that must be shared across web and mobile belongs in `packages/client-runtime`; app-specific rendering stays in the client.

## Target multi-account pool model

Stego adds a pool layer between user intent and provider process creation. A pool is a set of isolated official CLI profiles for one provider family:

```text
Provider pool
  account profile A
    official CLI config home
    quota windows + cooldown state
    health + recent failure class
  account profile B
    official CLI config home
    quota windows + cooldown state
    health + recent failure class
```

Design constraints:

- Stego does not extract tokens or replicate provider credential storage. Each account remains an official CLI profile with its own isolated home/configuration.
- Pool selection must explain itself: selected account, reason, cooldown state, and next eligible account.
- A provider-specific failure should affect only that account's health, not poison unrelated accounts.
- Long-running threads need affinity. New work can rotate; active work must not silently migrate accounts mid-turn.
- The policy engine must be deterministic and testable separately from process I/O.

## Phase 2 Rust workspace

The planned Cargo workspace is `crates/`:

```text
crates/
  pool-core/       account health, quota windows, cooldowns, selection policies
  process-supervisor/  child process lifecycle and restart classification (planned)
  stego-ipc/       typed boundary between Node/Tauri and Rust services (planned)
```

`pool-core` is the first crate because it is small, pure, and easy to property-test. It should own policy, not provider CLI invocation. The Node server initially calls it through a narrow IPC/FFI boundary; once the boundary is stable, more hot-path orchestration can move into Rust.

## Tauri v2 desktop plan

`apps/desktop-tauri` is planned as the new desktop shell after the Rust boundary exists. The inherited Electron app remains in the tree for compatibility during the transition, but new Stego desktop investment should target Tauri v2.

Target shape:

```text
Tauri v2 shell
  local embedded control-plane server
  Rust pool-core integration
  web UI served from the local server
  OS-native updates and packaging
```

## Compatibility strategy

- Keep `packages/contracts` additive where possible so web, desktop, and mobile clients evolve independently.
- Port upstream fixes while the fork remains structurally close.
- Introduce Stego-specific capabilities behind explicit contract fields rather than implicit provider behavior.
- Preserve the performance rules inherited from upstream: no continuous decorative animation, no unnecessary websocket fanout, no unbounded list rendering work.

## Non-goals for the control plane

- Harvesting, storing, or forwarding provider credentials outside official CLI profiles
- Bypassing provider rate limits or terms of service
- Hiding account selection from the user
- Rewriting stable orchestration code before Rust ownership boundaries are proven
