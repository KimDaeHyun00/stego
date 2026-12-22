//! Concurrent cored kernel: stdin reader / pool actor / scan scheduler / usage actor /
//! stdout writer.
//!
//! Replaces the retired sequential command loop. The architecture follows
//! `crates-scratch/m4-exodus-design/SPEC.md` §4.2:
//!
//! ```text
//! stdin reader thread
//!   └─ NDJSON command frame parse
//!       ├─ pool service actor mpsc          (pool ordering preserved)
//!       ├─ usage service actor mpsc         (sole owner of scan-cache/SQLite writes)
//!       ├─ scan scheduler                   (FIFO worker; rayon parallelism inside a scan)
//!       └─ stdout writer thread             (single writer, one NDJSON line per response)
//! ```
//!
//! Invariants:
//! - every response is correlated by request `id`; response order is not guaranteed (the
//!   TypeScript client already keys its pending map by id);
//! - pool commands execute in FIFO order on a single actor;
//! - the usage actor is the only owner of scan-cache state and SQLite writes;
//! - the stdout writer is the only stdout writer, and each response is one complete NDJSON line.

use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::engine::PoolEngine;
use crate::legacy_import::import_legacy_cache;
use crate::scan::{ScanBatchEntry, ScanDocument, ScanOptions, ScanResponseMode};
use crate::types::*;
use crate::usage_aggregate::{
    AggregateFile, AggregateRecord, AggregateSource, FileRollup, UsageAggregateInput,
    aggregate_sources, build_file_rollup, resolve_model_aliases,
};
use crate::usage_ingest::{
    ReconcileMode, UsageIngestion, UsagePrepareOptions, UsageSourceManifestEntry,
    file_parent_within, file_usage_data, fingerprint_hash,
};
use crate::usage_payload::decode_compact_row;
use crate::usage_pricing::{
    RateTable, create_override_rate_table, is_unlisted_model, parse_rate_table,
};
use crate::usage_store::{
    FileMutation, MutationBatch, STORE_SCHEMA_VERSION, SourceMutation, UsageStore,
};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use transcript_scan::Provider;

const PROTOCOL_VERSION: u32 = 1;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Slice 1 adds grok/pi/muse to the portable transcript-scan engine, but the daemon scan wire is
// not part of that slice. Keep this separate wire enum so an internal Provider enum extension
// cannot accidentally widen the production daemon contract.
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ScanWireProvider {
    Claude,
    Codex,
}

impl From<ScanWireProvider> for Provider {
    fn from(provider: ScanWireProvider) -> Self {
        match provider {
            ScanWireProvider::Claude => Provider::Claude,
            ScanWireProvider::Codex => Provider::Codex,
        }
    }
}

/// Process-plane output lanes. stdout carries reduced bytes and lifecycle
/// events that must stay behind those bytes; stderr is a separate lane because
/// its ordering contract is independent and it must not be credit-blocked.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(crate) enum WriteLane {
    ProvStdout,
    ProvStderr,
}

/// One frame handed to the single stdout writer. Control frames keep their
/// global FIFO order. Session lanes keep FIFO order only within one lane; the
/// writer round-robins lanes so one hot or stalled session cannot monopolize
/// the wire for other sessions.
#[derive(Debug)]
pub(crate) enum WriteMessage {
    Control(String),
    Session {
        session_id: String,
        lane: WriteLane,
        line: String,
    },
}

/// Small cloneable façade over the writer channel. `send` is deliberately the
/// control-plane spelling so the pre-existing producers keep their FIFO
/// behavior; session data planes opt into lane scheduling explicitly.
#[derive(Clone)]
pub(crate) struct WriteSink {
    tx: crossbeam_channel::Sender<WriteMessage>,
}

impl WriteSink {
    pub(crate) fn new(tx: crossbeam_channel::Sender<WriteMessage>) -> Self {
        Self { tx }
    }

    pub(crate) fn send(
        &self,
        line: String,
    ) -> Result<(), crossbeam_channel::SendError<WriteMessage>> {
        self.tx.send(WriteMessage::Control(line))
    }

