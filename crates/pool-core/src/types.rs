//! Core domain types for Stego account pools.
//!
//! All timestamps are unix epoch milliseconds. All wire types use camelCase
//! to match the TypeScript server that drives this engine over stdio.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type AccountId = String;
pub type PoolId = String;
pub type ThreadId = String;

/// One quota/usage window as reported by a provider, normalized.
/// `kind` examples: "fiveHour", "sevenDay", "weekly", "monthly", "rpm".
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowUsage {
    pub kind: String,
    /// Fraction of the window budget consumed, 0.0..=1.0 (may exceed 1.0 when over).
    #[serde(default)]
    pub used_fraction: f64,
    /// When this window resets, if known.
    #[serde(default)]
    pub reset_at_ms: Option<u64>,
}

/// Point-in-time usage observation for one account.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageSnapshot {
    pub account_id: AccountId,
    #[serde(default)]
    pub windows: Vec<WindowUsage>,
    /// When this observation was taken.
    pub observed_at_ms: u64,
}

/// Why an account is cooling down. RPM limits are short and must NOT be
/// treated like quota exhaustion (prompt-cache-preserving rotation depends
/// on the distinction).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CooldownKind {
    /// Per-minute rate limit; short cooldown.
    Rpm,
    /// A quota window (5h/7d/weekly) is exhausted; cool down until reset.
    Quota,
    /// Generic error backoff; exponential.
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cooldown {
    pub kind: CooldownKind,
    pub until_ms: u64,
    /// Consecutive error count driving exponential backoff for Error kind.
    #[serde(default)]
    pub error_count: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub enum SelectionPolicy {
    /// Pick the eligible account with the lowest current usage fraction.
    #[default]
    LeastUsed,
    /// Pick the eligible account whose quota resets soonest (spend the
    /// soon-to-renew budget first).
    EarliestReset,
    /// Rotate through eligible accounts in stable order.
    RoundRobin,
    /// Lowest priority number first; ties broken by least used.
    Priority,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: AccountId,
    /// Provider key, e.g. "claude", "codex", "antigravity", "gemini".
    pub provider: String,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// Lower is more preferred under the Priority policy.
    #[serde(default)]
    pub priority: u32,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pool {
    pub id: PoolId,
    pub provider: String,
    #[serde(default)]
    pub accounts: Vec<AccountId>,
    #[serde(default)]
    pub policy: SelectionPolicy,
    /// Usage fraction at or above which an account counts as exhausted and
    /// serves only when no other member has room.
    /// TeamClaude uses ~0.98; we default to 0.95 to leave headroom for
    /// in-flight turns.
    #[serde(default = "default_threshold")]
    pub exhaustion_threshold: f64,
    /// Keep a thread pinned to its assigned account while eligible (prompt-cache friendly).
    #[serde(default = "default_true")]
    pub sticky_thread: bool,
}

fn default_threshold() -> f64 {
    0.95
}

/// Why this account was chosen — surfaced to the UI so rotation is
/// never a mystery.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SelectionReason {
    /// Sticky thread affinity preserved (prompt-cache friendly).
    Affinity,
    /// Affinity account was ineligible; reassigned by policy.
    AffinityReassigned,
    /// Fresh selection by pool policy.
    Policy,
    /// Only one eligible account existed.
    LastResort,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Selection {
    pub pool_id: PoolId,
    pub thread_id: ThreadId,
    pub account_id: AccountId,
    pub reason: SelectionReason,
    /// On `AffinityReassigned`: how full the account the thread left was, 1.0 while it cools down.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub left_used_fraction: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolStateSnapshot {
    pub pool: Pool,
    pub accounts: BTreeMap<AccountId, AccountView>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountView {
    pub account: Account,
    #[serde(default)]
    pub usage: Option<UsageSnapshot>,
    #[serde(default)]
    pub cooldown: Option<Cooldown>,
    /// Effective usage fraction: max across windows.
    pub effective_used_fraction: f64,
    /// Whether the account is enabled, not cooling down, and below the threshold.
    pub eligible: bool,
    /// Active non-expired in-flight turn leases currently assigned to this account.
    #[serde(default)]
    pub in_flight: u32,
}
