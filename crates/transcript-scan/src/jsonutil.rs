use crate::borrowed::JValue;

/// JavaScript `typeof x === "object" && x !== null`; arrays satisfy this too.
pub fn is_js_object(value: &JValue<'_>) -> bool {
    matches!(value, JValue::Object(_) | JValue::Array(_))
}

/// Property access on a JSON value with JavaScript semantics for the JSON inputs used here.
/// Arrays have no string-named properties when produced by JSON.parse, so they behave as empty objects.
/// Object keys are scanned backward because JSON.parse keeps the last duplicate key.
pub fn js_get<'a, 'b>(value: &'b JValue<'a>, key: &str) -> Option<&'b JValue<'a>> {
    match value {
        JValue::Object(entries) => entries
            .iter()
            .rev()
            .find(|(entry_key, _)| entry_key.as_ref() == key)
            .map(|(_, value)| value),
        _ => None,
    }
}

pub fn js_string<'v>(value: Option<&'v JValue<'_>>) -> Option<&'v str> {
    match value {
        Some(JValue::String(s)) => Some(s.as_ref()),
        _ => None,
    }
}

pub fn js_number(value: Option<&JValue<'_>>) -> Option<f64> {
    match value {
        Some(JValue::Number(n)) => Some(*n),
        _ => None,
    }
}

/// `tokenCount` in provider-core/server/usage.ts.
///
/// The TypeScript type is a floating-point number. Corpus usage is ordinary countable token usage,
/// so the Rust port stores the truncated result in a u64. Values beyond u64::MAX saturate; see QUIRKS.md.
pub fn token_count(value: Option<&JValue<'_>>) -> u64 {
    match js_number(value) {
        Some(number) if number.is_finite() && number > 0.0 => number.trunc() as u64,
        _ => 0,
    }
}

/// The timestamp inputs produced by the agents are ISO/RFC3339 strings. JavaScript Date.parse
/// normalizes them to milliseconds; invalid or non-string values are rejected by callers.
pub fn parse_timestamp_ms(value: Option<&JValue<'_>>) -> Option<i64> {
    let text = js_string(value)?;
    parse_iso_timestamp_ms(text)
}

pub fn parse_iso_timestamp_ms(text: &str) -> Option<i64> {
    chrono::DateTime::parse_from_rfc3339(text)
        .ok()
        .map(|timestamp| timestamp.timestamp_millis())
}

/// JavaScript numbers have no integer/float representation split. This enforces Effect Schema.Int's
/// `Number.isSafeInteger`/non-negative constraints as used by the Codex token usage schema.
pub fn non_negative_integer(value: Option<&JValue<'_>>) -> Option<u64> {
    let number = js_number(value)?;
    safe_non_negative_integer(number)
}

pub fn safe_non_negative_integer(number: f64) -> Option<u64> {
    const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0; // 2^53 - 1
    if !number.is_finite() || number < 0.0 || number.trunc() != number || number > MAX_SAFE_INTEGER
    {
        return None;
    }
    Some(number as u64)
}
