# Stego architecture

Stego is a local-first control plane for coding-agent work. The inherited TypeScript orchestration stack remains responsible for product behavior, while Rust owns narrow hot paths whose inputs and outputs can be measured. This document describes the architecture as it exists now, not the original phased plan.

## System shape

```mermaid
flowchart LR
  Web["Web client"] --> Server["Node control-plane server"]
  Desktop["Desktop shells<br/>Electron compatibility · Tauri v2 dev"] --> Server
  Mobile["Mobile clients"] --> Server
  Server --> Orchestrator["Event-sourced orchestrator"]
  Orchestrator --> Poold["stego-poold<br/>Rust sidecar"]
  Poold --> Selection["Pool selection<br/>affinity + cooldowns + quota windows"]
  Poold --> Scanner["Parallel transcript scanner"]
  Orchestrator --> Chains["Cross-provider failover chains"]
  Orchestrator --> Providers["Provider CLI instances"]
```

## Control-plane ownership

The Node server is still the system of record. It owns durable state, provider process lifecycle, auth/session authority, and the orchestration event log. Rust services are sidecars, not a second control plane.

`stego-poold` speaks a versioned newline-delimited JSON protocol over stdio. It is intentionally small and deterministic: configure pools and accounts, report usage, report rate limits or success, select an account for a thread, inspect snapshots, export or restore runtime memory, and scan transcript files.

Pool cooldowns and affinity are volatile inside the daemon. The server debounce-persists them to a rehydration file, flushes the cache on shutdown, and restores them after a respawn. A corrupt or missing cache file can cost cooldown memory, but it must not prevent the control plane from starting.

## Account pool request path

1. Settings define provider instances and same-driver pools. Pool configuration is pure intent: member instance ids, strategy, enabled state, automatic failover, sticky-thread behavior, and an optional exhaustion threshold.
2. A user picks a pool in the model picker, or an agent names one as the `poolId` of a delegate's or swarm member's target. The pool id is routing intent, not an executable provider account.
3. At dispatch time, the orchestrator asks the pool service to resolve the pool for that app thread.
4. The Rust engine applies sticky thread affinity first. A thread stays on its existing account while that account remains eligible, preserving prompt-cache locality.
5. If the affinity account is unavailable, the configured policy selects another eligible member. Selection accounts for usage windows, exhaustion threshold, quota/rate-limit/error cooldowns, account enabled state, and priority ordering. Usage only ranks members: one past the threshold still serves when no other member has room, so a pool is exhausted only when every member is cooling down or disabled.
6. The concrete provider instance id is persisted on the thread/run routing state, so later inspection shows which account actually served the work.

Supported strategies are `leastUsed`, `earliestReset`, `roundRobin`, and `priority`. Account selection is explainable through the daemon's selection reason and runtime snapshots rather than hidden inside provider adapters.

## Failure and failover behavior

The server reports each member's account-wide usage windows before every selection and snapshot, so a respawned daemon never works from missing usage. When a turn reports a quota wall or rate limit, the server reports a distinct quota or rpm cooldown for that account. A quota wall that names no reset cools the account for an hour, or until a turn completes there. A successful turn clears error backoff. While every member cools down for more than five minutes, a turn that starts goes to another account with room, unless the user turned that off or a failover chain starts at the pool.

If automatic failover is enabled, usage-limit recovery first tries the current pool again. A compatible same-driver move can restart and resume when the provider continuation identity matches. Otherwise the orchestrator creates a full-context handoff from the visible thread history.

Cross-provider failover chains are ordered settings over pool targets or concrete instances. The first hop is the attachment point: starting there opts the thread into the chain. Later hops are probed only after the current route is exhausted. Chain cursors move forward, repeated targets and loops are skipped, and cross-provider continuation always uses a full-context handoff. That handoff can consume tokens. Failover is therefore explicit product behavior: it is visible in the timeline and represented in the event stream instead of being a silent rewrite. The timeline line gives the reason: how full the account was that the thread left, or that it reached its limit. A pool that will pick another account shows nothing beforehand, because the account is only chosen when the next turn starts.

## Transcript scanning

The pool daemon also exposes transcript scanning. Usage scanning receives a separate daemon process from pool selection because the daemon command loop is sequential: a large scan batch must not block account selection behind it.

The scanner memory-maps plain files where possible, uses byte-level marker search, projects only the provider-selected JSON fields, and parallelizes across independent transcript files while preserving per-file ordering. Conformance is pinned by the fixture corpus in `crates/transcript-corpus`.

Measured results and their caveats live in [../crates/transcript-scan/RESULTS.md](../crates/transcript-scan/RESULTS.md). In the recorded Windows benchmark, eight-way independent-file scanning was about 11x faster than the TypeScript baseline with much lower peak RSS; those are directional measurements from one machine, not universal promises.

## Desktop surfaces

`apps/desktop` remains the compatibility desktop surface. `apps/desktop-tauri` is a deliberately incomplete Tauri v2 shell used to prove the shape of a lightweight future replacement: it starts a server sidecar, waits for readiness, and navigates a WebView to the local client.

The Tauri shell is not presented as production-ready. Packaging, bridge/auth, navigation policy, supervision, updater/signing, process cleanup, pool/resource-monitor bundling, feature parity, and performance comparison remain open replacement criteria. See [../apps/desktop-tauri/README.md](../apps/desktop-tauri/README.md) before changing desktop strategy.

## Remote and multi-client contract

Clients do not need to understand pool policy. They consume typed contracts for provider instances, pools, runtime pool state, model selections, and thread events. Keeping policy behind the server boundary lets web, desktop, mobile, remote clients, MCP surfaces, and scheduled tasks share the same behavior.

Do not bake pool selection into a client-side picker or provider adapter. Client changes should display server-derived state and send user intent; the orchestrator and pool service own routing decisions.

## Boundaries and non-goals

- Stego does not create additional provider entitlement or bypass provider quota rules.
- Pool membership is explicit user configuration over provider instances the user may use.
- The daemon is not a durable database and does not own product state.
- Rust migration is incremental. Do not rewrite stable orchestration code unless the replacement boundary is narrow, observable, and measurably better.
- Provider-specific failure classification stays close to the provider adapter; the pool engine consumes normalized outcomes rather than parsing every provider itself.
- Tauri work must remain honestly labeled until the documented production gaps are closed.
