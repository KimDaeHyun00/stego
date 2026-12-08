//! stego-poold: stdio JSON-lines daemon exposing the pool selection engine and
//! high-performance transcript scanning.
//!
//! Protocol mirrors native/resource-monitor conventions: one JSON object per
//! line in each direction, camelCase fields, `type`-tagged commands and
//! responses, monotonic `id` echo for request/response correlation.

use serde::{Deserialize, Serialize};
use std::io::{BufRead, BufWriter, Write};
use std::time::{SystemTime, UNIX_EPOCH};
use stego_pool_core::engine::PoolEngine;
use stego_pool_core::scan::{
    ScanBatchEntry, ScanDocument, ScanOptions, ScanResponseMode, scan_batch, scan_path,
};
use stego_pool_core::types::*;
use transcript_scan::Provider;

const PROTOCOL_VERSION: u32 = 1;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

// Slice 1 adds grok/pi/muse to the portable transcript-scan engine, but the daemon scan wire is not
// part of that slice. Keep this separate wire enum so an internal Provider enum extension cannot
// accidentally widen the production daemon contract.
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
    Error {
        id: u64,
        message: String,
    },
}

fn handle(engine: &mut PoolEngine, command: Command) -> Response {
    match command {
        Command::Hello { id } => Response::Hello {
            id,
            protocol_version: PROTOCOL_VERSION,
            capabilities: vec!["pool", "scan", "scan-cache"],
        },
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
            Err(stego_pool_core::engine::SelectError::Exhausted(x)) => Response::Exhausted {
                id,
                pool_id: x.pool_id,
                thread_id: x.thread_id,
                next_available_at_ms: x.next_available_at_ms,
            },
            Err(stego_pool_core::engine::SelectError::UnknownPool(p)) => Response::Error {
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
            match scan_path(&path, provider.into(), options) {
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
            match scan_batch(&paths, provider.into(), parallelism, options) {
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
    }
}

fn main() {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    // Scan batches can be multi-megabyte single-line responses. A larger buffer avoids turning
    // JSON serialization into thousands of small pipe writes while preserving the flush-per-line
    // response contract.
    let mut out = BufWriter::with_capacity(1024 * 1024, stdout.lock());
    let mut engine = PoolEngine::new();

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(l) => l,
            Err(_) => break,
        };
        if line.trim().is_empty() {
            continue;
        }
        let response = match serde_json::from_str::<Command>(&line) {
            Ok(command) => handle(&mut engine, command),
            Err(err) => Response::Error {
                id: 0,
                message: format!("invalid command: {err}"),
            },
        };
        if serde_json::to_writer(&mut out, &response).is_err() {
            break;
        }
        if out.write_all(b"\n").is_err() || out.flush().is_err() {
            break;
        }
    }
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
            capabilities: vec!["pool", "scan", "scan-cache"],
        })
        .expect("response serializes");
        assert_eq!(
            value,
            json!({
                "type":"hello",
                "id":7,
                "protocolVersion":1,
                "capabilities":["pool","scan","scan-cache"]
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
}