    pub(crate) fn send_lane(
        &self,
        lane: WriteLane,
        session_id: &str,
        line: String,
    ) -> Result<(), crossbeam_channel::SendError<WriteMessage>> {
        self.tx.send(WriteMessage::Session {
            session_id: session_id.to_owned(),
            lane,
            line,
        })
    }
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Command {
    Hello {
        id: u64,
    },
    Configure {
        id: u64,
        #[serde(default)]
        pools: Vec<Pool>,
        #[serde(default)]
        accounts: Vec<Account>,
    },
    UpsertAccount {
        id: u64,
        account: Account,
    },
    RemoveAccount {
        id: u64,
        account_id: AccountId,
    },
    ReportUsage {
        id: u64,
        snapshot: UsageSnapshot,
    },
    ReportRateLimited {
        id: u64,
        account_id: AccountId,
        kind: CooldownKind,
        #[serde(default)]
        until_ms: Option<u64>,
    },
    ReportSuccess {
        id: u64,
        account_id: AccountId,
    },
    Select {
        id: u64,
        pool_id: PoolId,
        thread_id: ThreadId,
        #[serde(default)]
        model: Option<String>,
    },
    AcquireTurn {
        id: u64,
        account_id: AccountId,
        thread_id: ThreadId,
    },
    ReleaseTurn {
        id: u64,
        thread_id: ThreadId,
    },
    ReleaseAffinity {
        id: u64,
        thread_id: ThreadId,
    },
    Snapshot {
        id: u64,
        pool_id: PoolId,
    },
    SnapshotAll {
        id: u64,
    },
    RestoreState {
        id: u64,
        #[serde(default)]
        cooldowns: Vec<CooldownEntry>,
        #[serde(default)]
        affinity: Vec<AffinityWireEntry>,
    },
    ExportState {
        id: u64,
    },
    ScanFile {
        id: u64,
        path: String,
        provider: ScanWireProvider,
        #[serde(default)]
        response_mode: ScanResponseMode,
        #[serde(default)]
        include_scan_cache: bool,
    },
    ScanBatch {
        id: u64,
        paths: Vec<String>,
        provider: ScanWireProvider,
        #[serde(default)]
        parallelism: Option<usize>,
        #[serde(default)]
        response_mode: ScanResponseMode,
        #[serde(default)]
        include_scan_cache: bool,
    },
    UsageOpen {
        id: u64,
        state_dir: String,
        #[serde(default)]
        legacy_cache_dir: Option<String>,
    },
    UsageFlush {
        id: u64,
    },
    UsageSetRates {
        id: u64,
        rates_version: String,
        #[serde(default)]
        fetched_at_ms: f64,
        document_json: String,
    },
    UsageSummarize {
        id: u64,
        scan_generation: u64,
        input: Value,
        #[serde(default)]
        pricing: Value,
        #[serde(default)]
        external_sources: Vec<Value>,
        #[serde(default)]
        service_tier_corrections: Vec<Value>,
    },
    UsageConfigureSources {
        id: u64,
        manifest_revision: String,
        sources: Vec<UsageSourceManifestEntry>,
        #[serde(default)]
        watch_debounce_ms: Option<u64>,
    },
    UsagePrepare {
        id: u64,
        manifest_revision: String,
        window_start_ms: f64,
        #[serde(default)]
        window_end_ms: f64,
        #[serde(default)]
        strict_window_min_ms: f64,
        #[serde(default)]
        strict_window_max_ms: f64,
        #[serde(default)]
        retention_cutoff_ms: f64,
        #[serde(default)]
        max_stale_ms: Option<f64>,
        #[serde(default)]
        reconcile: Option<ReconcileMode>,
        #[serde(default)]
        pricing: Value,
    },
    UsageSubscribe {
        id: u64,
        topics: Vec<String>,
    },
    UsageUnsubscribe {
        #[serde(default)]
        id: Option<u64>,
        subscription_id: u64,
    },
    UsageIngestionFingerprint {
        id: u64,
    },
    ProvOpen {
        id: u64,
        session_id: String,
        provider: String,
        /// Provider-specific data-plane mode. Claude stream-json currently accepts
        /// only "reducer"; absent keeps the M5 provider-default behavior.
        #[serde(default)]
        mode: Option<String>,
        #[serde(default)]
        config: ProvConfigWire,
    },
    ProvInBytes {
        session_id: String,
        seq: u64,
        /// base64-encoded stdout bytes (NDJSON channel — see M5 SPEC §10.1 decision).
        bytes: String,
    },
    ProvInEof {
        session_id: String,
    },
    ProvClose {
        id: u64,
        session_id: String,
    },
    // -----------------------------------------------------------------------
    // Process plane (M6-S5): the daemon owns spawned provider children.
    // provSpawn is id-correlated; the byte/control plane below is
    // fire-and-forget exactly like provInBytes/provInEof.
    // -----------------------------------------------------------------------
    ProvSpawn {
        id: u64,
        session_id: String,
        /// Provider protocol implemented by the child. Absent preserves the M6
        /// legacy meaning (Claude stream-json reducer) for older clients.
        #[serde(default)]
        provider: Option<String>,
        /// Provider-specific data-plane mode. Claude accepts "reducer"; codex
        /// accepts "semantic". Absent selects the provider default.
        #[serde(default)]
        mode: Option<String>,
        /// Node shell:true parity. When true argv must contain exactly one
        /// already-composed command line (the TypeScript resolver's shell form).
        #[serde(default)]
        shell: Option<bool>,
        /// argv[0] is the program; the rest are arguments. Rust std quoting
        /// rules apply on Windows, matching what Node would have spawned.
        argv: Vec<String>,
        /// Node spawn parity: a supplied environment fully REPLACES the
        /// inherited one; absent inherits the daemon environment.
        #[serde(default)]
        env: Option<std::collections::BTreeMap<String, String>>,
        #[serde(default)]
        cwd: Option<String>,
        #[serde(default)]
        config: ProvConfigWire,
        /// Initial decoded wire-byte output window for this process session.
        /// Absent uses the daemon default; zero is valid only for tests or
        /// clients that explicitly grant credit before output can arrive.
        #[serde(default)]
        initial_output_credit_bytes: Option<u64>,
    },
    ProvStdin {
        session_id: String,
        seq: u64,
        /// base64-encoded stdin bytes for the child.
        bytes: String,
    },
    ProvStdinClose {
        session_id: String,
    },
    ProvKill {
        session_id: String,
        /// Node-style signal name ("SIGTERM", "SIGKILL", ...). Windows treats
        /// every signal as terminate. Default: SIGTERM.
        #[serde(default)]
        signal: Option<String>,
    },
    ProvTerminate {
        session_id: String,
        /// Optional correlation id; when present a provTerminated response
        /// confirms the teardown.
        #[serde(default)]
        id: Option<u64>,
    },
    /// Additional decoded wire-byte output credit for a process-plane session.
    /// Fire-and-forget; late credits for an already removed session are ignored
    /// because teardown races consumer drain by design.
    ProvCredit {
        session_id: String,
        bytes: u64,
    },
    /// Process-plane reducer/backpressure statistics. `sessionId` filters the
    /// active-session rows; the aggregate always covers the daemon lifetime.
    ProvStats {
        id: u64,
        #[serde(default)]
        session_id: Option<String>,
    },
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct ProvConfigWire {
    pub flush_interval_ms: Option<f64>,
    pub max_message_bytes: Option<u64>,
    pub batch_byte_cap: Option<usize>,
    pub batch_event_cap: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CooldownEntry {
    pub account_id: AccountId,
    pub kind: CooldownKind,
    pub until_ms: u64,
    #[serde(default)]
    pub error_count: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AffinityWireEntry {
    pub thread_id: ThreadId,
    pub account_id: AccountId,
    #[serde(default)]
    pub last_used_at_ms: u64,
}

/// Counters measured by one process-plane session. Byte counters are decoded
/// wire bytes: input is raw child stdout fed to the reducer, output is the
/// reduced byte stream admitted through the credit gate.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProvProcessStatsWire {
    pub reducer_input_bytes: u64,
    pub reducer_output_bytes: u64,
    pub credit_stall_count: u64,
    pub credit_stall_ms: f64,
    pub credit_stalled: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProvProcessSessionStatsWire {
    pub session_id: String,
    pub pid: u32,
    pub stats: ProvProcessStatsWire,
}

/// Daemon-lifetime process-plane totals. Byte/stall fields include completed
/// sessions plus currently active sessions at query time. Kill/terminate counts
/// are request counts, not proof of the child's final exit status.
#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProvProcessAggregateStatsWire {
    pub sessions_spawned: u64,
    pub sessions_spawn_failed: u64,
    pub sessions_completed: u64,
    pub sessions_terminated: u64,
    pub sessions_kill_requested: u64,
    pub sessions_active: u64,
    pub reducer_input_bytes: u64,
    pub reducer_output_bytes: u64,
    pub credit_stall_count: u64,
    pub credit_stall_ms: f64,
}

// Responses are serialized immediately after construction; enum size is not a hot-path cost here.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Response {
    Hello {
        id: u64,
        protocol_version: u32,
        capabilities: Vec<&'static str>,
    },
    Ok {
        id: u64,
    },
    Selected {
        id: u64,
        selection: Selection,
    },
    Exhausted {
        id: u64,
        pool_id: PoolId,
        thread_id: ThreadId,
        next_available_at_ms: Option<u64>,
    },
    State {
        id: u64,
        snapshot: PoolStateSnapshot,
    },
    StateAll {
        id: u64,
        snapshots: Vec<PoolStateSnapshot>,
    },
    ExportedState {
        id: u64,
        cooldowns: Vec<CooldownEntry>,
        affinity: Vec<AffinityWireEntry>,
    },
    ScanFileResult {
        id: u64,
        scan: ScanDocument,
    },
    ScanBatchResult {
        id: u64,
        results: Vec<ScanBatchEntry>,
        total_bytes: u64,
        wall_ms: f64,
        scan_ms: f64,
        serialization_ms: f64,
        parallelism: usize,
        scanned_files: usize,
        failed_files: usize,
    },
    UsageOpened {
        id: u64,
        store_version: u32,
        imported_legacy_cache: bool,
        scan_generation: u64,
        persisted_scan_generation: u64,
    },
    UsageFlushed {
        id: u64,
        scan_generation: u64,
        persisted_scan_generation: u64,
        cache_dirty: bool,
    },
    UsageRatesUpdated {
        id: u64,
        accepted: bool,
        model_count: usize,
    },
    UsageSummaryResult {
        id: u64,
        scan_generation: u64,
        buckets: Vec<Value>,
        sources: Vec<Value>,
        read_at_ms: f64,
        effective_scanned_at_ms: f64,
        from_memory: bool,
        ingest_duration_ms: f64,
        materialize_duration_ms: f64,
        aggregation_duration_ms: f64,
        cache_dirty: bool,
        provisional: bool,
        duplicates_dropped: usize,
        out_of_window: usize,
    },
    UsageSourcesConfigured {
        id: u64,
        scan_generation: u64,
        watching_sources: usize,
    },
    UsagePrepared {
        id: u64,
        scan_generation: u64,
        reconciled: bool,
        from_memory: bool,
        reused_transcript_scan_at_ms: Option<f64>,
        unlisted_rate_models: Vec<String>,
        unresolved_service_tier_records: Vec<Value>,
        source_diagnostics: Vec<Value>,
        prepare_duration_ms: f64,
    },
    UsageSubscribed {
        id: u64,
        subscription_id: u64,
    },
    UsageUnsubscribed {
        id: u64,
    },
    UsageEvent {
        subscription_id: u64,
        event: Value,
    },
    UsageIngestionFingerprint {
        id: u64,
        fingerprint: Value,
        hash: String,
        scan_generation: u64,
        persisted_scan_generation: Option<u64>,
    },
    ProvOpened {
        id: u64,
    },
    ProvClosed {
        id: u64,
    },
    ProvSpawned {
        id: u64,
        session_id: String,
        pid: u32,
        /// Whether the child is inside the daemon's process-tree protection
        /// (Windows job object). False means daemon death can orphan the tree.
        job_protected: bool,
    },
    ProvTerminated {
        id: u64,
        session_id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        stats: Option<ProvProcessStatsWire>,
    },
    ProvStats {
        id: u64,
        aggregate: ProvProcessAggregateStatsWire,
        sessions: Vec<ProvProcessSessionStatsWire>,
    },
    Error {
        id: u64,
        message: String,
    },
}

fn handle_pool_command(engine: &mut PoolEngine, command: Command) -> Response {
    match command {
        Command::Configure {
            id,
            pools,
            accounts,
        } => {
            engine.configure(pools, accounts);
            Response::Ok { id }
        }
        Command::UpsertAccount { id, account } => {
            engine.upsert_account(account);
            Response::Ok { id }
        }
        Command::RemoveAccount { id, account_id } => {
            engine.remove_account(&account_id);
            Response::Ok { id }
        }
        Command::ReportUsage { id, snapshot } => {
            engine.report_usage(snapshot);
            Response::Ok { id }
        }
        Command::ReportRateLimited {
            id,
            account_id,
            kind,
            until_ms,
        } => {
            engine.report_rate_limited(&account_id, kind, until_ms, now_ms());
            Response::Ok { id }
        }
        Command::ReportSuccess { id, account_id } => {
            engine.report_success(&account_id);
            Response::Ok { id }
        }
        Command::Select {
            id,
            pool_id,
            thread_id,
            model,
        } => match engine.select_with_model(&pool_id, &thread_id, model.as_deref(), now_ms()) {
            Ok(selection) => Response::Selected { id, selection },
            Err(crate::engine::SelectError::Exhausted(x)) => Response::Exhausted {
                id,
                pool_id: x.pool_id,
                thread_id: x.thread_id,
                next_available_at_ms: x.next_available_at_ms,
            },
            Err(crate::engine::SelectError::UnknownPool(p)) => Response::Error {
                id,
                message: format!("unknown pool: {p}"),
            },
        },
        Command::AcquireTurn {
            id,
            account_id,
            thread_id,
        } => {
            engine.acquire_turn(&account_id, &thread_id, now_ms());
            Response::Ok { id }
        }
        Command::ReleaseTurn { id, thread_id } => {
            engine.release_turn(&thread_id);
            Response::Ok { id }
        }
        Command::ReleaseAffinity { id, thread_id } => {
            engine.release_affinity(&thread_id);
            Response::Ok { id }
        }
        Command::Snapshot { id, pool_id } => match engine.snapshot(&pool_id, now_ms()) {
            Some(snapshot) => Response::State { id, snapshot },
            None => Response::Error {
                id,
                message: format!("unknown pool: {pool_id}"),
            },
        },
        Command::SnapshotAll { id } => {
            let now = now_ms();
            let snapshots: Vec<PoolStateSnapshot> = engine
                .pool_ids()
                .filter_map(|pid| engine.snapshot(pid, now))
                .collect();
            Response::StateAll { id, snapshots }
        }
        Command::RestoreState {
            id,
            cooldowns,
            affinity,
        } => {
            engine.restore_state(
                cooldowns
                    .into_iter()
                    .map(|e| {
                        (
                            e.account_id,
                            Cooldown {
                                kind: e.kind,
                                until_ms: e.until_ms,
                                error_count: e.error_count,
                            },
                        )
                    })
                    .collect(),
                affinity
                    .into_iter()
                    .map(|e| (e.thread_id, e.account_id, e.last_used_at_ms))
                    .collect(),
            );
            Response::Ok { id }
        }
        Command::ExportState { id } => {
            let (cooldowns, affinity) = engine.export_state();
            Response::ExportedState {
                id,
                cooldowns: cooldowns
                    .into_iter()
                    .map(|(account_id, c)| CooldownEntry {
                        account_id,
                        kind: c.kind,
                        until_ms: c.until_ms,
                        error_count: c.error_count,
                    })
                    .collect(),
                affinity: affinity
                    .into_iter()
                    .map(
                        |(thread_id, account_id, last_used_at_ms)| AffinityWireEntry {
                            thread_id,
                            account_id,
                            last_used_at_ms,
                        },
                    )
                    .collect(),
            }
        }
        other => Response::Error {
            id: command_id(&other),
            message: "command is not a pool command".to_owned(),
        },
    }
}

fn command_id(command: &Command) -> u64 {
    if let Command::UsageUnsubscribe { id, .. } = command {
        return id.unwrap_or(0);
    }
    match command {
        Command::Hello { id }
        | Command::Configure { id, .. }
        | Command::UpsertAccount { id, .. }
        | Command::RemoveAccount { id, .. }
        | Command::ReportUsage { id, .. }
        | Command::ReportRateLimited { id, .. }
        | Command::ReportSuccess { id, .. }
        | Command::Select { id, .. }
        | Command::AcquireTurn { id, .. }
        | Command::ReleaseTurn { id, .. }
        | Command::ReleaseAffinity { id, .. }
        | Command::Snapshot { id, .. }
        | Command::SnapshotAll { id }
        | Command::RestoreState { id, .. }
        | Command::ExportState { id }
        | Command::ScanFile { id, .. }
        | Command::ScanBatch { id, .. }
        | Command::UsageOpen { id, .. }
        | Command::UsageFlush { id }
        | Command::UsageSetRates { id, .. }
        | Command::UsageSummarize { id, .. }
        | Command::UsageConfigureSources { id, .. }
        | Command::UsagePrepare { id, .. }
        | Command::UsageSubscribe { id, .. }
        | Command::UsageIngestionFingerprint { id } => *id,
        Command::UsageUnsubscribe { .. } => unreachable!("usageUnsubscribe handled above"),
        Command::ProvOpen { id, .. } | Command::ProvClose { id, .. } => *id,
        Command::ProvInBytes { .. } | Command::ProvInEof { .. } => 0,
        Command::ProvSpawn { id, .. } | Command::ProvStats { id, .. } => *id,
        Command::ProvTerminate { id, .. } => id.unwrap_or(0),
        Command::ProvStdin { .. }
        | Command::ProvStdinClose { .. }
        | Command::ProvKill { .. }
        | Command::ProvCredit { .. } => 0,
    }
}

fn handle_scan_command(command: Command) -> Response {
    match command {
        Command::ScanFile {
            id,
            path,
            provider,
            response_mode,
            include_scan_cache,
        } => {
            let options = ScanOptions {
                response_mode,
                include_scan_cache,
            };
            match crate::scan::scan_path(&path, provider.into(), options) {
                Ok(scan) => Response::ScanFileResult { id, scan },
                Err(error) => Response::Error {
                    id,
                    message: format!("{path}: {error}"),
                },
            }
        }
        Command::ScanBatch {
            id,
            paths,
            provider,
            parallelism,
            response_mode,
            include_scan_cache,
        } => {
            let options = ScanOptions {
                response_mode,
                include_scan_cache,
            };
            match crate::scan::scan_batch(&paths, provider.into(), parallelism, options) {
                Ok(outcome) => Response::ScanBatchResult {
                    id,
                    results: outcome.results,
                    total_bytes: outcome.total_bytes,
                    wall_ms: outcome.wall_ms,
                    scan_ms: outcome.scan_ms,
                    serialization_ms: outcome.serialization_ms,
                    parallelism: outcome.parallelism,
                    scanned_files: outcome.scanned_files,
                    failed_files: outcome.failed_files,
                },
                Err(message) => Response::Error { id, message },
            }
        }
        other => Response::Error {
            id: command_id(&other),
            message: "command is not a scan command".to_owned(),
        },
    }
}

/// The usage actor: sole owner of scan-cache memory, filesystem watching, and SQLite writes.
/// Commands may block this actor while a source is scanned; that ordering is intentional because
/// the cache is a single-writer data structure and query-time reconciliation is the correctness
/// backstop for every watcher event.
struct UsageActor {
    store: Option<UsageStore>,
    scan_generation: u64,
    ingestion: UsageIngestion,
    watch_tx: crossbeam_channel::Sender<WatchMessage>,
    watch_rx: crossbeam_channel::Receiver<WatchMessage>,
    watchers: std::collections::HashMap<String, RecommendedWatcher>,
    dirty_watch_sources: std::collections::HashSet<String>,
    watch_deadline: Option<Instant>,
    watch_debounce: Duration,
    cache_dirty: bool,
    first_cache_dirty_at: Option<Instant>,
    flush_deadline: Option<Instant>,
    subscriptions: Vec<UsageSubscription>,
    last_window_start_ms: f64,
    last_retention_cutoff_ms: f64,
    rates_version: Option<String>,
    rates_fetched_at_ms: f64,
    rate_table: RateTable,
    last_prepare: Option<PreparedSnapshot>,
    /// Per-file pre-aggregated rollups keyed by path, validated by ingestion content serial.
    /// Mirrors the TypeScript `fileRollupCache`: distinct-window queries then cost
    /// bucket-merges instead of re-pricing every row.
    rollup_cache: std::collections::HashMap<String, FileRollupEntry>,
    /// Per-file eligibility facts keyed by path, validated by ingestion content serial.
    analysis_cache: std::collections::HashMap<String, (u64, FileAnalysis)>,
    /// Sessions appearing in two or more distinct codex ingestion files. Conservative superset
    /// of the per-query shared-session set (it includes files outside the aggregate input);
    /// rolling up a file absent from it is always exact.
    shared_sessions_memo: Option<(u64, std::collections::HashSet<String>)>,
}

struct FileRollupEntry {
    serial: u64,
    contexts: std::collections::HashMap<String, std::sync::Arc<FileRollup>>,
    context_order: Vec<String>,
}

struct FileAnalysis {
    has_internal_duplicate_key: bool,
    unique_dedupe_keys: Vec<String>,
    session_ids: std::collections::HashSet<String>,
}

const FILE_ROLLUP_CONTEXT_LIMIT: usize = 2;

fn analyze_file(entry: &crate::usage_ingest::CachedFile) -> FileAnalysis {
    let mut keys = std::collections::HashSet::new();
    let mut duplicates = false;
    let mut sessions = std::collections::HashSet::new();
    for record in entry.records.iter().chain(entry.tail_records.iter()) {
        if let Some(key) = &record.dedupe_key
            && !keys.insert(key.clone())
        {
            duplicates = true;
        }
        if !record.session_id.is_empty() {
            sessions.insert(record.session_id.clone());
        }
    }
    FileAnalysis {
        has_internal_duplicate_key: duplicates,
        unique_dedupe_keys: keys.into_iter().collect(),
        session_ids: sessions,
    }
}

struct UsageSubscription {
    id: u64,
    topics: Vec<String>,
}

enum WatchMessage {
    Event(String),
    Failed(String, String),
}

#[derive(Clone)]
struct PreparedSnapshot {
    scan_generation: u64,
    sources: Vec<crate::usage_ingest::ScannedSource>,
    window_start_ms: f64,
    retention_cutoff_ms: f64,
    from_memory: bool,
    effective_scanned_at_ms: f64,
    ingest_duration_ms: f64,
}

fn unix_now_ms_kernel() -> f64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs_f64() * 1000.0)
        .unwrap_or(0.0)
}

