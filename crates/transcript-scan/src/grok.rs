use crate::borrowed::JValue;
use crate::jsonutil::{
    is_js_object, js_entries, js_get, js_number, js_number_to_string, js_string, token_count,
};
use crate::types::{Provider, UsageRecord, UsageSpeed, UsageTokenTotals};

pub const GROK_COST_USD_TICKS_PER_DOLLAR: f64 = 10_000_000_000.0;

#[derive(Debug, Clone, Copy)]
struct GrokUsageTotals {
    input_tokens: u64,
    output_tokens: u64,
    cached_read_tokens: u64,
    cache_creation_tokens: u64,
    reasoning_tokens: u64,
    model_calls: u64,
    cost_usd_ticks: Option<f64>,
}

fn grok_cost_ticks_to_usd(ticks: Option<f64>) -> Option<f64> {
    let ticks = ticks?;
    (ticks.is_finite() && ticks >= 0.0).then_some(ticks / GROK_COST_USD_TICKS_PER_DOLLAR)
}

fn read_grok_usage_totals(value: Option<&JValue<'_>>) -> Option<GrokUsageTotals> {
    let record = value?;
    if !is_js_object(record) {
        return None;
    }
    let cost_usd_ticks =
        js_number(js_get(record, "costUsdTicks")).filter(|ticks| ticks.is_finite());
    Some(GrokUsageTotals {
        input_tokens: token_count(js_get(record, "inputTokens")),
        output_tokens: token_count(js_get(record, "outputTokens")),
        cached_read_tokens: token_count(js_get(record, "cachedReadTokens")),
        cache_creation_tokens: token_count(js_get(record, "cacheCreationTokens")),
        reasoning_tokens: token_count(js_get(record, "reasoningTokens")),
        model_calls: token_count(js_get(record, "modelCalls")),
        cost_usd_ticks,
    })
}

fn grok_totals_to_usage(totals: &GrokUsageTotals) -> UsageTokenTotals {
    let cached_input_tokens = totals.cached_read_tokens;
    let cache_creation_tokens = totals.cache_creation_tokens;
    // Grok reports inputTokens inclusive of the cached portions, matching Codex. The TypeScript
    // calculation uses JavaScript numbers and clamps the disjoint uncached channel at zero.
    let uncached = (totals.input_tokens as i128)
        - (cached_input_tokens as i128)
        - (cache_creation_tokens as i128);
    let output_tokens = totals.output_tokens;
    UsageTokenTotals {
        uncached_input_tokens: uncached.max(0) as u64,
        cached_input_tokens,
        cache_creation_tokens,
        output_tokens,
        reasoning_tokens: output_tokens.min(totals.reasoning_tokens),
    }
}

fn total_tokens(totals: &UsageTokenTotals) -> f64 {
    totals.uncached_input_tokens as f64
        + totals.cached_input_tokens as f64
        + totals.cache_creation_tokens as f64
        + totals.output_tokens as f64
}

pub fn parse_grok_line(line: &str) -> Vec<UsageRecord> {
    let Some(projected) = crate::project::project_json_for_provider(line, Provider::Grok) else {
        return Vec::new();
    };
    parse_grok_record(&projected)
}

