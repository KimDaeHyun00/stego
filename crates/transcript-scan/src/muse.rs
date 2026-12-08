use crate::borrowed::JValue;
use crate::jsonutil::{js_get, js_number, js_string, safe_non_negative_integer, token_count};
use crate::types::{Provider, UsageRecord, UsageSpeed, UsageTokenTotals};

fn non_empty_string<'v>(value: Option<&'v JValue<'_>>) -> Option<&'v str> {
    js_string(value).filter(|value| !value.is_empty())
}

fn literal_number(value: Option<&JValue<'_>>, expected: f64) -> bool {
    js_number(value) == Some(expected)
}

fn missing_or_null(value: Option<&JValue<'_>>) -> bool {
    matches!(value, None | Some(JValue::Null))
}

fn total_tokens(totals: &UsageTokenTotals) -> f64 {
    totals.uncached_input_tokens as f64
        + totals.cached_input_tokens as f64
        + totals.cache_creation_tokens as f64
        + totals.output_tokens as f64
}

struct MuseEvent<'v, 'a> {
    model: &'v str,
    usage: &'v JValue<'a>,
}

struct MuseEntry<'v, 'a> {
    id: &'v str,
    recorded_at: u64,
    session_id: &'v str,
    source_run_record_id: Option<&'v str>,
    event: MuseEvent<'v, 'a>,
}

/// Decode the strict runtime.session envelope accepted by provider-muse's Effect Schema. Struct
/// schemas reject arrays even when every nested usage field is optional, so these checks use exact
/// JSON objects rather than JavaScript's looser `typeof object` duck typing.
fn decode_muse_entry<'v, 'a>(parsed: &'v JValue<'a>) -> Option<MuseEntry<'v, 'a>> {
    if !parsed.is_object()
        || !literal_number(js_get(parsed, "schema_version"), 1.0)
        || js_string(js_get(parsed, "record_type")) != Some("event")
        || js_string(js_get(parsed, "payload_type")) != Some("runtime.session")
    {
        return None;
    }
    let payload_schema_version = js_number(js_get(parsed, "payload_schema_version"))?;
    if payload_schema_version != 1.0 && payload_schema_version != 3.0 {
        return None;
    }
    let id = non_empty_string(js_get(parsed, "id"))?;
    let recorded_at_number = js_number(js_get(parsed, "recorded_at"))?;
    let recorded_at = safe_non_negative_integer(recorded_at_number)?;

    let stream = js_get(parsed, "stream")?;
    if !stream.is_object() || js_string(js_get(stream, "kind")) != Some("session") {
        return None;
    }
    let session_id = non_empty_string(js_get(stream, "id"))?;

    let payload = js_get(parsed, "payload")?;
    if !payload.is_object() {
        return None;
    }
    let source_run_record_id = match js_get(payload, "source_run_record_id") {
        None => None,
        Some(value) => Some(non_empty_string(Some(value))?),
    };

    let event = js_get(payload, "event")?;
    if !event.is_object() {
        return None;
    }
    let kind = js_string(js_get(event, "kind"))?;
    if kind != "model_completed" && kind != "automated_review_completed" {
        return None;
    }
    let model_value = js_get(event, "model")?;
    let model = if let Some(model) = non_empty_string(Some(model_value)) {
        model
    } else {
        if !model_value.is_object() {
            return None;
        }
        non_empty_string(js_get(model_value, "model_id"))?
    };
    let usage = js_get(event, "usage")?;
    if !usage.is_object() {
        return None;
    }

    Some(MuseEntry {
        id,
        recorded_at,
        session_id,
        source_run_record_id,
        event: MuseEvent { model, usage },
    })
}

fn compact_muse_key(id: &str) -> String {
    serde_json::to_string(&vec!["muse", id]).unwrap_or_else(|_| "\"muse\"".to_owned())
}

pub fn parse_muse_line(line: &str) -> Vec<UsageRecord> {
    let Some(projected) = crate::project::project_json_for_provider(line, Provider::Muse) else {
        return Vec::new();
    };
    parse_muse_record(&projected)
}

pub fn parse_muse_record(parsed: &JValue<'_>) -> Vec<UsageRecord> {
    let Some(entry) = decode_muse_entry(parsed) else {
        return Vec::new();
    };
    let usage = entry.event.usage;
    let input = token_count(js_get(usage, "input_tokens"));

    let cache_read = js_get(usage, "cache_read_tokens");
    let cached_input = js_get(usage, "cached_input_tokens");
    let cached = js_get(usage, "cached_tokens");
    let cache_source = if !missing_or_null(cache_read) {
        cache_read
    } else if !missing_or_null(cached_input) {
        cached_input
    } else {
        cached
    };
    let cached_input_tokens = input.min(token_count(cache_source));
    let cache_creation_tokens =
        (input - cached_input_tokens).min(token_count(js_get(usage, "cache_write_tokens")));
    let output_tokens = token_count(js_get(usage, "output_tokens"));
    let totals = UsageTokenTotals {
        // Muse's cache counters are subsets of input; reasoning is a subset of output.
        uncached_input_tokens: input - cached_input_tokens - cache_creation_tokens,
        cached_input_tokens,
        cache_creation_tokens,
        output_tokens,
        reasoning_tokens: output_tokens.min(token_count(js_get(usage, "reasoning_tokens"))),
    };
    if total_tokens(&totals) == 0.0 {
        return Vec::new();
    }

    vec![UsageRecord {
        provider: Provider::Muse,
        timestamp_ms: (entry.recorded_at / 1_000) as f64,
        model: entry.event.model.to_owned(),
        rate_model: None,
        session_id: entry.session_id.to_owned(),
        totals,
        cache_creation1h_tokens: None,
        reported_cost_usd: None,
        speed: UsageSpeed::Standard,
        model_calls: None,
        unresolved_service_tier_turn_id: None,
        // Runtime envelopes can be copied into another session; prefer the source inference id.
        dedupe_key: Some(compact_muse_key(
            entry.source_run_record_id.unwrap_or(entry.id),
        )),
    }]
}