impl UsageActor {
    fn new() -> Self {
        let (watch_tx, watch_rx) = crossbeam_channel::unbounded();
        UsageActor {
            store: None,
            scan_generation: 0,
            ingestion: UsageIngestion::new(0),
            watch_tx,
            watch_rx,
            watchers: std::collections::HashMap::new(),
            dirty_watch_sources: std::collections::HashSet::new(),
            watch_deadline: None,
            watch_debounce: Duration::from_millis(150),
            cache_dirty: false,
            first_cache_dirty_at: None,
            flush_deadline: None,
            subscriptions: Vec::new(),
            last_window_start_ms: 0.0,
            last_retention_cutoff_ms: 0.0,
            rates_version: None,
            rates_fetched_at_ms: 0.0,
            rate_table: RateTable::default(),
            last_prepare: None,
            rollup_cache: std::collections::HashMap::new(),
            analysis_cache: std::collections::HashMap::new(),
            shared_sessions_memo: None,
        }
    }

    fn handle(&mut self, command: Command) -> Option<Response> {
        let response = match command {
            Command::UsageOpen {
                id,
                state_dir,
                legacy_cache_dir,
            } => self.open(id, &state_dir, legacy_cache_dir.as_deref()),
            Command::UsageFlush { id } => self.flush(id),
            Command::UsageConfigureSources {
                id,
                manifest_revision,
                sources,
                watch_debounce_ms,
            } => self.configure_sources(id, manifest_revision, sources, watch_debounce_ms),
            Command::UsagePrepare {
                id,
                manifest_revision,
                window_start_ms,
                window_end_ms,
                strict_window_min_ms: _strict_window_min_ms,
                strict_window_max_ms: _strict_window_max_ms,
                retention_cutoff_ms,
                max_stale_ms,
                reconcile,
                pricing,
            } => self.prepare(
                id,
                UsagePrepareOptions {
                    manifest_revision,
                    window_start_ms,
                    window_end_ms,
                    retention_cutoff_ms,
                    max_stale_ms,
                    reconcile: reconcile.unwrap_or(ReconcileMode::Required),
                },
                &pricing,
            ),
            Command::UsageSubscribe { id, topics } => self.subscribe(id, topics),
            Command::UsageUnsubscribe {
                id,
                subscription_id,
            } => {
                self.subscriptions.retain(|sub| sub.id != subscription_id);
                return id.map(|id| Response::UsageUnsubscribed { id });
            }
            Command::UsageIngestionFingerprint { id } => self.ingestion_fingerprint(id),
            Command::UsageSetRates {
                id,
                rates_version,
                fetched_at_ms,
                document_json,
            } => self.set_rates(id, rates_version, fetched_at_ms, document_json),
            Command::UsageSummarize {
                id,
                scan_generation,
                input,
                pricing,
                external_sources,
                service_tier_corrections,
            } => self.summarize(
                id,
                scan_generation,
                input,
                pricing,
                external_sources,
                service_tier_corrections,
            ),
            other => Response::Error {
                id: command_id(&other),
                message: "command is not a usage command".to_owned(),
            },
        };
        Some(response)
    }

    fn open(&mut self, id: u64, state_dir: &str, legacy_cache_dir: Option<&str>) -> Response {
        // A repeated usageOpen replaces the store (rehydrate after respawn semantics); dropping
        // the previous store closes its SQLite handle before the new one opens.
        self.store = None;
        self.watchers.clear();
        self.dirty_watch_sources.clear();
        self.cache_dirty = false;
        self.first_cache_dirty_at = None;
        self.flush_deadline = None;
        let state_path = std::path::PathBuf::from(state_dir);
        let (mut store, meta) = match UsageStore::open(&state_path) {
            Ok(outcome) => outcome,
            Err(error) => {
                return Response::Error {
                    id,
                    message: format!("failed to open usage scan cache store: {error}"),
                };
            }
        };
        let mut scan_generation = meta.persisted_scan_generation;
        let mut imported = false;
        if !meta.legacy_import_complete {
            let legacy_dir = legacy_cache_dir
                .map(std::path::PathBuf::from)
                .unwrap_or_else(|| state_path.clone());
            let import_generation = scan_generation + 1;
            match import_legacy_cache(&mut store, &legacy_dir, import_generation) {
                Ok(outcome) => {
                    imported = outcome.imported;
                    scan_generation = import_generation;
                }
                Err(error) => {
                    // Never serve a partially imported cache. The transaction itself rolled back,
                    // but the file is quarantined so the next open starts from a clean image and
                    // the TypeScript fallback can still read the legacy JSON.
                    drop(store);
                    quarantine_store_image(&state_path);
                    return Response::Error {
                        id,
                        message: format!("legacy scan cache import failed: {error}"),
                    };
                }
            }
        }

        let snapshot = store
            .read_all_files()
            .and_then(|files| store.read_all_sources().map(|sources| (files, sources)));
        let (files, sources) = match snapshot {
            Ok(snapshot) => snapshot,
            Err(error) => {
                drop(store);
                quarantine_store_image(&state_path);
                return Response::Error {
                    id,
                    message: format!("failed to load usage scan cache snapshot: {error}"),
                };
            }
        };
        self.ingestion = UsageIngestion::new(scan_generation);
        if let Err(error) = self.ingestion.load_snapshot(files, sources) {
            drop(store);
            quarantine_store_image(&state_path);
            return Response::Error {
                id,
                message: format!("failed to decode usage scan cache snapshot: {error}"),
            };
        }
        self.scan_generation = scan_generation;
        let persisted = store.persisted_scan_generation().unwrap_or(0);
        self.store = Some(store);
        Response::UsageOpened {
            id,
            store_version: STORE_SCHEMA_VERSION as u32,
            imported_legacy_cache: imported,
            scan_generation,
            persisted_scan_generation: persisted,
        }
    }

    fn configure_sources(
        &mut self,
        id: u64,
        manifest_revision: String,
        sources: Vec<UsageSourceManifestEntry>,
        watch_debounce_ms: Option<u64>,
    ) -> Response {
        if self.store.is_none() {
            return Response::Error {
                id,
                message: "usage store is not open".to_owned(),
            };
        }
        if let Some(ms) = watch_debounce_ms {
            self.watch_debounce = Duration::from_millis(ms.clamp(100, 250));
        }
        self.ingestion.configure_sources(manifest_revision, sources);
        self.scan_generation = self.ingestion.scan_generation;
        self.observe_ingestion_dirty();
        self.install_watchers();
        let watching_sources = self
            .ingestion
            .sources
            .iter()
            .filter(|source| source.watching)
            .count();
        Response::UsageSourcesConfigured {
            id,
            scan_generation: self.scan_generation,
            watching_sources,
        }
    }