pub fn parse_grok_record(parsed: &JValue<'_>) -> Vec<UsageRecord> {
    if !is_js_object(parsed) {
        return Vec::new();
    }
    let Some(params) = js_get(parsed, "params") else {
        return Vec::new();
    };
    if !is_js_object(params) {
        return Vec::new();
    }
    let Some(update) = js_get(params, "update") else {
        return Vec::new();
    };
    if !is_js_object(update) {
        return Vec::new();
    }
    if js_string(js_get(update, "sessionUpdate")) != Some("turn_completed") {
        return Vec::new();
    }
    let Some(usage) = js_get(update, "usage") else {
        return Vec::new();
    };
    if !is_js_object(usage) {
        return Vec::new();
    }

    let session_id = js_string(js_get(params, "sessionId")).unwrap_or("");
    // T3's prompt ids restart with each Grok process, so a resumed session can reuse them.
    let prompt_id = js_string(js_get(update, "prompt_id"));

    let mut timestamp_ms = None;
    if let Some(meta) = js_get(params, "_meta") {
        if is_js_object(meta) {
            if let Some(agent_timestamp_ms) =
                js_number(js_get(meta, "agentTimestampMs")).filter(|value| value.is_finite())
            {
                timestamp_ms = Some(agent_timestamp_ms);
            }
        }
    }
    if timestamp_ms.is_none() {
        if let Some(timestamp) =
            js_number(js_get(parsed, "timestamp")).filter(|value| value.is_finite())
        {
            timestamp_ms = Some(if timestamp > 1e12 {
                timestamp
            } else {
                timestamp * 1000.0
            });
        }
    }
    let Some(timestamp_ms) = timestamp_ms else {
        return Vec::new();
    };

    let Some(top_level) = read_grok_usage_totals(Some(usage)) else {
        return Vec::new();
    };

    let mut model_entries: Vec<(String, GrokUsageTotals)> = Vec::new();
    if let Some(model_usage) = js_get(usage, "modelUsage") {
        if is_js_object(model_usage) {
            for (model, raw) in js_entries(model_usage) {
                if model.is_empty() {
                    continue;
                }
                let Some(totals) = read_grok_usage_totals(Some(raw)) else {
                    continue;
                };
                model_entries.push((model.into_owned(), totals));
            }
        }
    }

    if model_entries.is_empty() {
        let totals = grok_totals_to_usage(&top_level);
        if total_tokens(&totals) == 0.0 {
            return Vec::new();
        }
        return vec![UsageRecord {
            provider: Provider::Grok,
            timestamp_ms,
            model: "grok".to_owned(),
            rate_model: None,
            session_id: session_id.to_owned(),
            totals,
            cache_creation1h_tokens: None,
            reported_cost_usd: grok_cost_ticks_to_usd(top_level.cost_usd_ticks),
            speed: UsageSpeed::Standard,
            model_calls: (top_level.model_calls > 1).then_some(top_level.model_calls),
            unresolved_service_tier_turn_id: None,
            // No prompt id means two same-turn updates cannot be told apart downstream.
            dedupe_key: prompt_id.map(|prompt_id| {
                format!(
                    "{}:{}:{}:grok",
                    session_id,
                    prompt_id,
                    js_number_to_string(timestamp_ms)
                )
            }),
        }];
    }

    let top_level_cost_usd = grok_cost_ticks_to_usd(top_level.cost_usd_ticks);
    let mut used_ticked_cost_usd = 0.0;
    let mut unticked_token_denominator = 0.0;
    for (_, entry_totals) in &model_entries {
        let tokens = total_tokens(&grok_totals_to_usage(entry_totals));
        if tokens == 0.0 {
            continue;
        }
        if entry_totals.cost_usd_ticks.is_some() {
            used_ticked_cost_usd +=
                grok_cost_ticks_to_usd(entry_totals.cost_usd_ticks).unwrap_or(0.0);
        } else {
            unticked_token_denominator += tokens;
        }
    }
    let remaining_cost_usd =
        top_level_cost_usd.map(|top_cost| (top_cost - used_ticked_cost_usd).max(0.0));

    let mut results = Vec::new();
    for (model, entry_totals) in &model_entries {
        let totals = grok_totals_to_usage(entry_totals);
        let token_total = total_tokens(&totals);
        if token_total == 0.0 {
            continue;
        }

        let mut reported_cost_usd = grok_cost_ticks_to_usd(entry_totals.cost_usd_ticks);
        if reported_cost_usd.is_none()
            && remaining_cost_usd.is_some()
            && unticked_token_denominator > 0.0
        {
            reported_cost_usd = remaining_cost_usd
                .map(|remaining| remaining * (token_total / unticked_token_denominator));
        }
        let calls = if entry_totals.model_calls > 0 {
            entry_totals.model_calls
        } else if model_entries.len() == 1 {
            top_level.model_calls
        } else {
            1
        };

        results.push(UsageRecord {
            provider: Provider::Grok,
            timestamp_ms,
            model: model.clone(),
            rate_model: None,
            session_id: session_id.to_owned(),
            totals,
            cache_creation1h_tokens: None,
            reported_cost_usd,
            speed: UsageSpeed::Standard,
            model_calls: (calls > 1).then_some(calls),
            unresolved_service_tier_turn_id: None,
            dedupe_key: prompt_id.map(|prompt_id| {
                format!(
                    "{}:{}:{}:{}",
                    session_id,
                    prompt_id,
                    js_number_to_string(timestamp_ms),
                    model
                )
            }),
        });
    }
    results
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn javascript_number_spelling_matches_string_interpolation_boundaries() {
        assert_eq!(js_number_to_string(0.0), "0");
        assert_eq!(js_number_to_string(-0.0), "0");
        assert_eq!(js_number_to_string(1e20), "100000000000000000000");
        assert_eq!(js_number_to_string(1e21), "1e+21");
        assert_eq!(js_number_to_string(1e-6), "0.000001");
        assert_eq!(js_number_to_string(1e-7), "1e-7");
        assert_eq!(js_number_to_string(1_786_372_566_485.5), "1786372566485.5");
    }
}
