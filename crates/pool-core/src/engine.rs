//! Pool selection engine: quota-window-aware account rotation with sticky
//! thread affinity, RPM/quota cooldown distinction, and error backoff.

use crate::types::*;
use std::collections::BTreeMap;

const ERROR_BACKOFF_BASE_MS: u64 = 30_000;
const ERROR_BACKOFF_MAX_MS: u64 = 30 * 60_000;
const DEFAULT_RPM_COOLDOWN_MS: u64 = 60_000;
pub const IN_FLIGHT_LEASE_TTL_MS: u64 = 30 * 60_000;
const IN_FLIGHT_LOAD_PENALTY: f64 = 0.05;

#[derive(Debug, Clone, PartialEq)]
pub struct AffinityEntry {
    pub account_id: AccountId,
    pub last_used_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolExhausted {
    pub pool_id: PoolId,
    pub thread_id: ThreadId,
    /// Earliest time any member account becomes available again, if known.
    pub next_available_at_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum SelectError {
    UnknownPool(PoolId),
    Exhausted(PoolExhausted),
}

pub type ExportedCooldowns = Vec<(AccountId, Cooldown)>;
pub type ExportedAffinity = Vec<(ThreadId, AccountId, u64)>;

#[derive(Debug, Default)]
pub struct PoolEngine {
    accounts: BTreeMap<AccountId, Account>,
    pools: BTreeMap<PoolId, Pool>,
    usage: BTreeMap<AccountId, UsageSnapshot>,
    cooldowns: BTreeMap<AccountId, Cooldown>,
    affinity: BTreeMap<ThreadId, AffinityEntry>,
    in_flight: BTreeMap<ThreadId, (AccountId, u64)>,
    rr_cursors: BTreeMap<PoolId, usize>,
}

impl PoolEngine {
    pub fn new() -> Self {
        Self::default()
    }

    /// Replace the full configuration. Existing usage/cooldown state for
    /// accounts that still exist is preserved; affinity entries pointing at
    /// removed accounts are dropped lazily during selection.
    pub fn configure(&mut self, pools: Vec<Pool>, accounts: Vec<Account>) {
        self.pools = pools.into_iter().map(|p| (p.id.clone(), p)).collect();
        self.accounts = accounts.into_iter().map(|a| (a.id.clone(), a)).collect();
    }

    pub fn upsert_account(&mut self, account: Account) {
        self.accounts.insert(account.id.clone(), account);
    }

    pub fn remove_account(&mut self, account_id: &str) {
        self.accounts.remove(account_id);
        self.usage.remove(account_id);
        self.cooldowns.remove(account_id);
        for pool in self.pools.values_mut() {
            pool.accounts.retain(|id| id != account_id);
        }
        self.affinity
            .retain(|_, entry| entry.account_id != account_id);
        self.in_flight.retain(|_, (acc, _)| acc != account_id);
    }

    pub fn report_usage(&mut self, snapshot: UsageSnapshot) {
        self.usage.insert(snapshot.account_id.clone(), snapshot);
    }

    /// Record a rate-limit/quota signal for an account.
    /// `until_ms` should be the quota reset time for Quota kind; for Rpm it
    /// defaults to a short cooldown when not provided.
    pub fn report_rate_limited(
        &mut self,
        account_id: &str,
        kind: CooldownKind,
        until_ms: Option<u64>,
        now_ms: u64,
    ) {
        let cooldown = match kind {
            CooldownKind::Rpm => Cooldown {
                kind,
                until_ms: until_ms.unwrap_or(now_ms + DEFAULT_RPM_COOLDOWN_MS),
                error_count: 0,
            },
            CooldownKind::Quota => Cooldown {
                kind,
                until_ms: until_ms.unwrap_or(now_ms + 5 * 60 * 60_000),
                error_count: 0,
            },
            CooldownKind::Error => {
                let prev = self.cooldowns.get(account_id);
                let count = prev.map(|c| c.error_count + 1).unwrap_or(1);
                let shift = count.saturating_sub(1).min(10);
                let backoff = (ERROR_BACKOFF_BASE_MS << shift).min(ERROR_BACKOFF_MAX_MS);
                Cooldown {
                    kind,
                    until_ms: now_ms + backoff,
                    error_count: count,
                }
            }
        };
        self.cooldowns.insert(account_id.to_string(), cooldown);
    }

    /// A successful turn clears error backoff. Quota/rpm cooldowns are
    /// time-based and intentionally left alone.
    pub fn report_success(&mut self, account_id: &str) {
        if matches!(
            self.cooldowns.get(account_id),
            Some(c) if c.kind == CooldownKind::Error
        ) {
            self.cooldowns.remove(account_id);
        }
    }

    pub fn release_affinity(&mut self, thread_id: &str) {
        self.affinity.remove(thread_id);
    }

    pub fn acquire_turn(&mut self, account_id: &str, thread_id: &str, now_ms: u64) {
        self.gc_in_flight(now_ms);
        self.in_flight.insert(
            thread_id.to_string(),
            (
                account_id.to_string(),
                now_ms.saturating_add(IN_FLIGHT_LEASE_TTL_MS),
            ),
        );
    }

    pub fn release_turn(&mut self, thread_id: &str) {
        self.in_flight.remove(thread_id);
    }

    pub fn in_flight_count(&self, account_id: &str) -> u32 {
        self.in_flight
            .values()
            .filter(|(acc, _)| acc == account_id)
            .count() as u32
    }

    fn in_flight_count_at(&self, account_id: &str, now_ms: u64) -> u32 {
        self.in_flight
            .values()
            .filter(|(acc, until_ms)| acc == account_id && *until_ms > now_ms)
            .count() as u32
    }

    /// Bulk-restore runtime state after a daemon restart. The server owns
    /// durable state and rehydrates cooldowns and affinity entries here.
    pub fn restore_state(&mut self, cooldowns: ExportedCooldowns, affinity: ExportedAffinity) {
        for (account_id, cooldown) in cooldowns {
            self.cooldowns.insert(account_id, cooldown);
        }
        for (thread_id, account_id, last_used_at_ms) in affinity {
            self.affinity.insert(
                thread_id,
                AffinityEntry {
                    account_id,
                    last_used_at_ms,
                },
            );
        }
    }

    /// Export live cooldowns and affinity so the server can persist them.
    pub fn export_state(&self) -> (ExportedCooldowns, ExportedAffinity) {
        let cooldowns = self
            .cooldowns
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        let affinity = self
            .affinity
            .iter()
            .map(|(t, e)| (t.clone(), e.account_id.clone(), e.last_used_at_ms))
            .collect();
        (cooldowns, affinity)
    }

    fn gc_cooldowns(&mut self, now_ms: u64) {
        self.cooldowns.retain(|_, c| c.until_ms > now_ms);
    }

    fn gc_in_flight(&mut self, now_ms: u64) {
        self.in_flight.retain(|_, (_, until_ms)| *until_ms > now_ms);
    }

    fn is_model_scoped_window(kind: &str) -> bool {
        kind.starts_with("seven_day_")
            || kind.starts_with("gemini-")
            || kind.starts_with("3p-")
            || kind.starts_with("go_")
            || kind.ends_with("PercentUsed")
    }

    fn window_matches_model(kind: &str, model: Option<&str>) -> bool {
        if !Self::is_model_scoped_window(kind) {
            return true;
        }
        let Some(raw_model) = model else {
            return false;
        };
        let normalized = raw_model.trim().to_ascii_lowercase();
        if normalized.is_empty() {
            return false;
        }
        if let Some(suffix) = kind.strip_prefix("seven_day_") {
            let bucket = suffix.to_ascii_lowercase();
            if bucket.is_empty() {
                return false;
            }
            let hyphenated = bucket.replace('_', "-");
            return normalized.contains(&bucket) || normalized.contains(&hyphenated);
        }
        if kind.starts_with("gemini-") {
            return normalized.contains("gemini");
        }
        if kind.starts_with("3p-") {
            return !normalized.contains("gemini");
        }
        if kind.starts_with("go_") {
            return normalized.starts_with("opencode-go/");
        }
        if kind.ends_with("PercentUsed") {
            let is_cursor_auto = normalized.starts_with("auto")
                || normalized.starts_with("default")
                || normalized.starts_with("grok")
                || normalized.starts_with("composer");
            return match kind {
                "totalPercentUsed" => true,
                "autoPercentUsed" => is_cursor_auto,
                "apiPercentUsed" => !is_cursor_auto,
                _ => true,
            };
        }
        false
    }

    fn effective_fraction_for_model(&self, account_id: &str, model: Option<&str>) -> f64 {
        self.usage
            .get(account_id)
            .map(|u| {
                u.windows
                    .iter()
                    .filter(|w| Self::window_matches_model(&w.kind, model))
                    .map(|w| w.used_fraction)
                    .fold(0.0f64, f64::max)
            })
            .unwrap_or(0.0)
    }

    fn effective_fraction(&self, account_id: &str) -> f64 {
        self.effective_fraction_for_model(account_id, None)
    }

    fn earliest_reset(&self, account_id: &str, model: Option<&str>) -> Option<u64> {
        self.usage.get(account_id).and_then(|u| {
            u.windows
                .iter()
                .filter(|w| Self::window_matches_model(&w.kind, model))
                .filter_map(|w| w.reset_at_ms)
                .min()
        })
    }

    fn earliest_non_exhausted_reset(
        &self,
        account_id: &str,
        threshold: f64,
        model: Option<&str>,
    ) -> Option<u64> {
        self.usage.get(account_id).and_then(|u| {
            u.windows
                .iter()
                .filter(|w| {
                    Self::window_matches_model(&w.kind, model) && w.used_fraction < threshold
                })
                .filter_map(|w| w.reset_at_ms)
                .min()
        })
    }

    fn is_eligible_for_model(
        &self,
        account: &Account,
        threshold: f64,
        model: Option<&str>,
        now_ms: u64,
    ) -> bool {
        if !account.enabled {
            return false;
        }
        if self
            .cooldowns
            .get(&account.id)
            .is_some_and(|cooldown| cooldown.until_ms > now_ms)
        {
            return false;
        }
        self.effective_fraction_for_model(&account.id, model) < threshold
    }

    fn is_eligible(&self, account: &Account, threshold: f64, now_ms: u64) -> bool {
        self.is_eligible_for_model(account, threshold, None, now_ms)
    }

    pub fn select(
        &mut self,
        pool_id: &str,
        thread_id: &str,
        now_ms: u64,
    ) -> Result<Selection, SelectError> {
        self.select_with_model(pool_id, thread_id, None, now_ms)
    }

    pub fn select_with_model(
        &mut self,
        pool_id: &str,
        thread_id: &str,
        model: Option<&str>,
        now_ms: u64,
    ) -> Result<Selection, SelectError> {
        self.gc_cooldowns(now_ms);
        self.gc_in_flight(now_ms);
        let pool = self
            .pools
            .get(pool_id)
            .cloned()
            .ok_or_else(|| SelectError::UnknownPool(pool_id.to_string()))?;

        let members: Vec<Account> = pool
            .accounts
            .iter()
            .filter_map(|id| self.accounts.get(id).cloned())
            .collect();

        let mut eligible: Vec<Account> = members
            .iter()
            .filter(|a| self.is_eligible_for_model(a, pool.exhaustion_threshold, model, now_ms))
            .cloned()
            .collect();

        // Usage only ranks accounts: paid extra usage can carry one past a full
        // window, so only the provider's own refusal, a cooldown, stops a turn.
        if eligible.is_empty() {
            eligible = members
                .iter()
                .filter(|a| self.is_eligible_for_model(a, f64::INFINITY, model, now_ms))
                .cloned()
                .collect();
        }

        if eligible.is_empty() {
            let next_available_at_ms = members
                .iter()
                .filter_map(|a| self.cooldowns.get(&a.id).map(|c| c.until_ms))
                .min();
            return Err(SelectError::Exhausted(PoolExhausted {
                pool_id: pool_id.to_string(),
                thread_id: thread_id.to_string(),
                next_available_at_ms,
            }));
        }

        // Sticky affinity: keep the thread on its account while eligible —
        // rotating every request would destroy provider-side prompt caches.
        let mut reason = SelectionReason::Policy;
        let mut left_used_fraction = None;
        let chosen: Account = if pool.sticky_thread {
            let affinity_hit = self.affinity.get(thread_id).cloned();
            if let Some(entry) = &affinity_hit {
                if let Some(acc) = eligible.iter().find(|a| a.id == entry.account_id) {
                    reason = SelectionReason::Affinity;
                    acc.clone()
                } else {
                    reason = SelectionReason::AffinityReassigned;
                    // An account switched off or taken out of the pool was not left for its usage.
                    left_used_fraction = members
                        .iter()
                        .find(|a| a.id == entry.account_id && a.enabled)
                        .map(|a| {
                            if self.cooldowns.contains_key(&a.id) {
                                1.0
                            } else {
                                self.effective_fraction_for_model(&a.id, model)
                            }
                        });
                    self.pick_by_policy(&pool, &eligible, pool_id, model, now_ms)
                }
            } else {
                self.pick_by_policy(&pool, &eligible, pool_id, model, now_ms)
            }
        } else {
            self.affinity.remove(thread_id);
            self.pick_by_policy(&pool, &eligible, pool_id, model, now_ms)
        };

        if eligible.len() == 1 && reason == SelectionReason::Policy {
            reason = SelectionReason::LastResort;
        }

        if pool.sticky_thread {
            self.affinity.insert(
                thread_id.to_string(),
                AffinityEntry {
                    account_id: chosen.id.clone(),
                    last_used_at_ms: now_ms,
                },
            );
        }

        Ok(Selection {
            pool_id: pool_id.to_string(),
            thread_id: thread_id.to_string(),
            account_id: chosen.id,
            reason,
            left_used_fraction,
        })
    }

    fn pick_by_policy(
        &mut self,
        pool: &Pool,
        eligible: &[Account],
        pool_id: &str,
        model: Option<&str>,
        now_ms: u64,
    ) -> Account {
        match pool.policy {
            SelectionPolicy::LeastUsed => eligible
                .iter()
                .min_by(|a, b| {
                    let in_flight_a = self.in_flight_count_at(&a.id, now_ms);
                    let in_flight_b = self.in_flight_count_at(&b.id, now_ms);
                    let load_a = self.effective_fraction_for_model(&a.id, model)
                        + f64::from(in_flight_a) * IN_FLIGHT_LOAD_PENALTY;
                    let load_b = self.effective_fraction_for_model(&b.id, model)
                        + f64::from(in_flight_b) * IN_FLIGHT_LOAD_PENALTY;
                    load_a
                        .partial_cmp(&load_b)
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| in_flight_a.cmp(&in_flight_b))
                        .then_with(|| {
                            self.earliest_reset(&a.id, model)
                                .unwrap_or(u64::MAX)
                                .cmp(&self.earliest_reset(&b.id, model).unwrap_or(u64::MAX))
                        })
                        .then_with(|| a.id.cmp(&b.id))
                })
                .unwrap()
                .clone(),
            SelectionPolicy::EarliestReset => eligible
                .iter()
                .min_by(|a, b| {
                    let in_flight_a = self.in_flight_count_at(&a.id, now_ms);
                    let in_flight_b = self.in_flight_count_at(&b.id, now_ms);
                    self.earliest_non_exhausted_reset(&a.id, pool.exhaustion_threshold, model)
                        .unwrap_or(u64::MAX)
                        .cmp(
                            &self
                                .earliest_non_exhausted_reset(
                                    &b.id,
                                    pool.exhaustion_threshold,
                                    model,
                                )
                                .unwrap_or(u64::MAX),
                        )
                        .then_with(|| in_flight_a.cmp(&in_flight_b))
                        .then_with(|| {
                            self.effective_fraction_for_model(&a.id, model)
                                .partial_cmp(&self.effective_fraction_for_model(&b.id, model))
                                .unwrap_or(std::cmp::Ordering::Equal)
                        })
                        .then_with(|| a.id.cmp(&b.id))
                })
                .unwrap()
                .clone(),
            SelectionPolicy::RoundRobin => {
                let mut ordered: Vec<Account> = eligible.to_vec();
                ordered.sort_by(|a, b| a.id.cmp(&b.id));
                let cursor = self.rr_cursors.entry(pool_id.to_string()).or_insert(0);
                let idx = *cursor % ordered.len();
                *cursor = cursor.wrapping_add(1);
                ordered[idx].clone()
            }
            SelectionPolicy::Priority => eligible
                .iter()
                .min_by(|a, b| {
                    let in_flight_a = self.in_flight_count_at(&a.id, now_ms);
                    let in_flight_b = self.in_flight_count_at(&b.id, now_ms);
                    a.priority
                        .cmp(&b.priority)
                        .then_with(|| in_flight_a.cmp(&in_flight_b))
                        .then_with(|| {
                            self.effective_fraction_for_model(&a.id, model)
                                .partial_cmp(&self.effective_fraction_for_model(&b.id, model))
                                .unwrap_or(std::cmp::Ordering::Equal)
                        })
                        .then_with(|| a.id.cmp(&b.id))
                })
                .unwrap()
                .clone(),
        }
    }

    /// Full state of one pool for UI rendering.
    pub fn snapshot(&self, pool_id: &str, now_ms: u64) -> Option<PoolStateSnapshot> {
        let pool = self.pools.get(pool_id)?.clone();
        let mut accounts = BTreeMap::new();
        for id in &pool.accounts {
            if let Some(account) = self.accounts.get(id) {
                let eligible = self.is_eligible(account, pool.exhaustion_threshold, now_ms);
                accounts.insert(
                    id.clone(),
                    AccountView {
                        account: account.clone(),
                        usage: self.usage.get(id).cloned(),
                        cooldown: self.cooldowns.get(id).cloned(),
                        effective_used_fraction: self.effective_fraction(id),
                        eligible,
                        in_flight: self.in_flight_count_at(id, now_ms),
                    },
                );
            }
        }
        Some(PoolStateSnapshot { pool, accounts })
    }

    pub fn affinity_account(&self, thread_id: &str) -> Option<&str> {
        self.affinity.get(thread_id).map(|e| e.account_id.as_str())
    }

    pub fn pool_ids(&self) -> impl Iterator<Item = &str> {
        self.pools.keys().map(|k| k.as_str())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(id: &str, priority: u32) -> Account {
        Account {
            id: id.to_string(),
            provider: "claude".to_string(),
            label: None,
            enabled: true,
            priority,
        }
    }

    fn pool(policy: SelectionPolicy) -> Pool {
        Pool {
            id: "p1".to_string(),
            provider: "claude".to_string(),
            accounts: vec!["a".into(), "b".into(), "c".into()],
            policy,
            exhaustion_threshold: 0.95,
            sticky_thread: true,
        }
    }

    fn usage(id: &str, fraction: f64, reset: Option<u64>) -> UsageSnapshot {
        UsageSnapshot {
            account_id: id.to_string(),
            windows: vec![WindowUsage {
                kind: "fiveHour".into(),
                used_fraction: fraction,
                reset_at_ms: reset,
            }],
            observed_at_ms: 1_000,
        }
    }

    fn engine_with(policy: SelectionPolicy) -> PoolEngine {
        let mut e = PoolEngine::new();
        e.configure(
            vec![pool(policy)],
            vec![account("a", 0), account("b", 1), account("c", 2)],
        );
        e
    }

    #[test]
    fn least_used_picks_lowest_fraction() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.report_usage(usage("a", 0.9, None));
        e.report_usage(usage("b", 0.3, None));
        e.report_usage(usage("c", 0.6, None));
        let sel = e.select("p1", "t1", 10_000).unwrap();
        assert_eq!(sel.account_id, "b");
    }

    #[test]
    fn exhausted_accounts_are_skipped() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.report_usage(usage("a", 0.99, None)); // over threshold
        e.report_usage(usage("b", 0.99, None));
        e.report_usage(usage("c", 0.5, None));
        let sel = e.select("p1", "t1", 10_000).unwrap();
        assert_eq!(sel.account_id, "c");
        assert_eq!(sel.reason, SelectionReason::LastResort);
    }

