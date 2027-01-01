# Providers

Provider protocols, account ownership, permissions, and capabilities belong at the
[adapter boundary](../../packages/provider-core/src/server/ProviderAdapter.ts). Orchestration and
clients read declared capabilities, never provider names.

## Identity and integration shape

- **App IDs are primary; provider IDs are refs.** Never match native provider IDs globally without
  provider/session/thread scope, and never let child provider turn completions close a parent run.
- **Route by provider instance, not driver kind.** Session state, catalogs, and credentials belong
  to a provider instance so two accounts on the same driver cannot share mutable state. Strip
  ambient credentials the instance did not configure.
- **Strict ACP compliance for non-first-party agents.** Generic
  [ACP Registry](../user/providers-acp.md) and local ACP commands follow the ACP specification
  strictly—never deviate from the spec or add agent-id checks, vendor extensions, or
  driver-specific workarounds in the shared ACP adapter for non-first-party agents. If an upstream
  ACP agent deviates from or lacks part of the spec, let orchestration degrade through capabilities
  rather than special-casing it here. Dedicated ACP flavors (over `packages/provider-acp`) are
  reserved for first-party drivers that need behavior outside the ACP spec; native
  `ProviderAdapterV2` adapters are only for non-ACP protocols.
- **Package boundaries.** Providers live in `packages/provider-<name>` (see
  [Pi](../../packages/provider-pi) as reference). Server code imports only
  `@stego-dev/provider-core/server/*`, contracts, and shared, reaching host capabilities through
  `ProviderHost` rather than `apps/server`. Client definitions (`./client`) must stay browser- and
  React Native-safe.

## Choose the integration shape

The generic ACP integration excludes per-agent branches, private vendor RPC or HTTP calls, and
readers for a vendor CLI's credentials or history. A dedicated driver requires a maintainer's
explicit decision to own that integration. Existing exceptions establish no precedent.

Decline workarounds for agents that violate the ACP spec and ask the author to file an issue with
the agent's maintainer, including a minimal protocol transcript and the relevant spec section.
Missing portable capabilities belong upstream in ACP. Vendor-neutral primitives, including shared
ACP text generation and user-hosted HTTP quota sources, are welcome.

A misleading permission guarantee in T3 is a T3 bug. Correct the shared behavior so the capability
and permission claims match what the protocol can enforce.

## Honest capabilities and permissions

- **Declare only what the provider actually supports.** Turn off fork, rollback, steering, or
  subagent capabilities the provider lacks so orchestration degrades cleanly (for example, portable
  context handoff for forks). A capability left enabled that fails at runtime is a bug.
- **Never emulate missing permission modes.** Expose only modes the provider enforces natively; do
  not fake a mode by auto-answering approvals in T3. Unoffered stored modes fall back to Supervised.
  Pass native approval and question option IDs through unchanged, and ensure every request can be
  declined.
- **Hide plan mode unless it produces proposed-plan cards.**
- **Startup phases come from real signals.** An adapter reports the step a starting turn is on as
  `startupPhase` on its provider session, and only when the protocol says so: a notification or an
  awaited request with one meaning, never a timer. Clear it the moment the provider can be doing
  something else. Clients show it until the run's first output. A session that serves several
  threads names the one it describes with `startupPhaseThreadId`.
  Before a turn opens, even before the server has the send, clients show "Starting" only when the
  session is not live or reports a phase. A live session with no process reports `launch` while no
  turn is open; an open turn, even one being stopped, would read it as starting.
  Nothing an adapter emits during `openSession` is visible, because the session is not attached yet.
  Turn start republishes `runtime.providerSession`, so a phase that spans it must be on that record.
