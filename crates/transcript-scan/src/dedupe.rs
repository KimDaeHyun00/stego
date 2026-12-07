use std::collections::HashMap;

use crate::types::{UsageRecord, UsageTokenTotals};

/// Port of mergeUsageCopies in usageAggregation.ts. Token channels and the optional split are
/// merged by maximum; all identity-like fields intentionally remain those of the first copy.
pub fn merge_usage_copies(held: &UsageRecord, copy: &UsageRecord) -> UsageRecord {
    let a = &held.totals;
    let b = &copy.totals;
    let reported_cost_usd = match (held.reported_cost_usd, copy.reported_cost_usd) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    };
    let held_model_calls = held.model_calls.unwrap_or(0);
    let copy_model_calls = copy.model_calls.unwrap_or(0);
    let model_calls = held_model_calls.max(copy_model_calls);

    if b.uncached_input_tokens <= a.uncached_input_tokens
        && b.cached_input_tokens <= a.cached_input_tokens
        && b.cache_creation_tokens <= a.cache_creation_tokens
        && b.output_tokens <= a.output_tokens
        && b.reasoning_tokens <= a.reasoning_tokens
        && copy.cache_creation1h_tokens.unwrap_or(0) <= held.cache_creation1h_tokens.unwrap_or(0)
        && copy_model_calls <= held_model_calls
        && reported_cost_usd == held.reported_cost_usd
    {
        return held.clone();
    }

    let cache_creation1h_tokens = held
        .cache_creation1h_tokens
        .unwrap_or(0)
        .max(copy.cache_creation1h_tokens.unwrap_or(0));
    let mut merged = held.clone();
    merged.cache_creation1h_tokens =
        (cache_creation1h_tokens > 0).then_some(cache_creation1h_tokens);
    merged.model_calls = (model_calls > 1).then_some(model_calls);
    merged.totals = UsageTokenTotals {
        uncached_input_tokens: a.uncached_input_tokens.max(b.uncached_input_tokens),
        cached_input_tokens: a.cached_input_tokens.max(b.cached_input_tokens),
        cache_creation_tokens: a.cache_creation_tokens.max(b.cache_creation_tokens),
        output_tokens: a.output_tokens.max(b.output_tokens),
        reasoning_tokens: a.reasoning_tokens.max(b.reasoning_tokens),
    };
    merged.reported_cost_usd = reported_cost_usd;
    merged
}

/// Port of dedupeWithinFile in usageScanCache.ts: only committed rows, first key wins, and rows
/// with a null dedupe key are never merged.
pub fn dedupe_within_file(records: &[UsageRecord]) -> Vec<UsageRecord> {
    let mut kept: Vec<UsageRecord> = Vec::new();
    let mut first_index: HashMap<&str, usize> = HashMap::new();
    for record in records {
        if let Some(key) = record.dedupe_key.as_deref() {
            if let Some(index) = first_index.get(key).copied() {
                kept[index] = merge_usage_copies(&kept[index], record);
                continue;
            }
            first_index.insert(key, kept.len());
        }
        kept.push(record.clone());
    }
    kept
}
