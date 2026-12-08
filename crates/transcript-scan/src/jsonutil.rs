use std::borrow::Cow;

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

/// JavaScript canonical array-index key test for object enumeration order. A key is an array
/// index when it is a canonical decimal integer below 2^32 - 1 (no leading zeros except "0"
/// itself). These keys enumerate numerically before all remaining string keys in JavaScript,
/// regardless of insertion order.
pub fn js_array_index_key(key: &str) -> Option<u64> {
    if key.is_empty() || key.len() > 10 || (key.len() > 1 && key.starts_with('0')) {
        return None;
    }
    if !key.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let index = key.parse::<u64>().ok()?;
    (index < u32::MAX as u64).then_some(index)
}

/// JavaScript `Object.entries` for the JSON objects/arrays used by provider parsers.
///
/// The projector keeps duplicate object keys so lookups can implement last-value-wins. Enumeration,
/// however, observes one key per property: the first key establishes insertion position and the last
/// value is read. JavaScript also sorts canonical array-index keys numerically before the remaining
/// string keys. Model names are ordinarily non-numeric, but Grok's `modelUsage` enumeration is part
/// of record order and must not depend on Rust hash/map ordering.
pub fn js_entries<'v, 'a>(value: &'v JValue<'a>) -> Vec<(Cow<'v, str>, &'v JValue<'a>)> {
    match value {
        JValue::Array(values) => values
            .iter()
            .enumerate()
            .map(|(index, value)| (Cow::Owned(index.to_string()), value))
            .collect(),
        JValue::Object(entries) => {
            fn array_index(key: &str) -> Option<u64> {
                js_array_index_key(key)
            }

            #[derive(Clone, Copy)]
            struct Entry<'v, 'a> {
                key: &'v str,
                value: &'v JValue<'a>,
                first_order: usize,
                array_index: Option<u64>,
            }

            let mut unique: Vec<Entry<'v, 'a>> = Vec::new();
            for (key, value) in entries {
                let key_ref = key.as_ref();
                if let Some(existing) = unique.iter_mut().find(|entry| entry.key == key_ref) {
                    existing.value = value;
                } else {
                    unique.push(Entry {
                        key: key_ref,
                        value,
                        first_order: unique.len(),
                        array_index: array_index(key_ref),
                    });
                }
            }
            unique.sort_by(|a, b| match (a.array_index, b.array_index) {
                (Some(left), Some(right)) => left.cmp(&right),
                (Some(_), None) => std::cmp::Ordering::Less,
                (None, Some(_)) => std::cmp::Ordering::Greater,
                (None, None) => a.first_order.cmp(&b.first_order),
            });
            unique
                .into_iter()
                .map(|entry| (Cow::Borrowed(entry.key), entry.value))
                .collect()
        }
        _ => Vec::new(),
    }
}

/// ECMAScript `Number.prototype.toString()` for finite numbers. Rust's Display spelling is close,
/// but it never chooses exponent notation at JavaScript's `1e21`/`1e-6` boundaries. Dedupe keys
/// interpolate numbers with JavaScript semantics, so use the ECMAScript decimal-point rules here.
pub fn js_number_to_string(number: f64) -> String {
    if number.is_nan() {
        return "NaN".to_owned();
    }
    if number == f64::INFINITY {
        return "Infinity".to_owned();
    }
    if number == f64::NEG_INFINITY {
        return "-Infinity".to_owned();
    }
    if number == 0.0 {
        return "0".to_owned();
    }

    let negative = number.is_sign_negative();
    let scientific = format!("{:e}", number.abs());
    let Some((mantissa, exponent_text)) = scientific.split_once('e') else {
        return scientific;
    };
    let exponent = exponent_text.parse::<i32>().unwrap_or(0);
    let digits: String = mantissa.chars().filter(|ch| ch.is_ascii_digit()).collect();
    let digit_count = digits.len() as i32;
    // ECMAScript's decimal exponent n: value = digits * 10^(n-digit_count).
    let decimal_point = exponent + 1;
    let mut output = String::new();
    if negative {
        output.push('-');
    }

    if digit_count <= decimal_point && decimal_point <= 21 {
        output.push_str(&digits);
        for _ in 0..decimal_point - digit_count {
            output.push('0');
        }
    } else if 0 < decimal_point && decimal_point <= 21 {
        let split = decimal_point as usize;
        output.push_str(&digits[..split]);
        output.push('.');
        output.push_str(&digits[split..]);
    } else if -6 < decimal_point && decimal_point <= 0 {
        output.push_str("0.");
        for _ in 0..-decimal_point {
            output.push('0');
        }
        output.push_str(&digits);
    } else {
        output.push_str(&digits[..1]);
        if digits.len() > 1 {
            output.push('.');
            output.push_str(&digits[1..]);
        }
        output.push('e');
        let exponent = decimal_point - 1;
        if exponent >= 0 {
            output.push('+');
        }
        output.push_str(&exponent.to_string());
    }
    output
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