- **Reject conversation rollback before touching files** when the provider cannot roll back its
  conversation (see [checkpoints](./01_architecture.md#turn-completion-and-checkpoints)).

## Process, setup, and security boundaries

- **Health checks must stay passive.** Background status and model probes must never open a session
  that starts MCP servers, runs hooks, or launches a login flow. Reserve heavier probes for explicit
  refresh or setup.
- **Updates run only through a provably owning installer.** Prove ownership from the resolved
  executable path (or use a self-updater that checks its own install); leave ambiguous, pinned, or
  read-only installs (such as Nix) manual-only.
- **Attachments stay outside the project workspace.** Never copy uploads into the project tree to
  bypass a provider's sandbox or approval rules.
- **T3 MCP tools.** Inject the thread's authenticated MCP server so agents can reach T3 tools, and
  keep turns working if that server is unreachable.

## Model manifest

The bundled [`model-manifest.json`](../../apps/server/src/provider/model-manifest.json) enables
offline startup while remote fetches from `main` update metadata between releases. A bundled
manifest outranks the cached remote copy by `updatedAt`, so **bump `updatedAt` on every edit**.
Declare broken-version minimums in the manifest policy rather than as driver constants. Test catalog
and adapter semantics with synthetic model names so adding a model never requires duplicating config
in tests.

## Cross-provider traps and testing

Prove adapter behavior with replay fixtures recorded from the real provider and replayed through the
real orchestrator, adapter, and projections. Hand-written protocol frames guess at wire behavior; use
unit tests for pure logic and failure paths a real provider cannot trigger on demand.

Traps that have broken multiple adapters:

- **Lazy config advertisement.** Providers often advertise options only after a session opens or a
  model runs. Wait for advertisement before applying settings, and skip unoffered stored options
  rather than failing.
- **`"Default"` is a sentinel, not a model ID.** Never send it to a provider; clear or reset the
  session's model selection instead.
- **Early Stop.** Cancelling before the provider registers the prompt can be ignored or strand a
  session. Gate cancellation on the provider's turn-started signal.
- **Work outliving a turn.** Background tasks, subagents, and provider-initiated continuations can
  report after T3's turn settles. Route subagent updates by subagent (not active run), request
  continuations when needed, and report pending background work so idle cleanup does not kill the
  session.
- **Grants for the session.** What the user allowed "for this session" lives in the provider's
  process, which idle cleanup ends after minutes. Keep it in the adapter by native thread, and drop
  it when the thread's permission mode changes.
- **Terminal settlement.** Every terminal path (completion, Stop, provider error, process exit) must
  settle open tool calls, subagents, and pending requests.
- **Usage limits.** Classify quota/rate-limit errors as `usage_limit` (with reset time when
  available) rather than generic failures. Only a run that failed as `usage_limit` goes on with another
  account ([`UsageLimitRecoveryWorker`](../../apps/server/src/orchestration-v2/UsageLimitRecoveryWorker.ts)),
  so a turn that a CLI holds at its limit must end too. Whoever waits for such a run follows the one
  that goes on with it (`UsageLimitRecovery.continuation`), or its work is done twice. Report plan
  windows only for plans with a fixed price: an account without any could bill per use, so only the
  user's own fallback model may be one.
- **Symlinked workspaces.** Test symlinked paths (such as macOS `/tmp`); providers that compare
  canonical paths break if cwd handling disagrees.

## Development guidance

`apps/server/src/developmentGuidance.ts` holds the coding rules that chats, bots and swarm workers share.

- A chat gets them only for a message a person wrote that asks for development work: never for plan
  mode, slash commands, scheduled runs, or questions. Only the current message chooses the advice.
- They travel as inline context, not `appContext`, which adapters label as untrusted app text.
- Skills are named only when the provider snapshot lists them as enabled and agent-invocable.
- Each part goes once per native session and again after ten runs, in case compaction dropped it.
- The playbook (`playbook` setting) is one text for every provider: size the job first, then the order
  for its kind and a check after the last edit. Every session pays for it, so keep it near 2 KB.
  Delegates, bots at work and swarm members that own files get it without the second look and the
  report.
- [`PlaybookFollowUp`](../../apps/server/src/orchestration-v2/PlaybookFollowUp.ts) compares the record
  of a finished request with it and sends the agent back at most once per user message. It reads
  recorded facts and asks no model. A false alarm costs the user a whole turn, so it acts only when
  certain: what it does not know counts as a check.
- `visualChecks` is the only thing that lets this text ask for browser work. The
  `br-guard-unasked-edit-cli-world` eval guards the default.

## Suggested replies

[`SuggestedReplies`](../../apps/server/src/suggestedReply/SuggestedReplies.ts) writes the faint reply in
an empty message box ([user guide](../user/composer.md#suggested-replies)).

- There is one way for every provider, in threads and bot chats: the text generation model reads a short
  excerpt. Codex and Claude can predict a prompt themselves, but that sends the whole conversation to its
  own model, often past the cache, and a bot's chat spans several provider threads. Do not add it back
  beside this one.
- A reply is written when a client asks for the one to an answer it shows, so nothing is spent while
  nobody looks. All clients share it. A failure pauses the writing for ten minutes.
- The server decides whether that answer is still the last one, complete, and without helpers at work.
- `ownMessage.ts` and `ownerTask.ts` tell the user's own words apart. A reply in the voice of a schedule
  or another agent is worse than none.
- No client sends one by itself. It only fills the box.
- [`suggestedReplyText.ts`](../../apps/server/src/suggestedReply/suggestedReplyText.ts) is model-facing
  text. Run [`evals/suggested-replies`](../../evals/suggested-replies/) after a change.
