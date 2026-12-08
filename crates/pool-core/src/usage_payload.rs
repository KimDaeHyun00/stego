//! Per-file scan-cache payload (`stego-usage-file-payload/v1`) stored in the SQLite `files`
//! table. Rows use the same positional bitmask semantics as the M1 `scanCacheProjection` wire
//! encoding (see `crates/transcript-scan/PUSHDOWN-DESIGN.md`), but intern tables are per-file
//! and token channels are carried as JavaScript numbers so legacy cache rows round-trip without
//! loss even when they were hand-edited to non-integer values.
//!
//! The payload row order is NOT the legacy v18 cache row order: legacy positional tails are
//! `[rateModel, unresolvedTurnId, cacheCreation1h, modelCalls]` while payload rows follow the
//! bitmask order `rateModel(1), cacheCreation1h(2), modelCalls(4), unresolvedTurnId(8)`. The
//! legacy importer transcodes between the two; confusing them corrupts cost/tier accounting.

use std::collections::HashMap;

use serde_json::{Value, json};
use transcript_scan::UsageSpeed;

pub const PAYLOAD_SCHEMA: &str = "stego-usage-file-payload/v1";

pub const PAYLOAD_ENCODING_JSON: u8 = 0;
pub const PAYLOAD_ENCODING_ZSTD: u8 = 1;

/// Payloads at or above this size may be zstd-compressed by the writer. The reader accepts both
/// encodings regardless of size.
pub const ZSTD_THRESHOLD_BYTES: usize = 1024;

const OPTIONAL_RATE_MODEL: u64 = 1;
const OPTIONAL_CACHE_CREATION_1H: u64 = 2;
const OPTIONAL_MODEL_CALLS: u64 = 4;
const OPTIONAL_UNRESOLVED_TIER: u64 = 8;

