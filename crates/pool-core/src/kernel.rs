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
use std::time::{SystemTime, UNIX_EPOCH};

use crate::engine::PoolEngine;
use crate::legacy_import::import_legacy_cache;
use crate::scan::{ScanBatchEntry, ScanDocument, ScanOptions, ScanResponseMode};
use crate::types::*;
use crate::usage_store::{STORE_SCHEMA_VERSION, UsageStore};
use serde::{Deserialize, Serialize};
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
        | Command::UsageFlush { id } => *id,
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

/// The usage actor: sole owner of the scan-cache store. In this slice the only mutations are the
/// one-shot legacy import, so the in-memory scan generation can never run ahead of the persisted
/// generation after `usageOpen` completes; the flush machinery is nevertheless real.
struct UsageActor {
    store: Option<UsageStore>,
    scan_generation: u64,
}

impl UsageActor {
    fn new() -> Self {
        UsageActor {
            store: None,
            scan_generation: 0,
        }
    }

    fn handle(&mut self, command: Command) -> Response {
        match command {
            Command::UsageOpen {
                id,
                state_dir,
                legacy_cache_dir,
            } => self.open(id, &state_dir, legacy_cache_dir.as_deref()),
            Command::UsageFlush { id } => self.flush(id),
            other => Response::Error {
                id: command_id(&other),
                message: "command is not a usage command".to_owned(),
            },
        }
    }

    fn open(&mut self, id: u64, state_dir: &str, legacy_cache_dir: Option<&str>) -> Response {
        // A repeated usageOpen replaces the store (rehydrate after respawn semantics); dropping
        // the previous store closes its SQLite handle before the new one opens.
        self.store = None;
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

    fn flush(&mut self, id: u64) -> Response {
        let Some(store) = self.store.as_mut() else {
            return Response::Error {
                id,
                message: "usage store is not open".to_owned(),
            };
        };
        // Slice 2 has no post-import mutation commands, so memory and persisted generations
        // cannot diverge; persist_generation still makes the flush transaction real.
        if let Err(error) = store.persist_generation(self.scan_generation) {
            return Response::Error {
                id,
                message: format!("failed to flush usage scan cache: {error}"),
            };
        }
        let persisted = store.persisted_scan_generation().unwrap_or(0);
        Response::UsageFlushed {
            id,
            scan_generation: self.scan_generation,
            persisted_scan_generation: persisted,
        }
    }
}

fn quarantine_store_image(state_dir: &std::path::Path) {
    let path = state_dir.join(crate::usage_store::STORE_FILE_NAME);
    if path.exists() {
        let _ = std::fs::rename(
            &path,
            state_dir.join(format!(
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
        Command::UsageOpen { .. } | Command::UsageFlush { .. } => Dispatch::Usage(command),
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

        // Usage actor: sole owner of the scan-cache store.
        let usage_write = write_tx.clone();
        let usage = scope.spawn(move || {
            let mut actor = UsageActor::new();
            for command in usage_rx.iter() {
                let response = actor.handle(command);
                if let Some(line) = serialize_response(&response)
                    && usage_write.send(line).is_err()
                {
                    break;
                }
            }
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
                            capabilities: vec!["pool", "scan", "scan-cache", "usage"],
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
            capabilities: vec!["pool", "scan", "scan-cache", "usage"],
        })
        .expect("response serializes");
        assert_eq!(
            value,
            json!({
                "type":"hello",
                "id":7,
                "protocolVersion":1,
                "capabilities":["pool","scan","scan-cache","usage"]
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