    #[test]
    fn only_cooldowns_exhaust_a_pool() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.report_usage(usage("a", 1.0, Some(50_000)));
        e.report_usage(usage("b", 0.97, Some(15_000)));
        e.report_usage(usage("c", 1.0, Some(80_000)));
        assert_eq!(e.select("p1", "t1", 10_000).unwrap().account_id, "b");

        for (id, until_ms) in [("a", 50_000), ("b", 20_000), ("c", 80_000)] {
            e.report_rate_limited(id, CooldownKind::Quota, Some(until_ms), 10_000);
        }
        match e.select("p1", "t1", 10_000) {
            Err(SelectError::Exhausted(x)) => {
                assert_eq!(x.next_available_at_ms, Some(20_000));
            }
            other => panic!("expected exhausted, got {other:?}"),
        }
    }

    #[test]
    fn affinity_sticks_across_selections() {
        let mut e = engine_with(SelectionPolicy::RoundRobin);
        let first = e.select("p1", "t1", 1_000).unwrap();
        let second = e.select("p1", "t1", 2_000).unwrap();
        assert_eq!(first.account_id, second.account_id);
        assert_eq!(second.reason, SelectionReason::Affinity);
    }

    #[test]
    fn affinity_reassigned_when_account_exhausted() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        let first = e.select("p1", "t1", 1_000).unwrap();
        assert_eq!(first.left_used_fraction, None);
        e.report_usage(usage(&first.account_id.clone(), 0.96, None));
        for id in ["a", "b", "c"] {
            if id != first.account_id {
                e.report_usage(usage(id, 0.2, None));
            }
        }
        let second = e.select("p1", "t1", 2_000).unwrap();
        assert_ne!(second.account_id, first.account_id);
        assert_eq!(second.reason, SelectionReason::AffinityReassigned);
        assert_eq!(second.left_used_fraction, Some(0.96));

        e.report_rate_limited(&second.account_id, CooldownKind::Quota, Some(90_000), 3_000);
        let third = e.select("p1", "t1", 4_000).unwrap();
        assert_eq!(third.left_used_fraction, Some(1.0));
    }

    #[test]
    fn quota_cooldown_blocks_until_reset() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.report_rate_limited("a", CooldownKind::Quota, Some(100_000), 1_000);
        let sel = e.select("p1", "t1", 2_000).unwrap();
        assert_ne!(sel.account_id, "a");
        // after the cooldown passes, a is selectable again
        e.affinity.clear();
        let mut engine_sel_ok = false;
        for _ in 0..5 {
            if e.select("p1", "tx", 200_000).unwrap().account_id == "a" {
                engine_sel_ok = true;
                break;
            }
            e.release_affinity("tx");
        }
        assert!(engine_sel_ok);
    }

    #[test]
    fn error_backoff_grows_exponentially() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.report_rate_limited("a", CooldownKind::Error, None, 1_000);
        let first = e.cooldowns.get("a").unwrap().until_ms;
        assert_eq!(first, 1_000 + ERROR_BACKOFF_BASE_MS);
        e.report_rate_limited("a", CooldownKind::Error, None, 2_000);
        let second = e.cooldowns.get("a").unwrap().until_ms;
        assert_eq!(second, 2_000 + ERROR_BACKOFF_BASE_MS * 2);
    }

    #[test]
    fn success_clears_error_backoff() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.report_rate_limited("a", CooldownKind::Error, None, 1_000);
        e.report_success("a");
        assert!(!e.cooldowns.contains_key("a"));
    }

    #[test]
    fn round_robin_rotates_across_threads() {
        let mut e = engine_with(SelectionPolicy::RoundRobin);
        let s1 = e.select("p1", "t1", 1_000).unwrap().account_id;
        let s2 = e.select("p1", "t2", 1_000).unwrap().account_id;
        let s3 = e.select("p1", "t3", 1_000).unwrap().account_id;
        assert_ne!(s1, s2);
        assert_ne!(s2, s3);
        assert_ne!(s1, s3);
    }

    #[test]
    fn priority_prefers_lower_number() {
        let mut e = engine_with(SelectionPolicy::Priority);
        e.report_usage(usage("a", 0.1, None));
        e.report_usage(usage("c", 0.0, None));
        // c has least usage but a has best priority (0)
        let sel = e.select("p1", "t1", 1_000).unwrap();
        assert_eq!(sel.account_id, "a");
    }

    #[test]
    fn disabled_accounts_never_selected() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        let mut disabled = account("a", 0);
        disabled.enabled = false;
        e.upsert_account(disabled);
        for id in ["b", "c"] {
            e.report_usage(usage(id, 0.8, None));
        }
        e.report_usage(usage("a", 0.0, None));
        let sel = e.select("p1", "t1", 1_000).unwrap();
        assert_ne!(sel.account_id, "a");
    }

    #[test]
    fn earliest_reset_prefers_soonest_reset() {
        let mut e = engine_with(SelectionPolicy::EarliestReset);
        e.report_usage(usage("a", 0.5, Some(90_000)));
        e.report_usage(usage("b", 0.5, Some(30_000)));
        e.report_usage(usage("c", 0.5, Some(60_000)));
        let sel = e.select("p1", "t1", 1_000).unwrap();
        assert_eq!(sel.account_id, "b");
    }

    #[test]
    fn rpm_cooldown_is_short() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.report_rate_limited("a", CooldownKind::Rpm, None, 1_000);
        let until = e.cooldowns.get("a").unwrap().until_ms;
        assert_eq!(until, 1_000 + DEFAULT_RPM_COOLDOWN_MS);
    }

    #[test]
    fn restore_export_roundtrips_state() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.report_rate_limited("a", CooldownKind::Quota, Some(100_000), 1_000);
        e.select("p1", "t1", 2_000).unwrap();
        let (cooldowns, affinity) = e.export_state();
        assert_eq!(cooldowns.len(), 1);
        assert_eq!(affinity.len(), 1);

        let mut fresh = engine_with(SelectionPolicy::LeastUsed);
        fresh.restore_state(cooldowns, affinity);
        let (cooldowns2, affinity2) = fresh.export_state();
        assert_eq!(cooldowns2.len(), 1);
        assert_eq!(affinity2.len(), 1);
        // restored affinity keeps the thread on the same account
        let sel = fresh.select("p1", "t1", 3_000).unwrap();
        assert_eq!(sel.reason, SelectionReason::Affinity);
        // restored cooldown still excludes account a
        assert_ne!(sel.account_id, "a");
    }

    #[test]
    fn sticky_thread_false_reselects_without_pinning_affinity() {
        let mut e = PoolEngine::new();
        let mut p = pool(SelectionPolicy::LeastUsed);
        p.sticky_thread = false;
        e.configure(
            vec![p],
            vec![account("a", 0), account("b", 1), account("c", 2)],
        );
        // Seed a stale affinity entry for t1 to confirm sticky_thread=false ignores and removes it.
        e.restore_state(vec![], vec![("t1".into(), "c".into(), 1_000)]);
        e.report_usage(usage("a", 0.2, None));
        e.report_usage(usage("b", 0.5, None));
        e.report_usage(usage("c", 0.8, None));

        let first = e.select("p1", "t1", 2_000).unwrap();
        assert_eq!(first.account_id, "a");
        assert_eq!(first.reason, SelectionReason::Policy);
        assert_eq!(e.affinity_account("t1"), None);

        // Once b becomes less used, the same thread switches immediately without sticking to a.
        e.report_usage(usage("a", 0.7, None));
        e.report_usage(usage("b", 0.1, None));
        let second = e.select("p1", "t1", 3_000).unwrap();
        assert_eq!(second.account_id, "b");
        assert_eq!(second.reason, SelectionReason::Policy);
        assert_eq!(e.affinity_account("t1"), None);
    }

    #[test]
    fn in_flight_spreads_concurrent_swarm_across_accounts_and_releases() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        // All accounts start at 0% usage.
        let s1 = e.select("p1", "swarm-1", 10_000).unwrap();
        e.acquire_turn(&s1.account_id, "swarm-1", 10_000);
        let s2 = e.select("p1", "swarm-2", 10_000).unwrap();
        e.acquire_turn(&s2.account_id, "swarm-2", 10_000);
        let s3 = e.select("p1", "swarm-3", 10_000).unwrap();
        e.acquire_turn(&s3.account_id, "swarm-3", 10_000);

        let mut picked = vec![
            s1.account_id.clone(),
            s2.account_id.clone(),
            s3.account_id.clone(),
        ];
        picked.sort();
        assert_eq!(picked, vec!["a", "b", "c"]);

        let snap = e.snapshot("p1", 10_000).unwrap();
        for id in ["a", "b", "c"] {
            assert_eq!(snap.accounts[id].in_flight, 1);
            assert_eq!(e.in_flight_count(id), 1);
        }

        // Releasing swarm-2 frees its account so the next turn lands there first.
        e.release_turn("swarm-2");
        assert_eq!(e.in_flight_count(&s2.account_id), 0);
        let s4 = e.select("p1", "swarm-4", 10_500).unwrap();
        assert_eq!(s4.account_id, s2.account_id);

        // Removing an account cleans up its in-flight leases as well.
        e.remove_account(&s1.account_id);
        assert_eq!(e.in_flight_count(&s1.account_id), 0);
    }

    #[test]
    fn in_flight_lease_expires_after_ttl() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.acquire_turn("a", "t-stale", 10_000);
        let before_expiry = 10_000 + IN_FLIGHT_LEASE_TTL_MS - 1;
        let at_expiry = 10_000 + IN_FLIGHT_LEASE_TTL_MS;

        assert_eq!(
            e.snapshot("p1", before_expiry).unwrap().accounts["a"].in_flight,
            1
        );
        assert_eq!(
            e.snapshot("p1", at_expiry).unwrap().accounts["a"].in_flight,
            0
        );

        // Selection at expiry runs gc_in_flight and picks "a" again (alphabetical tiebreak).
        let sel = e.select("p1", "t-fresh", at_expiry).unwrap();
        assert_eq!(sel.account_id, "a");
        assert_eq!(e.in_flight_count("a"), 0);
    }

    #[test]
    fn model_scoped_windows_isolate_by_model() {
        let mut e = engine_with(SelectionPolicy::LeastUsed);
        e.report_usage(UsageSnapshot {
            account_id: "a".into(),
            windows: vec![
                WindowUsage {
                    kind: "fiveHour".into(),
                    used_fraction: 0.1,
                    reset_at_ms: None,
                },
                WindowUsage {
                    kind: "seven_day_opus".into(),
                    used_fraction: 1.0,
                    reset_at_ms: Some(90_000),
                },
                WindowUsage {
                    kind: "seven_day_sonnet".into(),
                    used_fraction: 0.1,
                    reset_at_ms: Some(90_000),
                },
            ],
            observed_at_ms: 1_000,
        });
        e.report_usage(UsageSnapshot {
            account_id: "b".into(),
            windows: vec![
                WindowUsage {
                    kind: "fiveHour".into(),
                    used_fraction: 0.2,
                    reset_at_ms: None,
                },
                WindowUsage {
                    kind: "seven_day_opus".into(),
                    used_fraction: 0.2,
                    reset_at_ms: Some(90_000),
                },
                WindowUsage {
                    kind: "seven_day_sonnet".into(),
                    used_fraction: 0.99,
                    reset_at_ms: Some(90_000),
                },
            ],
            observed_at_ms: 1_000,
        });
        e.report_usage(usage("c", 0.6, None));

        // Opus avoids account a (seven_day_opus=1.0) and selects b.
        let opus_sel = e
            .select_with_model("p1", "t-opus", Some("claude-opus-4-6"), 10_000)
            .unwrap();
        assert_eq!(opus_sel.account_id, "b");

        // Sonnet ignores a's seven_day_opus and selects a (0.1 vs b's 0.99 and c's 0.6).
        let sonnet_sel = e
            .select_with_model("p1", "t-sonnet", Some("claude-sonnet-4-6"), 10_000)
            .unwrap();
        assert_eq!(sonnet_sel.account_id, "a");

        // Unspecified model evaluates only account-wide windows, so a stays eligible (0.1).
        let generic_sel = e.select("p1", "t-generic", 10_000).unwrap();
        assert_eq!(generic_sel.account_id, "a");

        // Antigravity & OpenCode Go window isolation.
        e.report_usage(UsageSnapshot {
            account_id: "a".into(),
            windows: vec![
                WindowUsage {
                    kind: "gemini-5h".into(),
                    used_fraction: 1.0,
                    reset_at_ms: None,
                },
                WindowUsage {
                    kind: "3p-5h".into(),
                    used_fraction: 0.1,
                    reset_at_ms: None,
                },
                WindowUsage {
                    kind: "go_weekly".into(),
                    used_fraction: 1.0,
                    reset_at_ms: None,
                },
            ],
            observed_at_ms: 2_000,
        });
        e.report_usage(usage("b", 0.4, None));
        assert_eq!(
            e.select_with_model("p1", "t-gemini", Some("gemini-2.5-pro"), 10_000)
                .unwrap()
                .account_id,
            "b"
        );
        assert_eq!(
            e.select_with_model("p1", "t-3p", Some("claude-sonnet-4-6"), 10_000)
                .unwrap()
                .account_id,
            "a"
        );
        assert_eq!(
            e.select_with_model("p1", "t-go", Some("opencode-go/model"), 10_000)
                .unwrap()
                .account_id,
            "b"
        );
    }

    #[test]
    fn earliest_reset_ignores_exhausted_windows_and_breaks_ties_by_in_flight() {
        let mut e = PoolEngine::new();
        let mut p = pool(SelectionPolicy::EarliestReset);
        p.accounts = vec!["a".into(), "b".into(), "c".into()];
        e.configure(
            vec![p],
            vec![account("a", 0), account("b", 0), account("c", 0)],
        );
        // All accounts exceed threshold on fiveHour so fallback pool runs,
        // but account a has an exhausted window at 10_000 and no remaining window,
        // while b and c have remaining sevenDay capacity resetting at 50_000.
        e.report_usage(UsageSnapshot {
            account_id: "a".into(),
            windows: vec![
                WindowUsage {
                    kind: "fiveHour".into(),
                    used_fraction: 1.0,
                    reset_at_ms: Some(10_000),
                },
                WindowUsage {
                    kind: "sevenDay".into(),
                    used_fraction: 0.99,
                    reset_at_ms: Some(20_000),
                },
            ],
            observed_at_ms: 1_000,
        });
        e.report_usage(UsageSnapshot {
            account_id: "b".into(),
            windows: vec![
                WindowUsage {
                    kind: "fiveHour".into(),
                    used_fraction: 0.96,
                    reset_at_ms: Some(40_000),
                },
                WindowUsage {
                    kind: "sevenDay".into(),
                    used_fraction: 0.5,
                    reset_at_ms: Some(50_000),
                },
            ],
            observed_at_ms: 1_000,
        });
        e.report_usage(UsageSnapshot {
            account_id: "c".into(),
            windows: vec![
                WindowUsage {
                    kind: "fiveHour".into(),
                    used_fraction: 0.96,
                    reset_at_ms: Some(40_000),
                },
                WindowUsage {
                    kind: "sevenDay".into(),
                    used_fraction: 0.5,
                    reset_at_ms: Some(50_000),
                },
            ],
            observed_at_ms: 1_000,
        });
        e.acquire_turn("b", "t-active", 5_000);

        // b and c beat a (which has no non-exhausted window), and c beats b via lower in_flight.
        let sel = e.select("p1", "t-new", 5_000).unwrap();
        assert_eq!(sel.account_id, "c");
    }

    #[test]
    fn priority_policy_breaks_ties_by_in_flight() {
        let mut e = PoolEngine::new();
        e.configure(
            vec![pool(SelectionPolicy::Priority)],
            vec![account("a", 0), account("b", 0), account("c", 1)],
        );
        e.acquire_turn("a", "t-active", 5_000);
        let sel = e.select("p1", "t-new", 5_000).unwrap();
        assert_eq!(sel.account_id, "b");
    }
}