/// A logical scan-cache record. Token channels and costs are JavaScript numbers (`f64`): real
/// parser output is integral, but the legacy cache validation accepts any finite number and the
/// store must not silently rewrite saved accounting data.
#[derive(Debug, Clone, PartialEq)]
pub struct PayloadRecord {
    pub timestamp_ms: f64,
    pub model: String,
    pub rate_model: Option<String>,
    pub session_id: String,
    pub uncached_input_tokens: f64,
    pub cached_input_tokens: f64,
    pub cache_creation_tokens: f64,
    pub output_tokens: f64,
    pub reasoning_tokens: f64,
    pub cache_creation1h_tokens: Option<f64>,
    pub reported_cost_usd: Option<f64>,
    pub speed: UsageSpeed,
    pub model_calls: Option<f64>,
    pub unresolved_service_tier_turn_id: Option<String>,
    pub dedupe_key: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct FileUsageData {
    pub committed_records: Vec<PayloadRecord>,
    pub tail_records: Vec<PayloadRecord>,
    pub malformed_records: Vec<f64>,
}

fn speed_index(speed: UsageSpeed) -> u64 {
    match speed {
        UsageSpeed::Standard => 0,
        UsageSpeed::Fast => 1,
        UsageSpeed::Ultrafast => 2,
    }
}

fn speed_from_index(index: u64) -> Option<UsageSpeed> {
    match index {
        0 => Some(UsageSpeed::Standard),
        1 => Some(UsageSpeed::Fast),
        2 => Some(UsageSpeed::Ultrafast),
        _ => None,
    }
}

/// JavaScript canonical number spelling: integral finite values within range print without a
/// decimal point, matching `JSON.stringify`. Out-of-range integral values still round-trip
/// numerically even if their spelling differs.
pub fn js_number_value(number: f64) -> Value {
    if number.is_finite()
        && number.trunc() == number
        && number >= i64::MIN as f64
        && number <= i64::MAX as f64
    {
        Value::from(number as i64)
    } else {
        serde_json::Number::from_f64(number).map_or(Value::Null, Value::Number)
    }
}

#[derive(Default)]
struct Interner {
    values: Vec<String>,
    indices: HashMap<String, usize>,
}

impl Interner {
    fn intern(&mut self, value: &str) -> usize {
        if let Some(index) = self.indices.get(value) {
            return *index;
        }
        let index = self.values.len();
        let owned = value.to_owned();
        self.values.push(owned.clone());
        self.indices.insert(owned, index);
        index
    }
}

fn encode_row(
    record: &PayloadRecord,
    models: &mut Interner,
    sessions: &mut Interner,
) -> Vec<Value> {
    let model_index = models.intern(&record.model);
    let session_index = sessions.intern(&record.session_id);
    let rate_model_index = record
        .rate_model
        .as_deref()
        .map(|model| models.intern(model));

    let mut flags = 0u64;
    if rate_model_index.is_some() {
        flags |= OPTIONAL_RATE_MODEL;
    }
    if record.cache_creation1h_tokens.is_some() {
        flags |= OPTIONAL_CACHE_CREATION_1H;
    }
    if record.model_calls.is_some() {
        flags |= OPTIONAL_MODEL_CALLS;
    }
    if record.unresolved_service_tier_turn_id.is_some() {
        flags |= OPTIONAL_UNRESOLVED_TIER;
    }

    let mut row = vec![
        js_number_value(record.timestamp_ms),
        Value::from(model_index),
        Value::from(session_index),
        js_number_value(record.uncached_input_tokens),
        js_number_value(record.cached_input_tokens),
        js_number_value(record.cache_creation_tokens),
        js_number_value(record.output_tokens),
        js_number_value(record.reasoning_tokens),
        record.dedupe_key.clone().map_or(Value::Null, Value::from),
        record
            .reported_cost_usd
            .map_or(Value::Null, js_number_value),
        Value::from(speed_index(record.speed)),
        Value::from(flags),
    ];
    // Optional values appear in bitmask order, not in the legacy v18 positional tail order.
    if let Some(index) = rate_model_index {
        row.push(Value::from(index));
    }
    if let Some(tokens) = record.cache_creation1h_tokens {
        row.push(js_number_value(tokens));
    }
    if let Some(calls) = record.model_calls {
        row.push(js_number_value(calls));
    }
    if let Some(turn_id) = &record.unresolved_service_tier_turn_id {
        row.push(Value::from(turn_id.clone()));
    }
    row
}

/// Encode the logical file usage data as the payload JSON document (uncompressed UTF-8 bytes).
pub fn encode_payload_json(data: &FileUsageData) -> Vec<u8> {
    let mut models = Interner::default();
    let mut sessions = Interner::default();
    let committed: Vec<Vec<Value>> = data
        .committed_records
        .iter()
        .map(|record| encode_row(record, &mut models, &mut sessions))
        .collect();
    let tail: Vec<Vec<Value>> = data
        .tail_records
        .iter()
        .map(|record| encode_row(record, &mut models, &mut sessions))
        .collect();
    let document = json!({
        "schema": PAYLOAD_SCHEMA,
        "models": models.values,
        "sessions": sessions.values,
        "committedRecords": committed,
        "tailRecords": tail,
        "malformedRecords": data
            .malformed_records
            .iter()
            .map(|timestamp| js_number_value(*timestamp))
            .collect::<Vec<_>>(),
    });
    serde_json::to_vec(&document).expect("payload document is serializable")
}

/// Encode with the v1 writer compression policy: payloads at or above the zstd threshold are
/// compressed. Returns `(payload_encoding, bytes)`.
pub fn encode_payload(data: &FileUsageData) -> (u8, Vec<u8>) {
    let json = encode_payload_json(data);
    if json.len() >= ZSTD_THRESHOLD_BYTES {
        match zstd::stream::encode_all(std::io::Cursor::new(&json), 0) {
            Ok(compressed) => return (PAYLOAD_ENCODING_ZSTD, compressed),
            // Compression failure must never lose the cache payload; store the plain document.
            Err(_) => return (PAYLOAD_ENCODING_JSON, json),
        }
    }
    (PAYLOAD_ENCODING_JSON, json)
}

fn finite_number(value: &Value, what: &str) -> Result<f64, String> {
    let number = value
        .as_f64()
        .ok_or_else(|| format!("payload {what} is not a number"))?;
    if !number.is_finite() {
        return Err(format!("payload {what} is not finite"));
    }
    Ok(number)
}

fn index_value(value: &Value, len: usize, what: &str) -> Result<usize, String> {
    let number = finite_number(value, what)?;
    if number.trunc() != number || number < 0.0 || number >= len as f64 {
        return Err(format!("payload {what} index out of range"));
    }
    Ok(number as usize)
}

fn decode_row(
    row: &Value,
    models: &[String],
    sessions: &[String],
) -> Result<PayloadRecord, String> {
    let row = row
        .as_array()
        .ok_or_else(|| "payload row is not an array".to_owned())?;
    if row.len() < 12 {
        return Err("payload row is too short".to_owned());
    }
    let model_index = index_value(&row[1], models.len(), "model")?;
    let session_index = index_value(&row[2], sessions.len(), "session")?;
    let speed_index = finite_number(&row[10], "speed")?;
    if speed_index.trunc() != speed_index || speed_index < 0.0 {
        return Err("payload speed index out of range".to_owned());
    }
    let speed = speed_from_index(speed_index as u64)
        .ok_or_else(|| "payload speed index out of range".to_owned())?;
    let flags = finite_number(&row[11], "flags")?;
    if flags.trunc() != flags || !(0.0..=15.0).contains(&flags) {
        return Err("payload optional bitmask out of range".to_owned());
    }
    let flags = flags as u64;

    let dedupe_key = match &row[8] {
        Value::Null => None,
        Value::String(key) => Some(key.clone()),
        _ => return Err("payload dedupe key is not a string or null".to_owned()),
    };
    let reported_cost_usd = match &row[9] {
        Value::Null => None,
        value => Some(finite_number(value, "reportedCostUsd")?),
    };

    let mut cursor = 12usize;
    let mut rate_model = None;
    let mut cache_creation1h_tokens = None;
    let mut model_calls = None;
    let mut unresolved_service_tier_turn_id = None;
    if flags & OPTIONAL_RATE_MODEL != 0 {
        let value = row
            .get(cursor)
            .ok_or_else(|| "payload row truncated optional values".to_owned())?;
        let index = index_value(value, models.len(), "rateModel")?;
        rate_model = Some(models[index].clone());
        cursor += 1;
    }
    if flags & OPTIONAL_CACHE_CREATION_1H != 0 {
        let value = row
            .get(cursor)
            .ok_or_else(|| "payload row truncated optional values".to_owned())?;
        cache_creation1h_tokens = Some(finite_number(value, "cacheCreation1hTokens")?);
        cursor += 1;
    }
    if flags & OPTIONAL_MODEL_CALLS != 0 {
        let value = row
            .get(cursor)
            .ok_or_else(|| "payload row truncated optional values".to_owned())?;
        model_calls = Some(finite_number(value, "modelCalls")?);
        cursor += 1;
    }
    if flags & OPTIONAL_UNRESOLVED_TIER != 0 {
        let value = row
            .get(cursor)
            .ok_or_else(|| "payload row truncated optional values".to_owned())?;
        unresolved_service_tier_turn_id = match value {
            Value::String(turn_id) => Some(turn_id.clone()),
            _ => return Err("payload unresolved tier turn id is not a string".to_owned()),
        };
        cursor += 1;
    }
    if cursor != row.len() {
        return Err("payload row has trailing values".to_owned());
    }

    Ok(PayloadRecord {
        timestamp_ms: finite_number(&row[0], "timestampMs")?,
        model: models[model_index].clone(),
        rate_model,
        session_id: sessions[session_index].clone(),
        uncached_input_tokens: finite_number(&row[3], "uncachedInputTokens")?,
        cached_input_tokens: finite_number(&row[4], "cachedInputTokens")?,
        cache_creation_tokens: finite_number(&row[5], "cacheCreationTokens")?,
        output_tokens: finite_number(&row[6], "outputTokens")?,
        reasoning_tokens: finite_number(&row[7], "reasoningTokens")?,
        cache_creation1h_tokens,
        reported_cost_usd,
        speed,
        model_calls,
        unresolved_service_tier_turn_id,
        dedupe_key,
    })
}

/// Decode one compact positional row against per-file intern tables. External scan-kind sources
/// use the same wire row format as file payloads, without being persisted as transcript cache rows.
pub fn decode_compact_row(
    row: &Value,
    models: &[String],
    sessions: &[String],
) -> Result<PayloadRecord, String> {
    decode_row(row, models, sessions)
}

fn decode_rows(
    value: Option<&Value>,
    models: &[String],
    sessions: &[String],
    what: &str,
) -> Result<Vec<PayloadRecord>, String> {
    let rows = value
        .and_then(Value::as_array)
        .ok_or_else(|| format!("payload {what} rows missing"))?;
    rows.iter()
        .map(|row| decode_row(row, models, sessions))
        .collect()
}

/// Decode a payload blob. `encoding` is `0` for UTF-8 JSON and `1` for zstd-compressed UTF-8
/// JSON; readers must accept both regardless of size.
pub fn decode_payload(encoding: u8, bytes: &[u8]) -> Result<FileUsageData, String> {
    let json = match encoding {
        PAYLOAD_ENCODING_JSON => bytes.to_vec(),
        PAYLOAD_ENCODING_ZSTD => zstd::stream::decode_all(std::io::Cursor::new(bytes))
            .map_err(|error| format!("payload zstd decode failed: {error}"))?,
        other => return Err(format!("unknown payload encoding {other}")),
    };
    let document: Value = serde_json::from_slice(&json)
        .map_err(|error| format!("payload document is not valid JSON: {error}"))?;
    let object = document
        .as_object()
        .ok_or_else(|| "payload document is not an object".to_owned())?;
    if object.get("schema").and_then(Value::as_str) != Some(PAYLOAD_SCHEMA) {
        return Err("payload schema marker missing or unknown".to_owned());
    }
    let strings = |key: &str| -> Result<Vec<String>, String> {
        object
            .get(key)
            .and_then(Value::as_array)
            .ok_or_else(|| format!("payload {key} intern table missing"))?
            .iter()
            .map(|value| {
                value
                    .as_str()
                    .map(str::to_owned)
                    .ok_or_else(|| format!("payload {key} intern table entry is not a string"))
            })
            .collect()
    };
    let models = strings("models")?;
    let sessions = strings("sessions")?;
    let malformed_records = object
        .get("malformedRecords")
        .and_then(Value::as_array)
        .ok_or_else(|| "payload malformedRecords missing".to_owned())?
        .iter()
        .map(|value| finite_number(value, "malformedRecords"))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(FileUsageData {
        committed_records: decode_rows(
            object.get("committedRecords"),
            &models,
            &sessions,
            "committedRecords",
        )?,
        tail_records: decode_rows(object.get("tailRecords"), &models, &sessions, "tailRecords")?,
        malformed_records,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_record() -> PayloadRecord {
        PayloadRecord {
            timestamp_ms: 1_730_000_000_000.0,
            model: "claude-sonnet-4-6".to_owned(),
            rate_model: Some("claude-sonnet-4-6-20250514".to_owned()),
            session_id: "session-1".to_owned(),
            uncached_input_tokens: 123.0,
            cached_input_tokens: 456.0,
            cache_creation_tokens: 78.0,
            output_tokens: 42.0,
            reasoning_tokens: 0.0,
            cache_creation1h_tokens: Some(48.0),
            reported_cost_usd: Some(0.0123),
            speed: UsageSpeed::Fast,
            model_calls: Some(3.0),
            unresolved_service_tier_turn_id: Some("turn-1".to_owned()),
            dedupe_key: Some("msg:req".to_owned()),
        }
    }

    #[test]
    fn payload_round_trips_all_optional_fields() {
        let data = FileUsageData {
            committed_records: vec![sample_record()],
            tail_records: vec![PayloadRecord {
                dedupe_key: None,
                reported_cost_usd: None,
                rate_model: None,
                cache_creation1h_tokens: None,
                model_calls: None,
                unresolved_service_tier_turn_id: None,
                speed: UsageSpeed::Standard,
                ..sample_record()
            }],
            malformed_records: vec![1_730_000_000_000.0],
        };
        let (encoding, bytes) = encode_payload(&data);
        assert_eq!(encoding, PAYLOAD_ENCODING_JSON);
        let decoded = decode_payload(encoding, &bytes).expect("payload decodes");
        assert_eq!(decoded, data);
    }

    #[test]
    fn payload_round_trips_fractional_javascript_numbers() {
        let mut record = sample_record();
        record.uncached_input_tokens = 12.5;
        record.reported_cost_usd = Some(0.1f64 + 0.2f64);
        record.timestamp_ms = 1_730_000_000_000.5;
        let data = FileUsageData {
            committed_records: vec![record],
            tail_records: Vec::new(),
            malformed_records: vec![1.5],
        };
        let (encoding, bytes) = encode_payload(&data);
        let decoded = decode_payload(encoding, &bytes).expect("payload decodes");
        assert_eq!(decoded, data);
    }

    #[test]
    fn large_payload_uses_zstd_and_decodes() {
        let mut data = FileUsageData::default();
        for index in 0..200 {
            let mut record = sample_record();
            record.model = format!("model-{index}");
            record.session_id = format!("session-{index}");
            data.committed_records.push(record);
        }
        let (encoding, bytes) = encode_payload(&data);
        assert_eq!(encoding, PAYLOAD_ENCODING_ZSTD);
        assert_eq!(
            zstd::stream::decode_all(std::io::Cursor::new(&bytes))
                .expect("zstd payload decompresses")
                .len(),
            encode_payload_json(&data).len()
        );
        let decoded = decode_payload(encoding, &bytes).expect("payload decodes");
        assert_eq!(decoded, data);
    }

    #[test]
    fn intern_tables_are_per_file_and_first_use_ordered() {
        let mut first = sample_record();
        first.model = "b-model".to_owned();
        let mut second = sample_record();
        second.model = "a-model".to_owned();
        second.rate_model = Some("b-model".to_owned());
        let data = FileUsageData {
            committed_records: vec![first, second],
            tail_records: Vec::new(),
            malformed_records: Vec::new(),
        };
        let json = encode_payload_json(&data);
        let document: Value = serde_json::from_slice(&json).expect("payload parses");
        // First-use interning in row order (model before rate model), not alphabetical order.
        assert_eq!(
            document["models"],
            json!(["b-model", "claude-sonnet-4-6-20250514", "a-model"])
        );
    }
}