    fn install_watchers(&mut self) {
        let desired: std::collections::HashSet<String> = self
            .ingestion
            .sources
            .iter()
            .map(|source| source.manifest.source_key.clone())
            .collect();
        self.watchers.retain(|key, _| desired.contains(key));
        for index in 0..self.ingestion.sources.len() {
            let (source_key, dir) = {
                let source = &self.ingestion.sources[index].manifest;
                (source.source_key.clone(), source.dir.clone())
            };
            if self.watchers.contains_key(&source_key) {
                self.ingestion.sources[index].watching = true;
                self.ingestion.sources[index].watch_message = None;
                continue;
            }
            let tx = self.watch_tx.clone();
            let event_key = source_key.clone();
            let created =
                notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
                    let message = match result {
                        Ok(_) => WatchMessage::Event(event_key.clone()),
                        Err(error) => WatchMessage::Failed(event_key.clone(), error.to_string()),
                    };
                    let _ = tx.send(message);
                });
            match created.and_then(|mut watcher| {
                watcher
                    .watch(std::path::Path::new(&dir), RecursiveMode::Recursive)
                    .map(|()| watcher)
            }) {
                Ok(watcher) => {
                    self.watchers.insert(source_key, watcher);
                    self.ingestion.sources[index].watching = true;
                    self.ingestion.sources[index].watch_message = None;
                }
                Err(error) => {
                    self.ingestion.sources[index].watching = false;
                    self.ingestion.sources[index].watch_message = Some(error.to_string());
                }
            }
        }
    }

    fn prepare(&mut self, id: u64, options: UsagePrepareOptions, pricing: &Value) -> Response {
        if self.store.is_none() {
            return Response::Error {
                id,
                message: "usage store is not open".to_owned(),
            };
        }
        self.last_window_start_ms = options.window_start_ms;
        self.last_retention_cutoff_ms = options.retention_cutoff_ms;
        let prepared_at_ms = unix_now_ms_kernel();
        let prepare_started = Instant::now();
        let ingest_started = Instant::now();
        match self.ingestion.prepare(&options) {
            Ok(outcome) => {
                let ingest_duration_ms = ingest_started.elapsed().as_secs_f64() * 1000.0;
                self.scan_generation = outcome.scan_generation;
                self.observe_ingestion_dirty();
                let source_diagnostics = outcome
                    .sources
                    .iter()
                    .map(|source| {
                        let watching = self
                            .ingestion
                            .sources
                            .iter()
                            .find(|state| state.manifest.source_key == source.source_key)
                            .map(|state| state.watching)
                            .unwrap_or(false);
                        json!({
                            "sourceKey": source.source_key,
                            "provider": source.provider.as_str(),
                            "dir": source.dir,
                            "ordinal": source.ordinal,
                            "watching": watching,
                            "files": source.files.as_ref().map(|files| files.len()),
                            "walked": source.walked.as_ref().map(|walked| walked.len()),
                            "status": source.status,
                            "message": source.message,
                            "reused": source.reused,
                        })
                    })
                    .collect();
                let effective_scanned_at_ms = outcome
                    .reused_transcript_scan_at_ms
                    .unwrap_or(prepared_at_ms);
                self.last_prepare = Some(PreparedSnapshot {
                    scan_generation: outcome.scan_generation,
                    sources: outcome.sources.clone(),
                    window_start_ms: options.window_start_ms,
                    retention_cutoff_ms: options.retention_cutoff_ms,
                    from_memory: outcome.from_memory,
                    effective_scanned_at_ms,
                    ingest_duration_ms,
                });
                let unlisted_rate_models = self.unlisted_rate_models(&options, pricing);
                Response::UsagePrepared {
                    id,
                    scan_generation: outcome.scan_generation,
                    reconciled: outcome.reconciled,
                    from_memory: outcome.from_memory,
                    reused_transcript_scan_at_ms: outcome.reused_transcript_scan_at_ms,
                    unlisted_rate_models,
                    unresolved_service_tier_records: outcome.unresolved_service_tier_records,
                    source_diagnostics,
                    prepare_duration_ms: prepare_started.elapsed().as_secs_f64() * 1000.0,
                }
            }
            Err(error) => Response::Error { id, message: error },
        }
    }

    fn set_rates(
        &mut self,
        id: u64,
        rates_version: String,
        fetched_at_ms: f64,
        document_json: String,
    ) -> Response {
        let Ok(document) = serde_json::from_str::<Value>(&document_json) else {
            return Response::UsageRatesUpdated {
                id,
                accepted: false,
                model_count: self.rate_table.len(),
            };
        };
        self.rate_table = parse_rate_table(&document);
        self.rates_version = Some(rates_version);
        self.rates_fetched_at_ms = fetched_at_ms;
        self.rollup_cache.clear();
        Response::UsageRatesUpdated {
            id,
            accepted: true,
            model_count: self.rate_table.len(),
        }
    }

    fn unlisted_rate_models(&self, options: &UsagePrepareOptions, pricing: &Value) -> Vec<String> {
        if self.rate_table.is_empty() {
            return Vec::new();
        }
        let aliases = resolve_model_aliases(pricing.get("modelAliases"));
        let overrides =
            create_override_rate_table(pricing.get("priceOverrides").unwrap_or(&Value::Null));
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for (_, entry) in self.ingestion.files.iter() {
            for record in entry.records.iter().chain(entry.tail_records.iter()) {
                if record.dedupe_key.is_none()
                    && (record.timestamp_ms < options.window_start_ms
                        || (options.window_end_ms > 0.0
                            && record.timestamp_ms >= options.window_end_ms))
                {
                    continue;
                }
                let raw = record.model.as_str();
                let aliased = aliases.get(raw).cloned();
                let model = aliased.as_deref().unwrap_or(raw);
                if overrides.contains_key(model.trim()) {
                    continue;
                }
                let candidate = if aliased.is_some() {
                    model
                } else {
                    record.rate_model.as_deref().unwrap_or(model)
                };
                if seen.insert(candidate.to_owned())
                    && is_unlisted_model(&self.rate_table, candidate)
                {
                    out.push(candidate.to_owned());
                }
            }
        }
        out
    }

    /// Build the transcript half of the aggregate input. Files that are isolated in the
    /// ingestion cache attach a pre-aggregated rollup instead of materialized rows; everything
    /// else materializes rows exactly as the row path expects. Rollup reuse is the warm-query
    /// fast path mirroring `preAggregateFileRecords` in the TypeScript pipeline.
    fn transcript_aggregate_sources(
        &mut self,
        snapshot: &PreparedSnapshot,
        input: &UsageAggregateInput,
        overrides: &RateTable,
        aliases: &std::collections::HashMap<String, String>,
        externals: &[AggregateSource],
        context_key: Option<&str>,
    ) -> Vec<AggregateSource> {
        let cutoff = snapshot.window_start_ms.max(snapshot.retention_cutoff_ms);
        let is_daily = input.resolution != "hour";

        // External inputs are never rollup files, but their keys and sessions decide whether
        // transcript files are isolated enough to use one.
        let mut external_keys = std::collections::HashSet::new();
        let mut external_sessions = std::collections::HashSet::new();
        for source in externals {
            for file in source.files.iter().flatten() {
                for record in &file.records {
                    if let Some(key) = &record.dedupe_key {
                        external_keys.insert(key.clone());
                    }
                    if !record.session_id.is_empty() {
                        external_sessions.insert(record.session_id.clone());
                    }
                }
            }
        }

        // Conservative shared-session memo over all codex ingestion files, recomputed only
        // when ingestion state changes. A file whose sessions are absent here cannot share a
        // session with any other transcript file in any query.
        let generation = self.ingestion.scan_generation;
        let memo_stale = self
            .shared_sessions_memo
            .as_ref()
            .is_none_or(|(memo_gen, _)| *memo_gen != generation);
        if memo_stale {
            let mut first_path: std::collections::HashMap<String, String> =
                std::collections::HashMap::new();
            let mut shared = std::collections::HashSet::new();
            for (path, entry) in self.ingestion.files.iter() {
                if entry.provider.as_str() != "codex" {
                    continue;
                }
                let mut local = std::collections::HashSet::new();
                for record in entry.records.iter().chain(entry.tail_records.iter()) {
                    if !record.session_id.is_empty() {
                        local.insert(record.session_id.clone());
                    }
                }
                for session in local {
                    match first_path.get(&session) {
                        None => {
                            first_path.insert(session, path.clone());
                        }
                        Some(first) if first != path => {
                            shared.insert(session.clone());
                        }
                        _ => {}
                    }
                }
            }
            self.shared_sessions_memo = Some((generation, shared));
        }

        // Plan file membership exactly like the row path did: walked files plus retained
        // deleted history, per source.
        let mut source_plans: Vec<Vec<(String, bool)>> = Vec::new();
        for scanned in &snapshot.sources {
            let mut live = std::collections::HashSet::new();
            let mut plan = Vec::new();
            if let Some(scanned_files) = &scanned.files {
                for file in scanned_files {
                    live.insert(file.path.clone());
                    let backed = self
                        .ingestion
                        .files
                        .get(&file.path)
                        .is_some_and(|entry| entry.provider == scanned.provider);
                    if !backed && scanned.provider.as_str() == "codex" {
                        // Fallback rows are invisible to the ingestion-shared-session memo, so
                        // their sessions must disqualify codex rollups exactly like external
                        // rows do; otherwise the row path could miss a shared-session rewrite.
                        for record in &file.records {
                            if !record.session_id.is_empty() {
                                external_sessions.insert(record.session_id.clone());
                            }
                        }
                    }
                    plan.push((file.path.clone(), backed));
                }
            }
            for (path, entry) in self.ingestion.files.iter() {
                if entry.provider == scanned.provider
                    && entry.mtime_ms >= cutoff
                    && !live.contains(path)
                    && file_parent_within(path, &scanned.dir)
                {
                    plan.push((path.clone(), true));
                }
            }
            source_plans.push(plan);
        }
        let mut path_counts: std::collections::HashMap<String, usize> =
            std::collections::HashMap::new();
        for plan in &source_plans {
            for (path, _) in plan {
                *path_counts.entry(path.clone()).or_insert(0) += 1;
            }
        }
        for source in externals {
            for file in source.files.iter().flatten() {
                *path_counts.entry(file.path.clone()).or_insert(0) += 1;
            }
        }

        // Decide rollup eligibility per ingestion-backed file and build/fetch rollups. This
        // phase mutates the caches; assembly below only reads.
        let mut decisions: std::collections::HashMap<String, Option<std::sync::Arc<FileRollup>>> =
            std::collections::HashMap::new();
        {
            let ingestion = &self.ingestion;
            let analysis_cache = &mut self.analysis_cache;
            let rollup_cache = &mut self.rollup_cache;
            let rate_table = &self.rate_table;
            let shared_memo = self.shared_sessions_memo.as_ref().map(|(_, shared)| shared);
            for (source_index, plan) in source_plans.iter().enumerate() {
                let provider = snapshot.sources[source_index].provider.as_str().to_owned();
                for (path, backed) in plan {
                    if decisions.contains_key(path) {
                        continue;
                    }
                    let mut decision = None;
                    if *backed && is_daily && context_key.is_some() {
                        let context_key = context_key.unwrap_or_default();
                        if let (Some(entry), Some(serial)) =
                            (ingestion.files.get(path), ingestion.file_serial(path))
                        {
                            if analysis_cache
                                .get(path)
                                .is_none_or(|(cached_serial, _)| *cached_serial != serial)
                            {
                                let analysis = analyze_file(entry);
                                analysis_cache.insert(path.clone(), (serial, analysis));
                            }
                            let analysis =
                                &analysis_cache.get(path).expect("analysis inserted above").1;
                            // Unresolved service-tier markers intentionally do not
                            // disqualify: a correction mutates the file in place, which bumps
                            // its content serial and invalidates the rollup exactly. The
                            // TypeScript disqualifier exists because its cache keys on object
                            // identity and cannot see the mutation; the serial can.
                            let isolated = entry.tail_records.is_empty()
                                && !analysis.has_internal_duplicate_key
                                && path_counts.get(path).copied().unwrap_or(0) == 1
                                && analysis.unique_dedupe_keys.iter().all(|key| {
                                    ingestion.dedupe_key_counts.get(key).copied().unwrap_or(0) <= 1
                                        && !external_keys.contains(key)
                                })
                                && (provider != "codex"
                                    || (analysis
                                        .session_ids
                                        .iter()
                                        .all(|session| !external_sessions.contains(session))
                                        && shared_memo.is_none_or(|shared| {
                                            analysis
                                                .session_ids
                                                .iter()
                                                .all(|session| !shared.contains(session))
                                        })));
                            if isolated {
                                let entry_rollups = rollup_cache
                                    .entry(path.clone())
                                    .or_insert_with(|| FileRollupEntry {
                                        serial,
                                        contexts: std::collections::HashMap::new(),
                                        context_order: Vec::new(),
                                    });
                                if entry_rollups.serial != serial {
                                    entry_rollups.serial = serial;
                                    entry_rollups.contexts.clear();
                                    entry_rollups.context_order.clear();
                                }
                                if !entry_rollups.contexts.contains_key(context_key) {
                                    let rollup = build_file_rollup(
                                        &provider,
                                        &entry.records,
                                        &input.time_zone,
                                        rate_table,
                                        overrides,
                                        aliases,
                                        input.model_filter.as_ref(),
                                    );
                                    while entry_rollups.context_order.len()
                                        >= FILE_ROLLUP_CONTEXT_LIMIT
                                    {
                                        let oldest = entry_rollups.context_order.remove(0);
                                        entry_rollups.contexts.remove(&oldest);
                                    }
                                    entry_rollups.context_order.push(context_key.to_owned());
                                    entry_rollups.contexts.insert(
                                        context_key.to_owned(),
                                        std::sync::Arc::new(rollup),
                                    );
                                }
                                decision = entry_rollups.contexts.get(context_key).cloned();
                            }
                        }
                    }
                    decisions.insert(path.clone(), decision);
                }
            }
        }

        // Assemble the aggregate input, materializing rows only for files without a rollup.
        snapshot
            .sources
            .iter()
            .zip(source_plans.iter())
            .map(|(scanned, plan)| {
                let provider = scanned.provider.as_str().to_owned();
                let mut files = Vec::new();
                for (path, backed) in plan {
                    let rollup = decisions.get(path).cloned().flatten();
                    let (records, malformed) = if rollup.is_some() {
                        (
                            Vec::new(),
                            self.ingestion
                                .files
                                .get(path)
                                .map(|entry| entry.malformed_records.clone())
                                .unwrap_or_default(),
                        )
                    } else {
                        self.ingestion
                            .files
                            .get(path)
                            .filter(|entry| *backed && entry.provider == scanned.provider)
                            .map(|entry| {
                                (
                                    entry
                                        .records
                                        .iter()
                                        .chain(entry.tail_records.iter())
                                        .map(|record| {
                                            AggregateRecord::from_payload(&provider, record)
                                        })
                                        .collect::<Vec<_>>(),
                                    entry.malformed_records.clone(),
                                )
                            })
                            .unwrap_or_else(|| {
                                // Walked file without an ingestion entry: fall back to the
                                // scan payload exactly like the row path did.
                                scanned
                                    .files
                                    .iter()
                                    .flatten()
                                    .find(|file| file.path == *path)
                                    .map(|file| {
                                        (
                                            file.records
                                                .iter()
                                                .map(|record| {
                                                    AggregateRecord::from_payload(&provider, record)
                                                })
                                                .collect(),
                                            file.malformed_records.clone(),
                                        )
                                    })
                                    .unwrap_or_default()
                            })
                    };
                    files.push(AggregateFile {
                        path: path.clone(),
                        records,
                        malformed_records: malformed,
                        rollup,
                    });
                }
                AggregateSource {
                    ordinal: scanned.ordinal,
                    provider,
                    dir: scanned.dir.clone(),
                    volume_id: scanned.volume_id.clone(),
                    physical_source_id: self
                        .ingestion
                        .sources
                        .iter()
                        .find(|state| state.manifest.source_key == scanned.source_key)
                        .and_then(|state| state.manifest.physical_source_id.clone()),
                    host_id: None,
                    status: Some(scanned.status.clone()),
                    message: scanned.message.clone(),
                    refreshing: false,
                    files: Some(files),
                    live_files_missing: scanned.files.is_none(),
                    transcript: true,
                }
            })
            .collect()
    }

    fn decode_external_source(&self, value: &Value) -> Result<AggregateSource, String> {
        let provider = value
            .get("provider")
            .and_then(Value::as_str)
            .ok_or("external source missing provider")?
            .to_owned();
        let files = if value.get("files").is_none_or(Value::is_null) {
            None
        } else {
            let mut out = Vec::new();
            for file in value
                .get("files")
                .and_then(Value::as_array)
                .ok_or("external source files must be an array")?
            {
                let models = file
                    .get("models")
                    .and_then(Value::as_array)
                    .map(|rows| {
                        rows.iter()
                            .filter_map(|v| v.as_str().map(str::to_owned))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                let sessions = file
                    .get("sessions")
                    .and_then(Value::as_array)
                    .map(|rows| {
                        rows.iter()
                            .filter_map(|v| v.as_str().map(str::to_owned))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default();
                let mut records = Vec::new();
                for row in file
                    .get("records")
                    .and_then(Value::as_array)
                    .ok_or("external file records must be an array")?
                {
                    records.push(AggregateRecord::from_payload(
                        &provider,
                        &decode_compact_row(row, &models, &sessions)?,
                    ));
                }
                out.push(AggregateFile {
                    rollup: None,
                    path: file
                        .get("path")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned(),
                    records,
                    malformed_records: Vec::new(),
                });
            }
            Some(out)
        };
        let live_files_missing = files.is_none();
        Ok(AggregateSource {
            ordinal: value
                .get("ordinal")
                .and_then(Value::as_i64)
                .ok_or("external source missing ordinal")?,
            provider,
            dir: value
                .get("dir")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            volume_id: value
                .get("volumeId")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned(),
            physical_source_id: value
                .get("physicalSourceId")
                .and_then(Value::as_str)
                .map(str::to_owned),
            host_id: value
                .get("hostId")
                .and_then(Value::as_str)
                .map(str::to_owned),
            status: value
                .get("status")
                .and_then(Value::as_str)
                .map(str::to_owned),
            message: value
                .get("message")
                .and_then(Value::as_str)
                .map(str::to_owned),
            refreshing: value
                .get("refreshing")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            files,
            live_files_missing,
            transcript: false,
        })
    }

    fn summarize(
        &mut self,
        id: u64,
        scan_generation: u64,
        input: Value,
        pricing: Value,
        external_sources: Vec<Value>,
        corrections: Vec<Value>,
    ) -> Response {
        if self.store.is_none() {
            return Response::Error {
                id,
                message: "usage store is not open".to_owned(),
            };
        }
        let Some(snapshot) = self.last_prepare.clone() else {
            return Response::Error {
                id,
                message: "staleGeneration: usagePrepare has not captured a scan generation"
                    .to_owned(),
            };
        };
        if scan_generation != snapshot.scan_generation
            || scan_generation != self.ingestion.scan_generation
        {
            return Response::Error {
                id,
                message: format!(
                    "staleGeneration: requested {scan_generation}, current {}",
                    self.ingestion.scan_generation
                ),
            };
        }
        if let Some(version) = pricing.get("ratesVersion").and_then(Value::as_str)
            && self
                .rates_version
                .as_deref()
                .is_some_and(|current| current != version)
        {
            return Response::Error {
                id,
                message: format!("staleRates: requested {version}"),
            };
        }
        if !corrections.is_empty() {
            if let Err(message) = self.ingestion.apply_service_tier_corrections(&corrections) {
                return Response::Error { id, message };
            }
            self.scan_generation = self.ingestion.scan_generation;
            if let Some(stored) = &mut self.last_prepare {
                stored.scan_generation = self.ingestion.scan_generation;
            }
            self.observe_ingestion_dirty();
        }
        let since_day = input
            .get("sinceDay")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let until_day = input
            .get("untilDay")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        if since_day.is_empty() || until_day.is_empty() || since_day > until_day {
            return Response::Error {
                id,
                message: "invalid usage summary day window".to_owned(),
            };
        }
        let aggregate_input = UsageAggregateInput {
            since_day,
            until_day,
            time_zone: input
                .get("timeZone")
                .and_then(Value::as_str)
                .unwrap_or("UTC")
                .to_owned(),
            resolution: input
                .get("resolution")
                .and_then(Value::as_str)
                .unwrap_or("day")
                .to_owned(),
            since_time_ms: input.get("sinceTimeMs").and_then(Value::as_f64),
            until_time_ms: input.get("untilTimeMs").and_then(Value::as_f64),
            model_filter: input
                .get("modelFilter")
                .cloned()
                .or_else(|| pricing.get("modelFilter").cloned()),
        };
        let overrides =
            create_override_rate_table(pricing.get("priceOverrides").unwrap_or(&Value::Null));
        let aliases = resolve_model_aliases(pricing.get("modelAliases"));
        let materialize_started = Instant::now();
        let mut externals = Vec::with_capacity(external_sources.len());
        for external in &external_sources {
            match self.decode_external_source(external) {
                Ok(source) => externals.push(source),
                Err(message) => return Response::Error { id, message },
            }
        }
        // Rollup context: the pricing and bucketing inputs a pre-aggregated file depends on.
        // Rates content is excluded because a rates update clears the whole cache instead.
        let context_key = if aggregate_input.resolution == "hour" {
            None
        } else {
            // NUL is a safe separator: JSON serialization never emits a raw NUL byte.
            Some(
                [
                    aggregate_input.time_zone.clone(),
                    serde_json::to_string(pricing.get("priceOverrides").unwrap_or(&Value::Null))
                        .unwrap_or_default(),
                    serde_json::to_string(pricing.get("modelAliases").unwrap_or(&Value::Null))
                        .unwrap_or_default(),
                    serde_json::to_string(
                        aggregate_input
                            .model_filter
                            .as_ref()
                            .unwrap_or(&Value::Null),
                    )
                    .unwrap_or_default(),
                ]
                .join("\u{0}"),
            )
        };
        let mut sources = self.transcript_aggregate_sources(
            &snapshot,
            &aggregate_input,
            &overrides,
            &aliases,
            &externals,
            context_key.as_deref(),
        );
        sources.append(&mut externals);
        let materialize_duration_ms = materialize_started.elapsed().as_secs_f64() * 1000.0;
        let output = aggregate_sources(
            sources,
            &aggregate_input,
            &self.rate_table,
            &overrides,
            &aliases,
            snapshot.from_memory,
        );
        Response::UsageSummaryResult {
            id,
            scan_generation: self.ingestion.scan_generation,
            buckets: output.buckets,
            sources: output.sources,
            read_at_ms: unix_now_ms_kernel(),
            effective_scanned_at_ms: snapshot.effective_scanned_at_ms,
            from_memory: snapshot.from_memory,
            ingest_duration_ms: snapshot.ingest_duration_ms,
            materialize_duration_ms,
            aggregation_duration_ms: output.aggregation_duration_ms,
            cache_dirty: self.cache_dirty,
            provisional: input
                .get("provisional")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            duplicates_dropped: output.duplicates_dropped,
            out_of_window: output.out_of_window,
        }
    }

    fn subscribe(&mut self, id: u64, topics: Vec<String>) -> Response {
        let subscription_id = id;
        self.subscriptions.retain(|sub| sub.id != subscription_id);
        self.subscriptions.push(UsageSubscription {
            id: subscription_id,
            topics,
        });
        Response::UsageSubscribed {
            id,
            subscription_id,
        }
    }

    fn ingestion_fingerprint(&mut self, id: u64) -> Response {
        if self.store.is_none() {
            return Response::Error {
                id,
                message: "usage store is not open".to_owned(),
            };
        }
        let fingerprint = self.ingestion.fingerprint();
        let hash = fingerprint_hash(&fingerprint);
        let persisted = self
            .store
            .as_ref()
            .and_then(|store| store.persisted_scan_generation().ok());
        Response::UsageIngestionFingerprint {
            id,
            fingerprint,
            hash,
            scan_generation: self.scan_generation,
            persisted_scan_generation: persisted,
        }
    }

    fn observe_ingestion_dirty(&mut self) {
        if !self.ingestion.dirty_files.is_empty()
            || !self.ingestion.dirty_deleted_files.is_empty()
            || !self.ingestion.dirty_sources.is_empty()
        {
            self.note_cache_dirty();
        }
    }

    fn note_cache_dirty(&mut self) {
        let now = Instant::now();
        self.cache_dirty = true;
        let first = *self.first_cache_dirty_at.get_or_insert(now);
        let normal = now + Duration::from_millis(250);
        let latest = first + Duration::from_secs(2);
        self.flush_deadline = Some(normal.min(latest));
        #[cfg(debug_assertions)]
        if std::env::var("STEGO_USAGE_STORE_TEST_CRASH_BEFORE_COMMIT_FILE")
            .ok()
            .is_some_and(|path| std::path::Path::new(&path).exists())
        {
            // Interrupted-write tests arm the crash before dirtying memory and then drive usageFlush
            // explicitly; an automatic flush would make the injection point nondeterministic.
            self.flush_deadline = None;
        }
    }

    fn build_mutation_batch(&self) -> MutationBatch {
        let mut upserted_files = Vec::new();
        let mut dirty_files: Vec<&String> = self.ingestion.dirty_files.iter().collect();
        dirty_files.sort();
        for path in dirty_files {
            let Some(entry) = self.ingestion.files.get(path) else {
                continue;
            };
            upserted_files.push(FileMutation {
                path: path.clone(),
                provider: entry.provider.as_str().to_owned(),
                size: entry.size,
                mtime_ms: entry.mtime_ms,
                file_id: entry.position.file_id.clone(),
                resume_offset: entry.position.resume_offset,
                guard_length: entry.position.guard_length,
                guard_hash: entry.position.guard_hash,
                state_json: serde_json::to_string(&entry.position.state)
                    .unwrap_or_else(|_| "null".to_owned()),
                usage: file_usage_data(entry),
            });
        }

        let mut deleted_files: Vec<String> = self
            .ingestion
            .dirty_deleted_files
            .iter()
            .filter(|path| !self.ingestion.files.contains(path))
            .cloned()
            .collect();
        deleted_files.sort();

        let mut upserted_sources = Vec::new();
        let mut dirty_sources: Vec<&String> = self.ingestion.dirty_sources.iter().collect();
        dirty_sources.sort();
        for key in dirty_sources {
            let row = self
                .ingestion
                .dirty_source_rows
                .get(key)
                .cloned()
                .or_else(|| {
                    self.ingestion
                        .sources
                        .iter()
                        .find(|source| &source.manifest.source_key == key)
                        .map(|source| {
                            (
                                source.manifest.provider.as_str().to_owned(),
                                source.manifest.dir.clone(),
                                source.manifest.ordinal,
                                crate::usage_ingest::host_file_identity(&source.manifest.dir),
                                None,
                            )
                        })
                });
            let Some((provider, dir, ordinal, volume_id, stored_covered)) = row else {
                continue;
            };
            let coverage_key = format!("{}\u{0}{}", provider, dir);
            upserted_sources.push(SourceMutation {
                source_key: key.clone(),
                provider,
                dir,
                ordinal,
                volume_id,
                covered_since_ms: self
                    .ingestion
                    .covered_since
                    .get(&coverage_key)
                    .copied()
                    .or(stored_covered),
            });
        }
        MutationBatch {
            upserted_files,
            deleted_files,
            upserted_sources,
            cache_order: Some(self.ingestion.files.keys()),
            meta_writes: Vec::new(),
        }
    }

    /// Flush dirty rows and generation in one transaction. A failure leaves every dirty marker in
    /// place, so a later flush retries the complete batch rather than resuming halfway.
    fn flush_dirty(&mut self) -> Result<u64, String> {
        let scan_generation = self.scan_generation;
        let has_dirty = !self.ingestion.dirty_files.is_empty()
            || !self.ingestion.dirty_deleted_files.is_empty()
            || !self.ingestion.dirty_sources.is_empty();
        let batch = has_dirty.then(|| self.build_mutation_batch());
        let Some(store) = self.store.as_mut() else {
            return Err("usage store is not open".to_owned());
        };
        if let Some(batch) = batch {
            store
                .commit_batch(&batch, scan_generation)
                .map_err(|error| error.to_string())?;
            self.ingestion.clear_dirty();
        } else {
            store
                .persist_generation(scan_generation)
                .map_err(|error| error.to_string())?;
        }
        self.cache_dirty = false;
        self.first_cache_dirty_at = None;
        self.flush_deadline = None;
        store
            .persisted_scan_generation()
            .map_err(|error| error.to_string())
    }

    fn flush(&mut self, id: u64) -> Response {
        match self.flush_dirty() {
            Ok(persisted) => Response::UsageFlushed {
                id,
                scan_generation: self.scan_generation,
                persisted_scan_generation: persisted,
                cache_dirty: self.cache_dirty,
            },
            Err(error) => Response::Error {
                id,
                message: format!("failed to flush usage scan cache: {error}"),
            },
        }
    }

    fn next_timer_receiver(&self) -> crossbeam_channel::Receiver<Instant> {
        let deadline = match (self.watch_deadline, self.flush_deadline) {
            (Some(a), Some(b)) => Some(a.min(b)),
            (Some(a), None) | (None, Some(a)) => Some(a),
            (None, None) => None,
        };
        match deadline {
            Some(deadline) => {
                crossbeam_channel::after(deadline.saturating_duration_since(Instant::now()))
            }
            None => crossbeam_channel::never(),
        }
    }

    fn handle_watch_message(&mut self, message: WatchMessage, write_tx: &WriteSink) {
        match message {
            WatchMessage::Event(source_key) => {
                if self
                    .ingestion
                    .sources
                    .iter()
                    .any(|source| source.manifest.source_key == source_key)
                {
                    self.dirty_watch_sources.insert(source_key);
                    self.watch_deadline = Some(Instant::now() + self.watch_debounce);
                }
            }
            WatchMessage::Failed(source_key, message) => {
                self.watchers.remove(&source_key);
                if let Some(source) = self
                    .ingestion
                    .sources
                    .iter_mut()
                    .find(|source| source.manifest.source_key == source_key)
                {
                    source.watching = false;
                    source.watch_message = Some(message.clone());
                }
                self.emit_event(
                    write_tx,
                    json!({
                        "kind": "watcherFailed",
                        "sourceKey": source_key,
                        "message": message,
                    }),
                );
            }
        }
    }

    fn process_timers(&mut self, write_tx: &WriteSink) {
        let now = Instant::now();
        if self.watch_deadline.is_some_and(|deadline| deadline <= now) {
            self.watch_deadline = None;
            let dirty = std::mem::take(&mut self.dirty_watch_sources);
            let indexes: Vec<usize> = self
                .ingestion
                .sources
                .iter()
                .enumerate()
                .filter_map(|(index, source)| {
                    dirty.contains(&source.manifest.source_key).then_some(index)
                })
                .collect();
            if !indexes.is_empty() {
                let before = self.ingestion.scan_generation;
                let (generation, changed_paths) = self.ingestion.reconcile_sources(
                    &indexes,
                    self.last_window_start_ms,
                    self.last_retention_cutoff_ms,
                );
                self.scan_generation = generation;
                self.observe_ingestion_dirty();
                if generation != before || changed_paths > 0 {
                    self.emit_event(
                        write_tx,
                        json!({
                            "kind": "ingestionIdle",
                            "scanGeneration": generation,
                            "changedPaths": changed_paths,
                        }),
                    );
                }
            }
        }
        if self
            .flush_deadline
            .is_some_and(|deadline| deadline <= Instant::now())
        {
            match self.flush_dirty() {
                Ok(persisted) => self.emit_event(
                    write_tx,
                    json!({
                        "kind": "cacheFlushed",
                        "scanGeneration": self.scan_generation,
                        "persistedScanGeneration": persisted,
                    }),
                ),
                Err(_) => {
                    // Dirty markers remain intact. Retry shortly; a usageFlush command reports the
                    // actual error to the control plane, while automatic retries must not lose data.
                    self.flush_deadline = Some(Instant::now() + Duration::from_millis(250));
                }
            }
        }
    }

    fn emit_event(&self, write_tx: &WriteSink, event: Value) {
        for subscription in &self.subscriptions {
            if !subscription.topics.iter().any(|topic| topic == "ingestion") {
                continue;
            }
            let response = Response::UsageEvent {
                subscription_id: subscription.id,
                event: event.clone(),
            };
            if let Some(line) = serialize_response(&response) {
                let _ = write_tx.send(line);
            }
        }
    }
}

// ---------------------------------------------------------------------------
// provcore ingestion service plane (M5-S1): one sequential actor multiplexing
// provider ingestion sessions. Sessions are independent `ProvcoreSession` state
// machines; the actor supplies real time and wire plumbing only.
// ---------------------------------------------------------------------------

struct ProvSessionState {
    core: provcore::ProviderMode,
    batch_seq: u64,
    next_in_seq: u64,
}

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(input)
        .map_err(|error| format!("invalid base64: {error}"))
}

fn base64_encode(bytes: &[u8]) -> String {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

/// Serialize one ingestion event to a JSON object string. Raw passthrough frames
/// are spliced VERBATIM — the line bytes are valid JSON (they parsed) embedded
/// un-reserialized, which is the byte-exactness contract of SPEC §2.3.
fn prov_event_json(event: &provcore::ProvEvent) -> String {
    let esc = |s: &str| serde_json::to_string(s).expect("string serialization");
    match event {
        provcore::ProvEvent::Raw { line } => {
            format!("{{\"kind\":\"raw\",\"json\":{line}}}")
        }
        provcore::ProvEvent::TextInc {
            stream,
            turn_id,
            item_id,
            index,
            text,
            seq,
        } => {
            let index_part = match index {
                Some(index) => format!(",\"index\":{index}"),
                None => String::new(),
            };
            format!(
                "{{\"kind\":\"textInc\",\"stream\":{},\"turnId\":{},\"itemId\":{}{index_part},\"text\":{},\"seq\":{seq}}}",
                esc(stream.as_str()),
                esc(turn_id),
                esc(item_id),
                esc(text),
            )
        }
        provcore::ProvEvent::OutInc {
            turn_id,
            item_id,
            text,
        } => format!(
            "{{\"kind\":\"outInc\",\"turnId\":{},\"itemId\":{},\"text\":{}}}",
            esc(turn_id),
            esc(item_id),
            esc(text),
        ),
        provcore::ProvEvent::WireBytes { bytes } => format!(
            "{{\"kind\":\"wireBytes\",\"bytesBase64\":\"{}\"}}",
            base64_encode(bytes),
        ),
        provcore::ProvEvent::Terminated { error } => {
            let tag = match error.tag {
                provcore::TerminationTag::InputStreamEnded => "inputStreamEnded",
                provcore::TerminationTag::TransportError => "transportError",
                provcore::TerminationTag::ParseError => "parseError",
            };
            let mut err = format!("{{\"tag\":\"{tag}\",\"message\":{}", esc(&error.message));
            if let Some(operation) = error.operation {
                err.push_str(&format!(",\"operation\":\"{operation}\""));
            }
            if let Some(payload_kind) = error.payload_kind {
                err.push_str(&format!(",\"payloadKind\":\"{payload_kind}\""));
            }
            if let Some(fields) = &error.present_fields {
                let list = fields
                    .iter()
                    .map(|field| format!("\"{field}\""))
                    .collect::<Vec<_>>()
                    .join(",");
                err.push_str(&format!(",\"presentFields\":[{list}]"));
            }
            if let Some(method) = &error.method {
                err.push_str(&format!(",\"method\":{}", esc(method)));
            }
            if let Some(request_id) = &error.request_id {
                err.push_str(&format!(",\"requestId\":{}", esc(request_id)));
            }
            err.push('}');
            format!("{{\"kind\":\"terminated\",\"error\":{err}}}")
        }
    }
}

/// Serialize one batch, coalescing adjacent wire-byte fragments. Their chunking is
/// explicitly meaningless in the provcore contract, and reducer output otherwise turns
/// every provider line into a separate base64 event even when no semantic event intervenes.
fn serialized_prov_events(events: &[provcore::ProvEvent]) -> Vec<String> {
    let mut serialized = Vec::with_capacity(events.len());
    let mut index = 0usize;
    while index < events.len() {
        if !matches!(&events[index], provcore::ProvEvent::WireBytes { .. }) {
            serialized.push(prov_event_json(&events[index]));
            index += 1;
            continue;
        }

        let mut end = index + 1;
        let provcore::ProvEvent::WireBytes { bytes: first } = &events[index] else {
            unreachable!()
        };
        let mut combined_len = first.len();
        while end < events.len() {
            match &events[end] {
                provcore::ProvEvent::WireBytes { bytes } => {
                    combined_len += bytes.len();
                    end += 1;
                }
                _ => break,
            }
        }

        if end == index + 1 {
            serialized.push(prov_event_json(&events[index]));
        } else {
            let mut combined = Vec::with_capacity(combined_len);
            for event in &events[index..end] {
                match event {
                    provcore::ProvEvent::WireBytes { bytes } => combined.extend_from_slice(bytes),
                    _ => unreachable!(),
                }
            }
            serialized.push(prov_event_json(&provcore::ProvEvent::WireBytes {
                bytes: combined,
            }));
        }
        index = end;
    }
    serialized
}

fn write_prov_batches_inner(
    session_id: &str,
    batch_seq: &mut u64,
    batches: Vec<provcore::Batch>,
    write_tx: &WriteSink,
    process_lane: bool,
) {
    for batch in batches {
        if batch.events.is_empty() {
            continue;
        }
        *batch_seq += 1;
        let events = serialized_prov_events(&batch.events).join(",");
        let session = serde_json::to_string(session_id).expect("string serialization");
        let line = format!(
            "{{\"type\":\"provEvents\",\"sessionId\":{session},\"batchSeq\":{},\"events\":[{events}]}}",
            *batch_seq
        );
        if process_lane {
            let _ = write_tx.send_lane(WriteLane::ProvStdout, session_id, line);
        } else {
            let _ = write_tx.send(line);
        }
    }
}

/// Shared batch serializer for the ingestion plane (provOpen). Batches are
/// monotonically sequenced per session by the caller-owned `batch_seq`.
pub(crate) fn write_prov_batches(
    session_id: &str,
    batch_seq: &mut u64,
    batches: Vec<provcore::Batch>,
    write_tx: &WriteSink,
) {
    write_prov_batches_inner(session_id, batch_seq, batches, write_tx, false);
}

/// Process-plane batches use the writer's per-session stdout lane. The wire
/// frame is identical; only the writer scheduling class differs so independent
/// sessions can be interleaved fairly.
pub(crate) fn write_prov_process_batches(
    session_id: &str,
    batch_seq: &mut u64,
    batches: Vec<provcore::Batch>,
    write_tx: &WriteSink,
) {
    write_prov_batches_inner(session_id, batch_seq, batches, write_tx, true);
}

fn emit_prov_batches(
    session_id: &str,
    state: &mut ProvSessionState,
    batches: Vec<provcore::Batch>,
    write_tx: &WriteSink,
) {
    write_prov_batches(session_id, &mut state.batch_seq, batches, write_tx);
}

#[allow(clippy::map_entry)] // duplicate-open rejection must distinguish the error branch
fn run_prov_actor(prov_rx: crossbeam_channel::Receiver<Command>, write_tx: WriteSink) {
    let mut sessions: std::collections::HashMap<String, ProvSessionState> =
        std::collections::HashMap::new();
    let epoch = Instant::now();
    let now_ms = |epoch: Instant| epoch.elapsed().as_secs_f64() * 1000.0;
    loop {
        // Nearest flush deadline across sessions drives the timer, exactly like the
        // usage actor's timer receiver pattern.
        let now = now_ms(epoch);
        let nearest = sessions
            .values()
            .filter_map(|state| state.core.next_flush_deadline())
            .filter(|deadline| deadline.is_finite())
            .fold(None, |acc: Option<f64>, deadline| {
                Some(acc.map_or(deadline, |best| best.min(deadline)))
            });
        let timer_rx = match nearest {
            Some(deadline) => {
                let wait = (deadline - now).max(0.0);
                crossbeam_channel::after(Duration::from_secs_f64(wait / 1000.0))
            }
            None => crossbeam_channel::never(),
        };
        crossbeam_channel::select! {
            recv(prov_rx) -> command => {
                let Ok(command) = command else { break };
                let now = now_ms(epoch);
                match command {
                    Command::ProvOpen { id, session_id, provider, mode, config } => {
                        let core = match provider.as_str() {
                            "codex-app-server" => {
                                if let Some(mode) = mode.as_deref()
                                    && mode != "semantic"
                                {
                                    Err(format!(
                                        "unsupported codex-app-server ingestion mode: {mode}"
                                    ))
                                } else {
                                    let mut core_config = provcore::ProvcoreConfig::default();
                                    if let Some(ms) = config.flush_interval_ms {
                                        core_config.flush_interval_ms = ms;
                                    }
                                    if let Some(max) = config.max_message_bytes {
                                        core_config.max_message_bytes = max;
                                    }
                                    if let Some(cap) = config.batch_byte_cap {
                                        core_config.batch_byte_cap = cap;
                                    }
                                    if let Some(cap) = config.batch_event_cap {
                                        core_config.batch_event_cap = cap;
                                    }
                                    Ok(provcore::ProviderMode::codex(core_config))
                                }
                            }
                            "claude-stream-json" => {
                                if let Some(mode) = mode.as_deref()
                                    && mode != "reducer"
                                {
                                    Err(format!(
                                        "unsupported claude-stream-json ingestion mode: {mode}"
                                    ))
                                } else {
                                    let mut reducer_config =
                                        provcore::ClaudeReducerConfig::default();
                                    if let Some(ms) = config.flush_interval_ms {
                                        reducer_config.flush_interval_ms = ms;
                                    }
                                    if let Some(cap) = config.batch_byte_cap {
                                        reducer_config.batch_byte_cap = cap;
                                    }
                                    if let Some(cap) = config.batch_event_cap {
                                        reducer_config.batch_event_cap = cap;
                                    }
                                    // maxMessageBytes is deliberately not applied: the Claude SDK
                                    // has no 128MiB line cap, and malformed/oversized lines skip or
                                    // pass through rather than terminating the protocol.
                                    Ok(provcore::ProviderMode::claude(reducer_config))
                                }
                            }
                            _ => Err(format!("unsupported provider ingestion kind: {provider}")),
                        };
                        let response = match core {
                            Err(message) => Response::Error { id, message },
                            Ok(_) if sessions.contains_key(&session_id) => Response::Error {
                                id,
                                message: format!("provcore session already open: {session_id}"),
                            },
                            Ok(core) => {
                                sessions.insert(
                                    session_id,
                                    ProvSessionState {
                                        core,
                                        batch_seq: 0,
                                        next_in_seq: 0,
                                    },
                                );
                                Response::ProvOpened { id }
                            }
                        };
                        if let Some(line) = serialize_response(&response)
                            && write_tx.send(line).is_err()
                        {
                            break;
                        }
                    }
                    Command::ProvInBytes { session_id, seq, bytes } => {
                        let mut error = None;
                        if let Some(state) = sessions.get_mut(&session_id) {
                            if seq != state.next_in_seq {
                                error = Some(format!(
                                    "provInBytes seq gap on {session_id}: expected {}, got {seq}",
                                    state.next_in_seq
                                ));
                            } else {
                                state.next_in_seq += 1;
                                match base64_decode(&bytes) {
                                    Ok(decoded) => {
                                        let batches = state.core.feed(&decoded, now);
                                        emit_prov_batches(&session_id, state, batches, &write_tx);
                                    }
                                    Err(message) => error = Some(message),
                                }
                            }
                        } else {
                            error = Some(format!("unknown provcore session: {session_id}"));
                        }
                        if let Some(message) = error {
                            // Byte-plane corruption is a session-fatal protocol violation:
                            // surface it as a correlated error frame on id 0 (fire-and-forget
                            // commands carry no id) so the client observes it in order.
                            let response = Response::Error { id: 0, message };
                            if let Some(line) = serialize_response(&response)
                                && write_tx.send(line).is_err()
                            {
                                break;
                            }
                        }
                    }
                    Command::ProvInEof { session_id } => {
                        if let Some(mut state) = sessions.remove(&session_id) {
                            let batches = state.core.eof(now);
                            emit_prov_batches(&session_id, &mut state, batches, &write_tx);
                        } else {
                            let response = Response::Error {
                                id: 0,
                                message: format!("unknown provcore session: {session_id}"),
                            };
                            if let Some(line) = serialize_response(&response)
                                && write_tx.send(line).is_err()
                            {
                                break;
                            }
                        }
                    }
                    Command::ProvClose { id, session_id } => {
                        if let Some(mut state) = sessions.remove(&session_id) {
                            state.core.close();
                        }
                        let response = Response::ProvClosed { id };
                        if let Some(line) = serialize_response(&response)
                            && write_tx.send(line).is_err()
                        {
                            break;
                        }
                    }
                    other => {
                        let response = Response::Error {
                            id: command_id(&other),
                            message: "command is not a provcore command".to_owned(),
                        };
                        if let Some(line) = serialize_response(&response)
                            && write_tx.send(line).is_err()
                        {
                            break;
                        }
                    }
                }
            }
            recv(timer_rx) -> _ => {
                let now = now_ms(epoch);
                let due: Vec<String> = sessions
                    .iter()
                    .filter(|(_, state)| {
                        state
                            .core
                            .next_flush_deadline()
                            .is_some_and(|deadline| deadline <= now)
                    })
                    .map(|(id, _)| id.clone())
                    .collect();
                for session_id in due {
                    if let Some(state) = sessions.get_mut(&session_id) {
                        let batches = state.core.flush_tick(now);
                        emit_prov_batches(&session_id, state, batches, &write_tx);
                    }
                }
            }
        }
    }
}

fn run_usage_actor(usage_rx: crossbeam_channel::Receiver<Command>, write_tx: WriteSink) {
    let mut actor = UsageActor::new();
    let watch_rx = actor.watch_rx.clone();
    loop {
        let timer_rx = actor.next_timer_receiver();
        crossbeam_channel::select! {
            recv(usage_rx) -> command => {
                let Ok(command) = command else { break };
                if let Some(response) = actor.handle(command)
                    && let Some(line) = serialize_response(&response)
                    && write_tx.send(line).is_err()
                {
                    break;
                }
            }
            recv(watch_rx) -> message => {
                let Ok(message) = message else { continue };
                actor.handle_watch_message(message, &write_tx);
            }
            recv(timer_rx) -> _ => {
                actor.process_timers(&write_tx);
            }
        }
    }
}

fn quarantine_store_image(state_dir: &std::path::Path) {
    let path = state_dir.join(crate::usage_store::STORE_FILE_NAME);
    if path.exists() {
        let _ = crate::usage_store::rename_with_lock_retries(
            &path,
            &state_dir.join(format!(
                "{}.corrupt-{}",
                crate::usage_store::STORE_FILE_NAME,
                now_ms()
            )),
        );
    }
}

enum Dispatch {
    Pool(Command),
    Scan(Command),
    Usage(Command),
    Prov(Command),
    ProvProcess(Command),
    Hello(u64),
}

fn dispatch(command: Command) -> Dispatch {
    match command {
        Command::Hello { id } => Dispatch::Hello(id),
        Command::Configure { .. }
        | Command::UpsertAccount { .. }
        | Command::RemoveAccount { .. }
        | Command::ReportUsage { .. }
        | Command::ReportRateLimited { .. }
        | Command::ReportSuccess { .. }
        | Command::Select { .. }
        | Command::AcquireTurn { .. }
        | Command::ReleaseTurn { .. }
        | Command::ReleaseAffinity { .. }
        | Command::Snapshot { .. }
        | Command::SnapshotAll { .. }
        | Command::RestoreState { .. }
        | Command::ExportState { .. } => Dispatch::Pool(command),
        Command::ScanFile { .. } | Command::ScanBatch { .. } => Dispatch::Scan(command),
        Command::UsageOpen { .. }
        | Command::UsageFlush { .. }
        | Command::UsageConfigureSources { .. }
        | Command::UsagePrepare { .. }
        | Command::UsageSubscribe { .. }
        | Command::UsageUnsubscribe { .. }
        | Command::UsageIngestionFingerprint { .. }
        | Command::UsageSetRates { .. }
        | Command::UsageSummarize { .. } => Dispatch::Usage(command),
        Command::ProvOpen { .. }
        | Command::ProvInBytes { .. }
        | Command::ProvInEof { .. }
        | Command::ProvClose { .. } => Dispatch::Prov(command),
        Command::ProvSpawn { .. }
        | Command::ProvStdin { .. }
        | Command::ProvStdinClose { .. }
        | Command::ProvKill { .. }
        | Command::ProvTerminate { .. }
        | Command::ProvCredit { .. }
        | Command::ProvStats { .. } => Dispatch::ProvProcess(command),
    }
}

pub(crate) fn serialize_response(response: &Response) -> Option<String> {
    match serde_json::to_string(response) {
        Ok(line) => Some(line),
        Err(error) => {
            // Serialization failure must still produce a correlated frame or the client hangs.
            serde_json::to_string(&Response::Error {
                id: 0,
                message: format!("failed to serialize response: {error}"),
            })
            .ok()
        }
    }
}

// A bounded drain per written frame keeps the writer itself making progress even
// when producers continuously refill the channel.
const WRITER_CHANNEL_DRAIN_BUDGET: usize = 256;

type LaneKey = (String, WriteLane);

fn push_writer_message(
    message: WriteMessage,
    control_queue: &mut VecDeque<String>,
    lanes: &mut HashMap<LaneKey, VecDeque<String>>,
    lane_order: &mut VecDeque<LaneKey>,
) {
    match message {
        WriteMessage::Control(line) => control_queue.push_back(line),
        WriteMessage::Session {
            session_id,
            lane,
            line,
        } => {
            let key = (session_id, lane);
            let queue = lanes.entry(key.clone()).or_default();
            if queue.is_empty() {
                lane_order.push_back(key);
            }
            queue.push_back(line);
        }
    }
}

fn pop_lane_line(
    lanes: &mut HashMap<LaneKey, VecDeque<String>>,
    lane_order: &mut VecDeque<LaneKey>,
) -> Option<String> {
    while let Some(key) = lane_order.pop_front() {
        let Some(queue) = lanes.get_mut(&key) else {
            continue;
        };
        let line = queue.pop_front();
        let empty = queue.is_empty();
        if empty {
            lanes.remove(&key);
        }
        if let Some(line) = line {
            if !empty {
                lane_order.push_back(key);
            }
            return Some(line);
        }
    }
    None
}

/// Single stdout writer. Control frames are small and latency-sensitive, so they
/// go first; high-volume process-plane frames are queued per lane and written
/// round-robin. Reordering happens only across lanes — never within a lane —
/// which preserves batch ordering and the reduced-bytes-before-exit contract.
fn run_output_writer<W: Write>(
    output: W,
    write_rx: crossbeam_channel::Receiver<WriteMessage>,
    stdout_failed: Arc<AtomicBool>,
) {
    let mut output = output;
    let mut open = true;
    let mut control_queue: VecDeque<String> = VecDeque::new();
    let mut lanes: HashMap<LaneKey, VecDeque<String>> = HashMap::new();
    let mut lane_order: VecDeque<LaneKey> = VecDeque::new();

    loop {
        if control_queue.is_empty() && lanes.is_empty() {
            if !open {
                break;
            }
            match write_rx.recv() {
                Ok(message) => {
                    push_writer_message(message, &mut control_queue, &mut lanes, &mut lane_order)
                }
                Err(_) => {
                    open = false;
                    continue;
                }
            }
        }

        if open {
            for _ in 0..WRITER_CHANNEL_DRAIN_BUDGET {
                match write_rx.try_recv() {
                    Ok(message) => push_writer_message(
                        message,
                        &mut control_queue,
                        &mut lanes,
                        &mut lane_order,
                    ),
                    Err(crossbeam_channel::TryRecvError::Empty) => break,
                    Err(crossbeam_channel::TryRecvError::Disconnected) => {
                        open = false;
                        break;
                    }
                }
            }
        }

        let line = control_queue
            .pop_front()
            .or_else(|| pop_lane_line(&mut lanes, &mut lane_order));
        let Some(line) = line else {
            continue;
        };
        let failed = output
            .write_all(line.as_bytes())
            .and_then(|()| output.write_all(b"\n"))
            .and_then(|()| output.flush())
            .is_err();
        if failed {
            stdout_failed.store(true, Ordering::SeqCst);
            // Keep draining so senders can finish their current command and observe EOF
            // shutdown; nobody is reading the output either way.
        }
    }
}

/// Run the concurrent kernel until stdin closes (EOF) or stdout fails. Returns the number of
/// command lines read. All threads are joined before returning; no thread outlives this call.
pub fn run_kernel<R, W>(input: R, output: W) -> std::io::Result<u64>
where
    R: BufRead,
    W: Write + Send,
{
    let (pool_tx, pool_rx) = crossbeam_channel::unbounded::<Command>();
    let (scan_tx, scan_rx) = crossbeam_channel::unbounded::<Command>();
    let (usage_tx, usage_rx) = crossbeam_channel::unbounded::<Command>();
    let (prov_tx, prov_rx) = crossbeam_channel::unbounded::<Command>();
    let (prov_process_tx, prov_process_rx) = crossbeam_channel::unbounded::<Command>();
    let (write_tx_raw, write_rx) = crossbeam_channel::unbounded::<WriteMessage>();
    let write_tx = WriteSink::new(write_tx_raw);
    let stdout_failed = Arc::new(AtomicBool::new(false));

    let mut lines_read = 0u64;
    std::thread::scope(|scope| {
        // stdout writer: the only writer. Responses arrive pre-serialized so slow JSON encoding
        // never serializes actors behind the writer thread.
        let writer_flag = Arc::clone(&stdout_failed);
        let writer = scope.spawn(move || run_output_writer(output, write_rx, writer_flag));

        // Pool actor: FIFO order preserved for pool state.
        let pool_write = write_tx.clone();
        let pool = scope.spawn(move || {
            let mut engine = PoolEngine::new();
            for command in pool_rx.iter() {
                let response = handle_pool_command(&mut engine, command);
                if let Some(line) = serialize_response(&response)
                    && pool_write.send(line).is_err()
                {
                    break;
                }
            }
        });

        // Scan scheduler: a single FIFO worker so total scan parallelism stays capped no matter
        // how many scan commands pile up; rayon parallelism happens inside each scan.
        let scan_write = write_tx.clone();
        let scan = scope.spawn(move || {
            for command in scan_rx.iter() {
                let response = handle_scan_command(command);
                if let Some(line) = serialize_response(&response)
                    && scan_write.send(line).is_err()
                {
                    break;
                }
            }
        });

        // Usage actor: sole owner of the scan-cache store, its watchers, and their timers.
        let usage_write = write_tx.clone();
        let usage = scope.spawn(move || run_usage_actor(usage_rx, usage_write));

        // Provcore actor: provider ingestion sessions (M5-S1), one sequential actor.
        let prov_write = write_tx.clone();
        let prov = scope.spawn(move || run_prov_actor(prov_rx, prov_write));

        // Process-plane actor (M6-S5): daemon-owned provider child processes.
        // Reducer work lives on per-session threads; this actor is control-plane only.
        let prov_process_write = write_tx.clone();
        let prov_process = scope.spawn(move || {
            crate::prov_process::run_prov_process_actor(prov_process_rx, prov_process_write)
        });

        // stdin reader loop (this thread): parse and dispatch.
        for line in input.lines() {
            let Ok(line) = line else {
                break;
            };
            if stdout_failed.load(Ordering::SeqCst) {
                break;
            }
            if line.trim().is_empty() {
                continue;
            }
            lines_read += 1;
            match serde_json::from_str::<Command>(&line) {
                Ok(command) => match dispatch(command) {
                    Dispatch::Hello(id) => {
                        let response = Response::Hello {
                            id,
                            protocol_version: PROTOCOL_VERSION,
                            capabilities: vec![
                                "pool",
                                "scan",
                                "scan-cache",
                                "usage",
                                "usage-incremental",
                                "usage-summary",
                                "provcore",
                                "prov-process",
                                "prov-process-stats",
                                "prov-process-codex",
                            ],
                        };
                        if let Some(line) = serialize_response(&response)
                            && write_tx.send(line).is_err()
                        {
                            break;
                        }
                    }
                    Dispatch::Pool(command) => {
                        if pool_tx.send(command).is_err() {
                            break;
                        }
                    }
                    Dispatch::Scan(command) => {
                        if scan_tx.send(command).is_err() {
                            break;
                        }
                    }
                    Dispatch::Usage(command) => {
                        if usage_tx.send(command).is_err() {
                            break;
                        }
                    }
                    Dispatch::Prov(command) => {
                        if prov_tx.send(command).is_err() {
                            break;
                        }
                    }
                    Dispatch::ProvProcess(command) => {
                        if prov_process_tx.send(command).is_err() {
                            break;
                        }
                    }
                },
                Err(error) => {
                    let response = Response::Error {
                        id: 0,
                        message: format!("invalid command: {error}"),
                    };
                    if let Some(line) = serialize_response(&response)
                        && write_tx.send(line).is_err()
                    {
                        break;
                    }
                }
            }
        }

        // EOF: close the command channels so actors drain and exit, then close the writer once
        // every sender clone is gone.
        drop(pool_tx);
        drop(scan_tx);
        drop(usage_tx);
        drop(prov_tx);
        drop(prov_process_tx);
        let _ = pool.join();
        let _ = scan.join();
        let _ = usage.join();
        let _ = prov.join();
        let _ = prov_process.join();
        drop(write_tx);
        let _ = writer.join();
    });
    Ok(lines_read)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn existing_ok_response_shape_is_unchanged() {
        let value = serde_json::to_value(Response::Ok { id: 3 }).expect("response serializes");
        assert_eq!(value, json!({"type":"ok","id":3}));
    }

    /// Writer fairness: session lanes round-robin so no session monopolizes
    /// the wire, control frames keep priority, and order inside one lane is
    /// never disturbed. Deterministic — exercises push/pop scheduling directly.
    #[test]
    fn writer_lanes_round_robin_without_disturbing_intra_lane_order() {
        let mut control_queue: VecDeque<String> = VecDeque::new();
        let mut lanes: HashMap<LaneKey, VecDeque<String>> = HashMap::new();
        let mut lane_order: VecDeque<LaneKey> = VecDeque::new();
        let mut push = |message: WriteMessage| {
            push_writer_message(message, &mut control_queue, &mut lanes, &mut lane_order);
        };
        // Three frames of hot session A arrive before session B even starts:
        // without fair scheduling B would starve behind them.
        for index in 1..=3u8 {
            push(WriteMessage::Session {
                session_id: "a".to_owned(),
                lane: WriteLane::ProvStdout,
                line: format!("a{index}"),
            });
        }
        push(WriteMessage::Session {
            session_id: "b".to_owned(),
            lane: WriteLane::ProvStdout,
            line: "b1".to_owned(),
        });
        let mut pops = Vec::new();
        while let Some(line) = pop_lane_line(&mut lanes, &mut lane_order) {
            pops.push(line);
        }
        assert_eq!(pops, vec!["a1", "b1", "a2", "a3"]);
    }

    #[test]
    fn writer_control_frames_precede_lane_frames_but_lanes_stay_fifo() {
        let mut control_queue: VecDeque<String> = VecDeque::new();
        let mut lanes: HashMap<LaneKey, VecDeque<String>> = HashMap::new();
        let mut lane_order: VecDeque<LaneKey> = VecDeque::new();
        push_writer_message(
            WriteMessage::Session {
                session_id: "a".to_owned(),
                lane: WriteLane::ProvStdout,
                line: "a1".to_owned(),
            },
            &mut control_queue,
            &mut lanes,
            &mut lane_order,
        );
        push_writer_message(
            WriteMessage::Control("ctrl".to_owned()),
            &mut control_queue,
            &mut lanes,
            &mut lane_order,
        );
        // The writer loop pops control first, then lanes.
        assert_eq!(control_queue.pop_front().as_deref(), Some("ctrl"));
        assert_eq!(
            pop_lane_line(&mut lanes, &mut lane_order).as_deref(),
            Some("a1")
        );
    }

    #[test]
    fn prov_batch_events_coalesce_adjacent_wire_bytes_only() {
        use base64::Engine;

        let events = vec![
            provcore::ProvEvent::WireBytes {
                bytes: b"first\n".to_vec(),
            },
            provcore::ProvEvent::WireBytes {
                bytes: b"second\n".to_vec(),
            },
            provcore::ProvEvent::Raw {
                line: r#"{"type":"x"}"#.to_owned(),
            },
            provcore::ProvEvent::WireBytes {
                bytes: b"third\n".to_vec(),
            },
            provcore::ProvEvent::WireBytes {
                bytes: b"fourth\n".to_vec(),
            },
        ];
        let serialized = serialized_prov_events(&events);
        assert_eq!(serialized.len(), 3);

        let decode_wire = |index: usize| {
            let value: Value = serde_json::from_str(&serialized[index]).expect("wire event json");
            assert_eq!(value["kind"], "wireBytes");
            base64::engine::general_purpose::STANDARD
                .decode(value["bytesBase64"].as_str().expect("base64 payload"))
                .expect("valid base64")
        };
        assert_eq!(decode_wire(0), b"first\nsecond\n");
        assert_eq!(
            serialized[1], r#"{"kind":"raw","json":{"type":"x"}}"#,
            "non-wire events still interrupt coalescing without re-serialization"
        );
        assert_eq!(decode_wire(2), b"third\nfourth\n");
    }

    #[test]
    fn hello_response_shape_is_additive() {
        let value = serde_json::to_value(Response::Hello {
            id: 7,
            protocol_version: PROTOCOL_VERSION,
            capabilities: vec![
                "pool",
                "scan",
                "scan-cache",
                "usage",
                "usage-incremental",
                "usage-summary",
                "provcore",
                "prov-process",
                "prov-process-stats",
                "prov-process-codex",
            ],
        })
        .expect("response serializes");
        assert_eq!(
            value,
            json!({
                "type":"hello",
                "id":7,
                "protocolVersion":1,
                "capabilities":["pool","scan","scan-cache","usage","usage-incremental","usage-summary","provcore","prov-process","prov-process-stats","prov-process-codex"]
            })
        );
    }

    #[test]
    fn scan_file_command_parses_camel_case_with_full_defaults() {
        let command: Command = serde_json::from_str(
            r#"{"type":"scanFile","id":9,"path":"fixture.jsonl","provider":"claude"}"#,
        )
        .expect("scanFile command parses");
        match command {
            Command::ScanFile {
                id,
                path,
                provider,
                response_mode,
                include_scan_cache,
            } => {
                assert_eq!(id, 9);
                assert_eq!(path, "fixture.jsonl");
                assert!(matches!(provider, ScanWireProvider::Claude));
                assert_eq!(response_mode, ScanResponseMode::Full);
                assert!(!include_scan_cache);
            }
            other => panic!("expected scanFile command, got {other:?}"),
        }
    }

    #[test]
    fn scan_wire_does_not_yet_accept_engine_only_providers() {
        let result = serde_json::from_str::<Command>(
            r#"{"type":"scanFile","id":11,"path":"fixture.jsonl","provider":"grok"}"#,
        );
        assert!(
            result.is_err(),
            "grok must remain outside the daemon scan wire in slice 1"
        );
    }

    #[test]
    fn scan_batch_command_parses_optional_tuning_fields() {
        let command: Command = serde_json::from_str(
            r#"{"type":"scanBatch","id":10,"paths":["a.jsonl"],"provider":"codex","parallelism":8,"responseMode":"summary","includeScanCache":true}"#,
        )
        .expect("scanBatch command parses");
        match command {
            Command::ScanBatch {
                id,
                paths,
                provider,
                parallelism,
                response_mode,
                include_scan_cache,
            } => {
                assert_eq!(id, 10);
                assert_eq!(paths, vec!["a.jsonl".to_owned()]);
                assert!(matches!(provider, ScanWireProvider::Codex));
                assert_eq!(parallelism, Some(8));
                assert_eq!(response_mode, ScanResponseMode::Summary);
                assert!(include_scan_cache);
            }
            other => panic!("expected scanBatch command, got {other:?}"),
        }
    }

    #[test]
    fn usage_open_command_parses_with_optional_legacy_dir() {
        let command: Command = serde_json::from_str(
            r#"{"type":"usageOpen","id":10,"stateDir":"/state","legacyCacheDir":"/legacy"}"#,
        )
        .expect("usageOpen parses");
        match command {
            Command::UsageOpen {
                id,
                state_dir,
                legacy_cache_dir,
            } => {
                assert_eq!(id, 10);
                assert_eq!(state_dir, "/state");
                assert_eq!(legacy_cache_dir.as_deref(), Some("/legacy"));
            }
            other => panic!("expected usageOpen, got {other:?}"),
        }
        let command: Command =
            serde_json::from_str(r#"{"type":"usageFlush","id":11}"#).expect("usageFlush parses");
        assert!(matches!(command, Command::UsageFlush { id: 11 }));
    }

    #[test]
    fn usage_opened_response_shape() {
        let value = serde_json::to_value(Response::UsageOpened {
            id: 10,
            store_version: 1,
            imported_legacy_cache: true,
            scan_generation: 12,
            persisted_scan_generation: 12,
        })
        .expect("serializes");
        assert_eq!(
            value,
            json!({
                "type": "usageOpened",
                "id": 10,
                "storeVersion": 1,
                "importedLegacyCache": true,
                "scanGeneration": 12,
                "persistedScanGeneration": 12
            })
        );
    }

    #[test]
    fn usage_subscription_wire_shapes() {
        let command: Command =
            serde_json::from_str(r#"{"type":"usageSubscribe","id":15,"topics":["ingestion"]}"#)
                .expect("usageSubscribe parses");
        assert!(matches!(
            command,
            Command::UsageSubscribe { id: 15, ref topics } if topics == &vec!["ingestion".to_owned()]
        ));
        let response = serde_json::to_value(Response::UsageSubscribed {
            id: 15,
            subscription_id: 15,
        })
        .expect("usageSubscribed serializes");
        assert_eq!(
            response,
            json!({"type":"usageSubscribed","id":15,"subscriptionId":15})
        );
        let event = serde_json::to_value(Response::UsageEvent {
            subscription_id: 15,
            event: json!({"kind":"ingestionIdle","scanGeneration":45,"changedPaths":3}),
        })
        .expect("usageEvent serializes");
        assert_eq!(
            event,
            json!({
                "type":"usageEvent",
                "subscriptionId":15,
                "event":{"kind":"ingestionIdle","scanGeneration":45,"changedPaths":3}
            })
        );
        let unsubscribe: Command =
            serde_json::from_str(r#"{"type":"usageUnsubscribe","subscriptionId":15}"#)
                .expect("spec-shaped usageUnsubscribe parses without an id");
        assert!(matches!(
            unsubscribe,
            Command::UsageUnsubscribe {
                id: None,
                subscription_id: 15
            }
        ));
    }

    #[test]
    fn in_memory_kernel_round_trip() {
        // Drive the kernel over in-memory pipes: commands interleaved across actors must all be
        // answered, correlated by id.
        let input = concat!(
            r#"{"type":"hello","id":1}"#,
            "
",
            r#"{"type":"configure","id":2,"pools":[{"id":"p","provider":"claude","accounts":[]}],"accounts":[]}"#,
            "
",
            r#"{"type":"usageFlush","id":3}"#,
            "
",
            r#"{"type":"snapshotAll","id":4}"#,
            "
"
        );
        let mut output = Vec::new();
        let read =
            run_kernel(std::io::Cursor::new(input.as_bytes()), &mut output).expect("kernel runs");
        assert_eq!(read, 4);
        let text = String::from_utf8(output).expect("utf8");
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 4, "every command answered: {text}");
        let types: Vec<String> = lines
            .iter()
            .map(|line| {
                serde_json::from_str::<serde_json::Value>(line).unwrap()["type"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect();
        assert!(types.contains(&"hello".to_owned()));
        assert!(types.contains(&"ok".to_owned()));
        assert!(
            types.contains(&"error".to_owned()),
            "usageFlush without open errors"
        );
        assert!(types.contains(&"stateAll".to_owned()));
    }

    #[test]
    fn pool_turn_lease_and_model_select_wire_round_trip() {
        let input = concat!(
            r#"{"type":"configure","id":1,"pools":[{"id":"p","provider":"claude","accounts":["a","b"],"policy":"leastUsed","stickyThread":false}],"accounts":[{"id":"a","provider":"claude","enabled":true,"priority":0},{"id":"b","provider":"claude","enabled":true,"priority":1}]}"#,
            "\n",
            r#"{"type":"reportUsage","id":2,"snapshot":{"accountId":"a","windows":[{"kind":"seven_day_opus","usedFraction":1.0}],"observedAtMs":1000}}"#,
            "\n",
            r#"{"type":"select","id":3,"poolId":"p","threadId":"t1","model":"claude-opus-4-6"}"#,
            "\n",
            r#"{"type":"acquireTurn","id":4,"accountId":"b","threadId":"t1"}"#,
            "\n",
            r#"{"type":"snapshot","id":5,"poolId":"p"}"#,
            "\n",
            r#"{"type":"releaseTurn","id":6,"threadId":"t1"}"#,
            "\n",
            r#"{"type":"snapshot","id":7,"poolId":"p"}"#,
            "\n"
        );
        let mut output = Vec::new();
        let read =
            run_kernel(std::io::Cursor::new(input.as_bytes()), &mut output).expect("kernel runs");
        assert_eq!(read, 7);
        let text = String::from_utf8(output).expect("utf8");
        let parsed: Vec<Value> = text
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).expect("valid json"))
            .collect();
        assert_eq!(parsed.len(), 7);
        let by_id = |target: u64| {
            parsed
                .iter()
                .find(|v| v["id"].as_u64() == Some(target))
                .cloned()
                .expect("response id present")
        };
        assert_eq!(by_id(3)["type"], "selected");
        assert_eq!(by_id(3)["selection"]["accountId"], "b");
        assert_eq!(by_id(4)["type"], "ok");
        assert_eq!(by_id(5)["snapshot"]["pool"]["stickyThread"], false);
        assert_eq!(by_id(5)["snapshot"]["accounts"]["b"]["inFlight"], 1);
        assert_eq!(by_id(6)["type"], "ok");
        assert_eq!(by_id(7)["snapshot"]["accounts"]["b"]["inFlight"], 0);
    }
}
