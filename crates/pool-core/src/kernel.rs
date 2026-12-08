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

use std::io::{BufRead, Write};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::engine::PoolEngine;
use crate::legacy_import::import_legacy_cache;
use crate::scan::{ScanBatchEntry, ScanDocument, ScanOptions, ScanResponseMode};
use crate::types::*;
use crate::usage_aggregate::{
    AggregateFile, AggregateRecord, AggregateSource, UsageAggregateInput, aggregate_sources,
    resolve_model_aliases,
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
enum ScanWireProvider {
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

#[derive(Debug, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Command {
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

// Responses are serialized immediately after construction; enum size is not a hot-path cost here.
#[allow(clippy::large_enum_variant)]
#[derive(Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Response {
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
        } => match engine.select(&pool_id, &thread_id, now_ms()) {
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

    fn transcript_aggregate_sources(&self, snapshot: &PreparedSnapshot) -> Vec<AggregateSource> {
        let cutoff = snapshot.window_start_ms.max(snapshot.retention_cutoff_ms);
        snapshot
            .sources
            .iter()
            .map(|scanned| {
                let provider = scanned.provider.as_str().to_owned();
                let mut files = Vec::new();
                let mut live = std::collections::HashSet::new();
                if let Some(scanned_files) = &scanned.files {
                    for file in scanned_files {
                        live.insert(file.path.clone());
                        let (records, malformed) = self
                            .ingestion
                            .files
                            .get(&file.path)
                            .filter(|entry| entry.provider == scanned.provider)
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
                                (
                                    file.records
                                        .iter()
                                        .map(|record| {
                                            AggregateRecord::from_payload(&provider, record)
                                        })
                                        .collect(),
                                    file.malformed_records.clone(),
                                )
                            });
                        files.push(AggregateFile {
                            path: file.path.clone(),
                            records,
                            malformed_records: malformed,
                        });
                    }
                }
                for (path, entry) in self.ingestion.files.iter() {
                    if entry.provider == scanned.provider
                        && entry.mtime_ms >= cutoff
                        && !live.contains(path)
                        && file_parent_within(path, &scanned.dir)
                    {
                        files.push(AggregateFile {
                            path: path.clone(),
                            records: entry
                                .records
                                .iter()
                                .chain(entry.tail_records.iter())
                                .map(|record| AggregateRecord::from_payload(&provider, record))
                                .collect(),
                            malformed_records: entry.malformed_records.clone(),
                        });
                    }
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
                    // Missing directories still contribute retained deleted history; `files` is
                    // aggregation input here, not the live-walk wire shape.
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
        let mut sources = self.transcript_aggregate_sources(&snapshot);
        for external in &external_sources {
            match self.decode_external_source(external) {
                Ok(source) => sources.push(source),
                Err(message) => return Response::Error { id, message },
            }
        }
        let overrides =
            create_override_rate_table(pricing.get("priceOverrides").unwrap_or(&Value::Null));
        let aliases = resolve_model_aliases(pricing.get("modelAliases"));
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

    fn handle_watch_message(
        &mut self,
        message: WatchMessage,
        write_tx: &crossbeam_channel::Sender<String>,
    ) {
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

    fn process_timers(&mut self, write_tx: &crossbeam_channel::Sender<String>) {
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

    fn emit_event(&self, write_tx: &crossbeam_channel::Sender<String>, event: Value) {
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

fn run_usage_actor(
    usage_rx: crossbeam_channel::Receiver<Command>,
    write_tx: crossbeam_channel::Sender<String>,
) {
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
    }
}

fn serialize_response(response: &Response) -> Option<String> {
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
    let (write_tx, write_rx) = crossbeam_channel::unbounded::<String>();
    let stdout_failed = Arc::new(AtomicBool::new(false));

    let mut lines_read = 0u64;
    std::thread::scope(|scope| {
        // stdout writer: the only writer. Responses arrive pre-serialized so slow JSON encoding
        // never serializes actors behind the writer thread.
        let writer_flag = Arc::clone(&stdout_failed);
        let writer = scope.spawn(move || {
            let mut output = output;
            for line in write_rx.iter() {
                let failed = output
                    .write_all(line.as_bytes())
                    .and_then(|()| output.write_all(b"\n"))
                    .and_then(|()| output.flush())
                    .is_err();
                if failed {
                    writer_flag.store(true, Ordering::SeqCst);
                    // Keep draining so senders can finish their current command and observe EOF
                    // shutdown; nobody is reading the output either way.
                }
            }
        });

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
        let _ = pool.join();
        let _ = scan.join();
        let _ = usage.join();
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
            ],
        })
        .expect("response serializes");
        assert_eq!(
            value,
            json!({
                "type":"hello",
                "id":7,
                "protocolVersion":1,
                "capabilities":["pool","scan","scan-cache","usage","usage-incremental","usage-summary"]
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
}
