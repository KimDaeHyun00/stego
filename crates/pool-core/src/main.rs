//! stego-poold: stdio JSON-lines daemon exposing the pool selection engine.
//!
//! Protocol mirrors native/resource-monitor conventions: one JSON object per
//! line in each direction, camelCase fields, `type`-tagged commands and
//! responses, monotonic `id` echo for request/response correlation.

use serde::{Deserialize, Serialize};
use stego_pool_core::engine::PoolEngine;
use stego_pool_core::types::*;
use std::io::{BufRead, BufWriter, Write};
use std::time::{SystemTime, UNIX_EPOCH};

const PROTOCOL_VERSION: u32 = 1;

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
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

#[derive(Debug, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Response {
    Hello {
        id: u64,
        protocol_version: u32,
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
                    .map(|(thread_id, account_id, last_used_at_ms)| AffinityWireEntry {
                        thread_id,
                        account_id,
                        last_used_at_ms,
                    })
                    .collect(),
            }
        }
    }
}

fn main() {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = BufWriter::new(stdout.lock());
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
