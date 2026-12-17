//! Pool selection engine: quota-window-aware account rotation with sticky
//! thread affinity, RPM/quota cooldown distinction, and error backoff.

use crate::types::*;
use std::collections::BTreeMap;

const ERROR_BACKOFF_BASE_MS: u64 = 30_000;
const ERROR_BACKOFF_MAX_MS: u64 = 30 * 60_000;
const DEFAULT_RPM_COOLDOWN_MS: u64 = 60_000;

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

    fn effective_fraction(&self, account_id: &str) -> f64 {
        self.usage
            .get(account_id)
            .map(|u| {
                u.windows
                    .iter()
                    .map(|w| w.used_fraction)
                    .fold(0.0f64, f64::max)
            })
            .unwrap_or(0.0)
    }

    fn earliest_reset(&self, account_id: &str) -> Option<u64> {
        self.usage
            .get(account_id)
            .and_then(|u| u.windows.iter().filter_map(|w| w.reset_at_ms).min())
    }

    fn is_eligible(&self, account: &Account, threshold: f64, now_ms: u64) -> bool {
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
        self.effective_fraction(&account.id) < threshold
    }

    pub fn select(
        &mut self,
        pool_id: &str,
        thread_id: &str,
        now_ms: u64,
    ) -> Result<Selection, SelectError> {
        self.gc_cooldowns(now_ms);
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
            .filter(|a| self.is_eligible(a, pool.exhaustion_threshold, now_ms))
            .cloned()
            .collect();

        // Usage only ranks accounts: paid extra usage can carry one past a full
        // window, so only the provider's own refusal, a cooldown, stops a turn.
        if eligible.is_empty() {
            eligible = members
                .iter()
                .filter(|a| self.is_eligible(a, f64::INFINITY, now_ms))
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
        let affinity_hit = self.affinity.get(thread_id).cloned();
        let mut reason = SelectionReason::Policy;
        let chosen: Account = if let Some(entry) = &affinity_hit {
            if let Some(acc) = eligible.iter().find(|a| a.id == entry.account_id) {
                reason = SelectionReason::Affinity;
                acc.clone()
            } else {
                reason = SelectionReason::AffinityReassigned;
                self.pick_by_policy(&pool, &eligible, pool_id)
            }
        } else {
            self.pick_by_policy(&pool, &eligible, pool_id)
        };

        if eligible.len() == 1 && reason == SelectionReason::Policy {
            reason = SelectionReason::LastResort;
        }

        self.affinity.insert(
            thread_id.to_string(),
            AffinityEntry {
                account_id: chosen.id.clone(),
                last_used_at_ms: now_ms,
            },
        );

        Ok(Selection {
            pool_id: pool_id.to_string(),
            thread_id: thread_id.to_string(),
            account_id: chosen.id,
            reason,
        })
    }

    fn pick_by_policy(&mut self, pool: &Pool, eligible: &[Account], pool_id: &str) -> Account {
        match pool.policy {
            SelectionPolicy::LeastUsed => eligible
                .iter()
                .min_by(|a, b| {
                    self.effective_fraction(&a.id)
                        .partial_cmp(&self.effective_fraction(&b.id))
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| {
                            self.earliest_reset(&a.id)
                                .unwrap_or(u64::MAX)
                                .cmp(&self.earliest_reset(&b.id).unwrap_or(u64::MAX))
                        })
                        .then_with(|| a.id.cmp(&b.id))
                })
                .unwrap()
                .clone(),
            SelectionPolicy::EarliestReset => eligible
                .iter()
                .min_by(|a, b| {
                    self.earliest_reset(&a.id)
                        .unwrap_or(u64::MAX)
                        .cmp(&self.earliest_reset(&b.id).unwrap_or(u64::MAX))
                        .then_with(|| {
                            self.effective_fraction(&a.id)
                                .partial_cmp(&self.effective_fraction(&b.id))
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
                    a.priority
                        .cmp(&b.priority)
                        .then_with(|| {
                            self.effective_fraction(&a.id)
                                .partial_cmp(&self.effective_fraction(&b.id))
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
        e.report_usage(usage(&first.account_id.clone(), 1.0, None));
        for id in ["a", "b", "c"] {
            if id != first.account_id {
                e.report_usage(usage(id, 0.2, None));
            }
        }
        let second = e.select("p1", "t1", 2_000).unwrap();
        assert_ne!(second.account_id, first.account_id);
        assert_eq!(second.reason, SelectionReason::AffinityReassigned);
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
}
