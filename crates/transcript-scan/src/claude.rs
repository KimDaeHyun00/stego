use crate::borrowed::JValue;

use crate::jsonutil::{
    is_js_object, js_get, js_number, js_string, parse_timestamp_ms, token_count,
};
use crate::types::{Provider, UsageRecord, UsageSpeed, UsageTokenTotals};

pub const CLAUDE_SYNTHETIC_MODEL: &str = "<synthetic>";

pub fn parse_claude_line(line: &str) -> Vec<UsageRecord> {
    let Some(projected) = crate::project::project_json_for_provider(line, Provider::Claude) else {
        return Vec::new();
    };
    parse_claude_record(&projected)
}

fn cache_creation1h(usage: &JValue<'_>) -> Option<u64> {
    let split = js_get(usage, "cache_creation")?;
    if !is_js_object(split) {
        return None;
    }
    let tokens = token_count(js_get(split, "ephemeral_1h_input_tokens"));
    (tokens > 0).then_some(tokens)
}

pub fn parse_claude_record(parsed: &JValue<'_>) -> Vec<UsageRecord> {
    if !is_js_object(parsed) {
        return Vec::new();
    }
    if js_string(js_get(parsed, "type")) != Some("assistant") {
        return Vec::new();
    }

    let Some(message) = js_get(parsed, "message") else {
        return Vec::new();
    };
    if !is_js_object(message) {
        return Vec::new();
    }

    let Some(usage) = js_get(message, "usage") else {
        return Vec::new();
    };
    if !is_js_object(usage) {
        return Vec::new();
    }

    let Some(timestamp_ms) = parse_timestamp_ms(js_get(parsed, "timestamp")) else {
        return Vec::new();
    };

    let model = js_string(js_get(message, "model")).unwrap_or("");
    if model.is_empty() || model == CLAUDE_SYNTHETIC_MODEL {
        return Vec::new();
    }

    let message_id = js_string(js_get(message, "id"));
    let request_id = js_string(js_get(parsed, "requestId"));
    let dedupe_key = if message_id.is_none() && request_id.is_none() {
        None
    } else {
        Some(format!(
            "{}:{}",
            message_id.unwrap_or(""),
            request_id.unwrap_or("")
        ))
    };

    let cost = js_number(js_get(parsed, "costUSD")).filter(|cost| cost.is_finite());
    let speed = if js_string(js_get(usage, "speed")) == Some("fast") {
        UsageSpeed::Fast
    } else {
        UsageSpeed::Standard
    };
    let session_id = js_string(js_get(parsed, "sessionId"))
        .unwrap_or("")
        .to_owned();

    let executor = UsageRecord {
        provider: Provider::Claude,
        timestamp_ms: timestamp_ms as f64,
        model: model.to_owned(),
        rate_model: None,
        session_id,
        totals: UsageTokenTotals {
            uncached_input_tokens: token_count(js_get(usage, "input_tokens")),
            cached_input_tokens: token_count(js_get(usage, "cache_read_input_tokens")),
            cache_creation_tokens: token_count(js_get(usage, "cache_creation_input_tokens")),
            output_tokens: token_count(js_get(usage, "output_tokens")),
            reasoning_tokens: 0,
        },
        cache_creation1h_tokens: cache_creation1h(usage),
        reported_cost_usd: cost,
        speed,
        model_calls: None,
        unresolved_service_tier_turn_id: None,
        dedupe_key,
    };

    let mut records = vec![executor.clone()];
    if let Some(JValue::Array(iterations)) = js_get(usage, "iterations") {
        for (index, iteration) in iterations.iter().enumerate() {
            if !is_js_object(iteration) {
                continue;
            }
            if js_string(js_get(iteration, "type")) != Some("advisor_message") {
                continue;
            }
            let advisor_model = js_string(js_get(iteration, "model")).unwrap_or("");
            if advisor_model.is_empty() || advisor_model == CLAUDE_SYNTHETIC_MODEL {
                continue;
            }
            records.push(UsageRecord {
                provider: Provider::Claude,
                timestamp_ms: timestamp_ms as f64,
                model: advisor_model.to_owned(),
                rate_model: None,
                session_id: executor.session_id.clone(),
                totals: UsageTokenTotals {
                    uncached_input_tokens: token_count(js_get(iteration, "input_tokens")),
                    cached_input_tokens: token_count(js_get(iteration, "cache_read_input_tokens")),
                    cache_creation_tokens: token_count(js_get(
                        iteration,
                        "cache_creation_input_tokens",
                    )),
                    output_tokens: token_count(js_get(iteration, "output_tokens")),
                    reasoning_tokens: 0,
                },
                cache_creation1h_tokens: cache_creation1h(iteration),
                reported_cost_usd: None,
                speed: executor.speed,
                model_calls: None,
                unresolved_service_tier_turn_id: None,
                dedupe_key: executor
                    .dedupe_key
                    .as_ref()
                    .map(|key| format!("{key}:advisor:{index}")),
            });
        }
    }
    records
}
