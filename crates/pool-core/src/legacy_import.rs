//! Legacy v4–v18 scan-cache JSON importer.
//!
//! Ports `apps/server/src/usage/usageScanCache.ts` `decodeScanCache` exactly: validation,
//! legacy/resumable disqualification, positional record rows, and the root-level
//! sources/coveredSince restoration rules. Two order-sensitive behaviors matter:
//!
//! - the `files` object enumerates in JavaScript order (canonical array-index keys numerically
//!   first, then insertion order), and that order becomes the cache order that decides cross-file
//!   first-copy winners, so the JSON decode must preserve insertion order;
//! - legacy positional record tails are `[rateModel, unresolvedTurnId, cacheCreation1h,
//!   modelCalls]`, which is NOT the M1/payload bitmask order `rateModel(1), cacheCreation1h(2),
//!   modelCalls(4), unresolvedTurnId(8)`. Transcoding happens exactly once, here.
//!
//! Corrupt entries are skipped per-file exactly like the TypeScript decoder; entry-level
//! corruption is never an import failure. Import failure means the document could not be read
//! as JSON at all or the SQLite write failed.

use std::path::Path;

use serde_json::Value;
use transcript_scan::jsonutil::{js_array_index_key, js_number_to_string};

use crate::usage_payload::{FileUsageData, PayloadRecord};
use crate::usage_store::{FileMutation, MutationBatch, SourceMutation, StoreError, UsageStore};
use transcript_scan::UsageSpeed;

pub const SCAN_CACHE_FILE_NAME: &str = "usage-scan-cache-v18.json";
pub const LEGACY_SCAN_CACHE_FILE_NAMES: [&str; 14] = [
    "usage-scan-cache-v17.json",
    "usage-scan-cache-v16.json",
    "usage-scan-cache-v15.json",
    "usage-scan-cache-v14.json",
    "usage-scan-cache-v13.json",
    "usage-scan-cache-v12.json",
    "usage-scan-cache-v11.json",
    "usage-scan-cache-v10.json",
    "usage-scan-cache-v9.json",
    "usage-scan-cache-v8.json",
    "usage-scan-cache-v7.json",
    "usage-scan-cache-v6.json",
    "usage-scan-cache-v5.json",
    "usage-scan-cache.json",
];

const USAGE_SCAN_CACHE_VERSION: f64 = 18.0;
const SPEED_COMPATIBLE_SINCE_VERSION: f64 = 4.0;
const GUARD_LENGTH: f64 = 64.0;
const CLAUDE_SYNTHETIC_MODEL: &str = "<synthetic>";

/// JavaScript `Number.isSafeInteger` for finite JSON numbers.
fn is_safe_integer(number: f64) -> bool {
    const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0; // 2^53 - 1
    number.is_finite() && number.trunc() == number && number.abs() <= MAX_SAFE_INTEGER
}

fn finite(value: Option<&Value>) -> Option<f64> {
    let number = value?.as_f64()?;
    number.is_finite().then_some(number)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ProviderKind {
    Claude,
    Codex,
    Grok,
    Pi,
    Muse,
}

impl ProviderKind {
    fn parse(value: &Value) -> Option<Self> {
        match value.as_str()? {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "grok" => Some(Self::Grok),
            "pi" => Some(Self::Pi),
            "muse" => Some(Self::Muse),
            _ => None,
        }
    }

    /// Providers whose transcript format carries parser state (`format.state !== undefined`).
    fn is_stateful(self) -> bool {
        matches!(self, Self::Codex | Self::Pi)
    }
}

// ---------------------------------------------------------------------------
// Parser-state validation (`isValidState` in usageScanCache.ts)
// ---------------------------------------------------------------------------

/// Effect `Schema.Finite`: any finite number, fractional values included.
fn valid_finite(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Number(_)))
}

fn valid_bool(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::Bool(_)))
}

fn valid_string(value: Option<&Value>) -> bool {
    matches!(value, Some(Value::String(_)))
}

/// `Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))`: a safe integer >= 0.
fn valid_token_count(value: Option<&Value>) -> bool {
    match value.and_then(Value::as_f64) {
        Some(number) => is_safe_integer(number) && number >= 0.0,
        None => false,
    }
}

fn valid_speed_literal(value: Option<&Value>) -> bool {
    matches!(
        value.and_then(Value::as_str),
        Some("standard" | "fast" | "ultrafast")
    )
}

fn valid_codex_token_usage(value: Option<&Value>) -> bool {
    let Some(Value::Object(object)) = value else {
        return false;
    };
    let keys = [
        "input_tokens",
        "cached_input_tokens",
        "cache_write_input_tokens",
        "output_tokens",
        "reasoning_output_tokens",
        "total_tokens",
    ];
    if keys.iter().any(|key| !valid_token_count(object.get(*key))) {
        return false;
    }
    let field = |key: &str| object.get(key).and_then(Value::as_f64).unwrap_or(0.0);
    let input = field("input_tokens");
    let cached = field("cached_input_tokens");
    let cache_write = field("cache_write_input_tokens");
    let output = field("output_tokens");
    let reasoning = field("reasoning_output_tokens");
    let total = field("total_tokens");
    // The schema filter arithmetic runs in JavaScript binary64.
    cached + cache_write <= input && reasoning <= output && total >= input + output
}

fn valid_codex_unreported_request(value: &Value) -> bool {
    let Some(object) = value.as_object() else {
        return false;
    };
    valid_finite(object.get("timestampMs"))
        && valid_string(object.get("model"))
        && valid_string(object.get("turnId"))
        && valid_speed_literal(object.get("speed"))
        && valid_bool(object.get("sawThreadSettings"))
        && valid_codex_token_usage(object.get("usage"))
}

fn valid_codex_state(object: &serde_json::Map<String, Value>) -> bool {
    // Required keys. Absent keys fail even when the value type would allow null.
    let required_keys = [
        "model",
        "speed",
        "sessionId",
        "lastUsageSignature",
        "lastCumulativeUsage",
        "malformedRecords",
        "sawSessionMeta",
        "modelProvider",
        "turnId",
        "sawThreadSettings",
        "suppressingForkCopies",
        "forkCopyAnchorMs",
    ];
    if required_keys.iter().any(|key| !object.contains_key(*key)) {
        return false;
    }
    if !valid_string(object.get("model"))
        || !valid_speed_literal(object.get("speed"))
        || !valid_string(object.get("sessionId"))
        || !valid_token_count(object.get("malformedRecords"))
        || !valid_bool(object.get("sawSessionMeta"))
        || !valid_string(object.get("modelProvider"))
        || !valid_string(object.get("turnId"))
        || !valid_bool(object.get("sawThreadSettings"))
        || !valid_bool(object.get("suppressingForkCopies"))
        || !valid_finite(object.get("forkCopyAnchorMs"))
    {
        return false;
    }
    match object.get("lastUsageSignature") {
        Some(Value::Null) | Some(Value::String(_)) => {}
        _ => return false,
    }
    match object.get("lastCumulativeUsage") {
        Some(Value::Null) => {}
        value @ Some(_) => {
            if !valid_codex_token_usage(value) {
                return false;
            }
        }
        None => return false,
    }
    // Optional keys validate only when present.
    if let Some(value) = object.get("sequenceStartSignature")
        && !matches!(value, Value::String(_))
    {
        return false;
    }
    if let Some(value) = object.get("latestCumulativeAtMs")
        && !valid_finite(Some(value))
    {
        return false;
    }
    if let Some(value) = object.get("unreportedRequests") {
        let Some(entries) = value.as_array() else {
            return false;
        };
        if !entries.iter().all(valid_codex_unreported_request) {
            return false;
        }
    }
    if let Some(value) = object.get("requestLedgerActive")
        && !matches!(value, Value::Bool(_))
    {
        return false;
    }
    if let Some(value) = object.get("malformedRecordTimestamps") {
        let Some(entries) = value.as_array() else {
            return false;
        };
        if !entries.iter().all(|entry| valid_finite(Some(entry))) {
            return false;
        }
    }
    true
}

/// `isValidState` in the TypeScript decoder. Stateless formats accept only `null`; stateful
/// formats accept `null` or a value passing the provider's Effect schema.
fn valid_state(provider: ProviderKind, value: &Value) -> bool {
    if value.is_null() {
        return true;
    }
    match provider {
        ProviderKind::Claude | ProviderKind::Grok | ProviderKind::Muse => false,
        ProviderKind::Pi => {
            // `{ sessionId: string }`; excess keys are allowed like the Effect schema.
            let Some(object) = value.as_object() else {
                return false;
            };
            matches!(object.get("sessionId"), Some(Value::String(_)))
        }
        ProviderKind::Codex => value.as_object().is_some_and(valid_codex_state),
    }
}

// ---------------------------------------------------------------------------
// Record row decoding
// ---------------------------------------------------------------------------

fn table_lookup<'t>(table: &'t [String], index: &Value) -> Option<&'t str> {
    let number = index.as_f64()?;
    // JavaScript property access: fractional, negative, NaN, and out-of-range indexes all miss.
    if number.trunc() != number || number < 0.0 || number >= table.len() as f64 {
        return None;
    }
    Some(&table[number as usize])
}

/// UTF-16 exact `dedupeKey.slice(0, -model.length)`; JS strings slice in UTF-16 code units.
fn slice_off_suffix_utf16(text: &str, suffix_units: usize) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let keep = units.len().saturating_sub(suffix_units);
    String::from_utf16_lossy(&units[..keep])
}

fn rewrite_legacy_grok_key(dedupe_key: &str, model: &str, timestamp_ms: f64) -> String {
    let timestamp = js_number_to_string(timestamp_ms);
    let model_suffix = format!(":{model}");
    let full_suffix = format!(":{timestamp}:{model}");
    if dedupe_key.ends_with(&model_suffix) && !dedupe_key.ends_with(&full_suffix) {
        let model_units = model.encode_utf16().count();
        let base = slice_off_suffix_utf16(dedupe_key, model_units);
        format!("{base}{timestamp}:{model}")
    } else {
        dedupe_key.to_owned()
    }
}

struct RowDecodeContext<'a> {
    models: &'a [String],
    sessions: &'a [String],
    version: f64,
    provider: ProviderKind,
}

/// Decode one positional record row. Returns `Some(None)` when the row is dropped silently
/// (Claude synthetic model rows) and `None` when the row invalidates the whole cache entry.
fn decode_row(row: &Value, context: &RowDecodeContext) -> Option<Option<PayloadRecord>> {
    let row = row.as_array()?;
    if row.len() < 11 {
        return None;
    }
    let get = |index: usize| row.get(index);

    let timestamp_ms = finite(get(0))?;
    let model = match get(1) {
        Some(index) => table_lookup(context.models, index),
        None => None,
    };
    let model = model?;
    // SPEEDS[speedIndex]: any index that is not exactly 0, 1, or 2 misses and invalidates.
    let speed_index = get(10).and_then(Value::as_f64);
    let speed = if speed_index == Some(0.0) {
        UsageSpeed::Standard
    } else if speed_index == Some(1.0) {
        UsageSpeed::Fast
    } else if speed_index == Some(2.0) {
        UsageSpeed::Ultrafast
    } else {
        return None;
    };

    // Positional optional tail in the legacy order: rateModel, unresolvedTurnId,
    // cacheCreation1h, modelCalls. Missing indexes read as undefined.
    let rate_model_index = get(11);
    let unresolved_turn_id = get(12);
    let cache_creation1h = get(13).map(|value| value);
    let model_calls_value = get(14).map(|value| value);

    let rate_model = match rate_model_index {
        // undefined and null both mean "no rate model".
        None | Some(Value::Null) => None,
        Some(index) => {
            let resolved = table_lookup(context.models, index);
            // A non-null index that does not resolve invalidates the row.
            if index.as_f64().is_some() && resolved.is_none() {
                return None;
            }
            index.as_f64()?;
            resolved
        }
    };

    // unresolvedServiceTierTurnId: non-null non-string invalidates.
    let unresolved_turn_id = match unresolved_turn_id {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => Some(value.clone()),
        Some(_) => return None,
    };

    let cache_creation1h = match cache_creation1h {
        None => 0.0,
        Some(value) => finite(Some(value))?,
    };
    let model_calls_raw = match model_calls_value {
        None => 1.0,
        Some(value) => finite(Some(value))?,
    };
    if model_calls_raw < 0.0 {
        return None;
    }

    let tokens = [
        finite(get(3))?,
        finite(get(4))?,
        finite(get(5))?,
        finite(get(6))?,
        finite(get(7))?,
    ];

    // Claude rows for the local synthetic placeholder can only exist in the cache; the parser
    // never re-emits them, so they are dropped silently without invalidating the entry.
    if context.provider == ProviderKind::Claude && model == CLAUDE_SYNTHETIC_MODEL {
        return Some(None);
    }

    let session_id = match get(2) {
        Some(index) => table_lookup(context.sessions, index).unwrap_or(""),
        None => "",
    };

    let dedupe_key = match get(8) {
        Some(Value::String(key)) => {
            // Saved copies of moved transcripts must still match the re-parsed v17 key.
            if context.provider == ProviderKind::Grok && context.version < 17.0 {
                Some(rewrite_legacy_grok_key(key, model, timestamp_ms))
            } else {
                Some(key.clone())
            }
        }
        _ => None,
    };

    let reported_cost_usd = match get(9) {
        Some(value) => finite(Some(value)),
        None => None,
    };

    let calls = model_calls_raw.trunc();
    let supports_unresolved_tier = context.version >= 7.0;

    Some(Some(PayloadRecord {
        timestamp_ms,
        model: model.to_owned(),
        rate_model: rate_model.map(str::to_owned),
        session_id: session_id.to_owned(),
        uncached_input_tokens: tokens[0],
        cached_input_tokens: tokens[1],
        cache_creation_tokens: tokens[2],
        output_tokens: tokens[3],
        reasoning_tokens: tokens[4],
        cache_creation1h_tokens: (cache_creation1h > 0.0).then_some(cache_creation1h),
        reported_cost_usd,
        speed,
        model_calls: (calls > 1.0).then_some(calls),
        unresolved_service_tier_turn_id: if supports_unresolved_tier {
            unresolved_turn_id
        } else {
            None
        },
        dedupe_key,
    }))
}

/// Returns `None` when any row invalidates the entry; rows can also be dropped silently.
fn decode_rows(rows: &Value, context: &RowDecodeContext) -> Option<Vec<PayloadRecord>> {
    let rows = rows.as_array()?;
    let mut records = Vec::with_capacity(rows.len());
    for row in rows {
        if let Some(record) = decode_row(row, context)? {
            records.push(record)
        }
    }
    Some(records)
}

// ---------------------------------------------------------------------------
// Document decoding
// ---------------------------------------------------------------------------

#[derive(Debug)]
pub struct DecodedFileEntry {
    pub path: String,
    pub size: f64,
    pub mtime_ms: f64,
    pub provider: String,
    pub records: Vec<PayloadRecord>,
    pub tail_records: Vec<PayloadRecord>,
    pub malformed_records: Vec<f64>,
    pub file_id: Option<String>,
    pub resume_offset: f64,
    pub guard_length: f64,
    pub guard_hash: f64,
    pub state_json: String,
}

#[derive(Debug, Default)]
pub struct DecodedDocument {
    pub entries: Vec<DecodedFileEntry>,
    /// `Object.keys(files).length` of the source document; zero when shape-invalid.
    pub files_key_count: usize,
    /// Root shape carried a usable version/models/sessions/files structure at all.
    pub shape_valid: bool,
}

/// Iterate a serde object in JavaScript enumeration order: canonical array-index keys first in
/// numeric order, then the remaining keys in insertion order. With `preserve_order` the serde
/// map itself is insertion-ordered and duplicate keys already collapsed last-value-wins at their
/// first insertion position, matching `JSON.parse`.
fn js_ordered_entries(object: &serde_json::Map<String, Value>) -> Vec<(&String, &Value)> {
    let mut indexed: Vec<(u64, &String, &Value)> = Vec::new();
    let mut plain: Vec<(&String, &Value)> = Vec::new();
    for (key, value) in object {
        match js_array_index_key(key) {
            Some(index) => indexed.push((index, key, value)),
            None => plain.push((key, value)),
        }
    }
    indexed.sort_by_key(|(index, _, _)| *index);
    indexed
        .into_iter()
        .map(|(_, key, value)| (key, value))
        .chain(plain)
        .collect()
}

fn decode_file_entry(
    path: &str,
    raw: &Value,
    version: f64,
    models: &[String],
    sessions: &[String],
) -> Option<DecodedFileEntry> {
    let entry = raw.as_object()?;
    let size = finite(entry.get("s"))?;
    let mtime_ms = finite(entry.get("m"))?;
    let provider = ProviderKind::parse(entry.get("p")?)?;
    if !matches!(entry.get("r"), Some(Value::Array(_))) {
        return None;
    }
    if !matches!(entry.get("t"), Some(Value::Array(_))) {
        return None;
    }
    let malformed_count = match entry.get("mr") {
        None => 0.0,
        Some(value) => value.as_f64().unwrap_or(f64::NAN),
    };
    if !is_safe_integer(malformed_count) || malformed_count < 0.0 {
        return None;
    }
    // `entry.mt ?? (...)`: both null and absent fall through to the count-based default.
    let malformed_records: Option<Vec<f64>> = match entry.get("mt") {
        None | Some(Value::Null) => {
            if malformed_count == 0.0 {
                Some(Vec::new())
            } else {
                None
            }
        }
        Some(value) => {
            let rows = value.as_array()?;
            if rows.len() as f64 != malformed_count {
                return None;
            }
            let mut timestamps = Vec::with_capacity(rows.len());
            for row in rows {
                timestamps.push(finite(Some(row))?);
            }
            Some(timestamps)
        }
    };
    // A count saved without dates cannot be limited to a window, so the file re-parses whole.
    let undated = malformed_records.is_none();

    let resume_offset = finite(entry.get("o"))?;
    let guard_length = finite(entry.get("gl"))?;
    let guard_hash = finite(entry.get("gh"))?;
    if !is_safe_integer(resume_offset)
        || resume_offset < 0.0
        || !is_safe_integer(guard_length)
        || !(0.0..=GUARD_LENGTH).contains(&guard_length)
        || guard_length > resume_offset
    {
        return None;
    }

    // Keep history for deleted rollouts, but re-parse incompatible reducer state.
    let legacy = (provider == ProviderKind::Claude && version < 13.0)
        || (provider == ProviderKind::Grok && version < 18.0)
        || (provider.is_stateful()
            && (version < 6.0
                || (provider == ProviderKind::Codex
                    && (version < 14.0 || (version < 15.0 && malformed_count > 0.0)))));
    // A corrupt state disqualifies the entry entirely; resuming with it would attach appended
    // usage to the wrong model or replay fork-copied history.
    let state = entry.get("cs").cloned().unwrap_or(Value::Null);
    if !legacy {
        let state_value = entry.get("cs");
        let valid = match state_value {
            Some(value) => valid_state(provider, value),
            // `undefined` state is invalid for every provider.
            None => false,
        };
        if !valid {
            return None;
        }
    }
    let resumable = !legacy && !undated && !(provider == ProviderKind::Codex && version < 16.0);

    let context = RowDecodeContext {
        models,
        sessions,
        version,
        provider,
    };
    let records = decode_rows(entry.get("r")?, &context)?;
    let tail_records = decode_rows(entry.get("t")?, &context)?;

    let (file_id, resume_offset, guard_length, guard_hash, state_json) = if resumable {
        let file_id = match entry.get("fi") {
            Some(Value::String(value)) => Some(value.clone()),
            _ => None,
        };
        let state_text = serde_json::to_string(&state).unwrap_or_else(|_| "null".to_owned());
        (file_id, resume_offset, guard_length, guard_hash, state_text)
    } else {
        (None, 0.0, 0.0, 0.0, "null".to_owned())
    };

    Some(DecodedFileEntry {
        path: path.to_owned(),
        size: if legacy || undated { -1.0 } else { size },
        mtime_ms,
        provider: provider_name(provider).to_owned(),
        records,
        tail_records,
        malformed_records: malformed_records.unwrap_or_default(),
        file_id,
        resume_offset,
        guard_length,
        guard_hash,
        state_json,
    })
}

fn provider_name(provider: ProviderKind) -> &'static str {
    match provider {
        ProviderKind::Claude => "claude",
        ProviderKind::Codex => "codex",
        ProviderKind::Grok => "grok",
        ProviderKind::Pi => "pi",
        ProviderKind::Muse => "muse",
    }
}

/// Port of `decodeScanCache`: invalid root shape or unsupported version yields an empty decode
/// (never an error), and corrupt entries are skipped individually.
pub fn decode_cache_document(document: &Value) -> DecodedDocument {
    let mut decoded = DecodedDocument::default();
    let Some(root) = document.as_object() else {
        return decoded;
    };
    let version = match root.get("version").and_then(Value::as_f64) {
        Some(version)
            if (SPEED_COMPATIBLE_SINCE_VERSION..=USAGE_SCAN_CACHE_VERSION).contains(&version) =>
        {
            version
        }
        _ => return decoded,
    };
    let strings = |key: &str| -> Option<Vec<String>> {
        let rows = root.get(key)?.as_array()?;
        rows.iter()
            .map(|value| value.as_str().map(str::to_owned))
            .collect()
    };
    let Some(models) = strings("models") else {
        return decoded;
    };
    let Some(sessions) = strings("sessions") else {
        return decoded;
    };
    let Some(files) = root.get("files").and_then(Value::as_object) else {
        return decoded;
    };
    decoded.shape_valid = true;
    decoded.files_key_count = files.len();
    for (path, raw) in js_ordered_entries(files) {
        if let Some(entry) = decode_file_entry(path, raw, version, &models, &sessions) {
            decoded.entries.push(entry);
        }
    }
    decoded
}

// ---------------------------------------------------------------------------
// Root-level sources / coveredSince decoding
// ---------------------------------------------------------------------------

#[derive(Debug, Default)]
pub struct DecodedSources {
    /// `(key, dir, volumeId)` in object enumeration order.
    pub sources: Vec<(String, String, String)>,
    /// `(key, sinceMs)` in object enumeration order; empty when absent or not restorable.
    pub covered_since: Vec<(String, f64)>,
    /// The root `sources` structure validated at all (decodeUnknownOption isSome).
    pub present: bool,
}

/// Port of `decodeCachedSources`: the whole structure validates or nothing is imported.
/// `coveredSince` is only restored for a complete current cache, mirroring UsageService.
pub fn decode_cached_sources(
    document: &Value,
    current: bool,
    complete: bool,
    decoded_entry_count: usize,
) -> DecodedSources {
    let mut decoded = DecodedSources::default();
    let Some(root) = document.as_object() else {
        return decoded;
    };
    let Some(sources) = root.get("sources").and_then(Value::as_object) else {
        return decoded;
    };
    let mut rows = Vec::new();
    for (key, value) in js_ordered_entries(sources) {
        let Some(object) = value.as_object() else {
            return decoded;
        };
        let (Some(dir), Some(volume_id)) = (
            object.get("dir").and_then(Value::as_str),
            object.get("volumeId").and_then(Value::as_str),
        ) else {
            return decoded;
        };
        rows.push((key.clone(), dir.to_owned(), volume_id.to_owned()));
    }
    // coveredSince is optional; when present it must validate as a record of numbers.
    let mut coverage = Vec::new();
    if let Some(value) = root.get("coveredSince") {
        let Some(entries) = value.as_object() else {
            return decoded;
        };
        for (key, since) in js_ordered_entries(entries) {
            let Some(since) = since.as_f64() else {
                return decoded;
            };
            coverage.push((key.clone(), since));
        }
    }
    decoded.present = true;
    decoded.sources = rows;
    // Coverage describes the saved files, so it needs every one, in this version's format, and
    // at least one surviving entry.
    if current && complete && decoded_entry_count > 0 {
        decoded.covered_since = coverage;
    }
    decoded
}

// ---------------------------------------------------------------------------
// Import driver
// ---------------------------------------------------------------------------

#[derive(Debug)]
pub struct ImportOutcome {
    /// Whether a legacy JSON document was found and imported at all.
    pub imported: bool,
    /// The cache file the document came from, or `None` when no legacy file existed.
    pub source_file: Option<String>,
    pub imported_files: usize,
    pub imported_sources: usize,
    /// Scan generation persisted by the import transaction.
    pub scan_generation: u64,
}

/// Locate the highest-priority legacy cache document. A missing/unreadable/unparseable file
/// falls through to the next name exactly like the TypeScript loader; a parseable document
/// stops the search even if its shape is invalid.
pub fn find_legacy_document(legacy_dir: &Path) -> Option<(String, Value, bool)> {
    let mut names = Vec::with_capacity(LEGACY_SCAN_CACHE_FILE_NAMES.len() + 1);
    names.push(SCAN_CACHE_FILE_NAME);
    names.extend(LEGACY_SCAN_CACHE_FILE_NAMES);
    for name in names {
        let path = legacy_dir.join(name);
        let Ok(text) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(document) = serde_json::from_str::<Value>(&text) else {
            continue;
        };
        let current = name == SCAN_CACHE_FILE_NAME;
        return Some((name.to_owned(), document, current));
    }
    None
}

/// Import the legacy JSON cache into the store in a single transaction. The caller decides
/// failure handling: on `Err` no partial rows persist (the transaction rolls back) and the
/// caller is expected to quarantine the SQLite file rather than serve a partial cache.
pub fn import_legacy_cache(
    store: &mut UsageStore,
    legacy_dir: &Path,
    scan_generation: u64,
) -> Result<ImportOutcome, StoreError> {
    let found = find_legacy_document(legacy_dir);
    let Some((source_name, document, current)) = found else {
        // No legacy cache existed anywhere; the import is still complete and must not retry.
        let batch = MutationBatch {
            meta_writes: vec![
                ("legacy_import_complete".to_owned(), "1".to_owned()),
                ("legacy_import_source".to_owned(), String::new()),
            ],
            ..MutationBatch::default()
        };
        store.commit_batch(&batch, scan_generation)?;
        return Ok(ImportOutcome {
            imported: false,
            source_file: None,
            imported_files: 0,
            imported_sources: 0,
            scan_generation,
        });
    };

    let decoded = decode_cache_document(&document);
    let complete = decoded.files_key_count == decoded.entries.len();
    let sources = decode_cached_sources(&document, current, complete, decoded.entries.len());

    let mut batch = MutationBatch::default();
    for entry in &decoded.entries {
        batch.upserted_files.push(FileMutation {
            path: entry.path.clone(),
            provider: entry.provider.clone(),
            size: entry.size,
            mtime_ms: entry.mtime_ms,
            file_id: entry.file_id.clone(),
            resume_offset: entry.resume_offset,
            guard_length: entry.guard_length,
            guard_hash: entry.guard_hash,
            state_json: entry.state_json.clone(),
            usage: FileUsageData {
                committed_records: entry.records.clone(),
                tail_records: entry.tail_records.clone(),
                malformed_records: entry.malformed_records.clone(),
            },
        });
    }

    // coveredSince keys share the provider\0dir key format with sources but the records are
    // independent maps in TypeScript. Coverage for a key without a sources row is preserved on
    // a synthetic row parsed from the key so the restoration never silently drops accounting.
    let coverage = &sources.covered_since;
    let mut covered_keys: Vec<&str> = Vec::new();
    for (ordinal, (key, dir, volume_id)) in sources.sources.iter().enumerate() {
        let covered_since = coverage
            .iter()
            .find(|(coverage_key, _)| coverage_key == key)
            .map(|(_, since)| *since);
        if covered_since.is_some() {
            covered_keys.push(key.as_str());
        }
        let provider = key.split('\0').next().unwrap_or("").to_owned();
        batch.upserted_sources.push(SourceMutation {
            source_key: key.clone(),
            provider,
            dir: dir.clone(),
            ordinal: ordinal as i64,
            volume_id: Some(volume_id.clone()),
            covered_since_ms: covered_since,
        });
    }
    for (key, since) in coverage {
        if covered_keys.contains(&key.as_str()) {
            continue;
        }
        if sources
            .sources
            .iter()
            .any(|(source_key, _, _)| source_key == key)
        {
            continue;
        }
        let mut parts = key.splitn(2, '\0');
        let provider = parts.next().unwrap_or("").to_owned();
        let dir = parts.next().unwrap_or("").to_owned();
        batch.upserted_sources.push(SourceMutation {
            source_key: key.clone(),
            provider,
            dir,
            ordinal: sources.sources.len() as i64,
            volume_id: None,
            covered_since_ms: Some(*since),
        });
    }

    batch
        .meta_writes
        .push(("legacy_import_complete".to_owned(), "1".to_owned()));
    batch
        .meta_writes
        .push(("legacy_import_source".to_owned(), source_name.clone()));

    let imported_files = batch.upserted_files.len();
    let imported_sources = batch.upserted_sources.len();
    store.commit_batch(&batch, scan_generation)?;

    Ok(ImportOutcome {
        imported: true,
        source_file: Some(source_name),
        imported_files,
        imported_sources,
        scan_generation,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_dir(name: &str) -> std::path::PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time after epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "stego-legacy-import-test-{name}-{}-{nonce}",
            std::process::id()
        ));
        std::fs::create_dir_all(&directory).expect("create test directory");
        directory
    }

    fn claude_state_null_entry() -> Value {
        json!({
            "s": 100,
            "m": 1730000000000i64,
            "p": "claude",
            "r": [[1730000000000i64, 0, 0, 10, 20, 5, 30, 0, "msg:req", 0.5, 0, null]],
            "t": [],
            "mr": 0,
            "o": 100,
            "gl": 64,
            "gh": 12345,
            "cs": null
        })
    }

    fn v18_document(files: Value) -> Value {
        json!({
            "files": files,
            "sources": {},
            "coveredSince": {},
            "version": 18,
            "models": ["claude-sonnet-4-6"],
            "sessions": ["session-1"]
        })
    }

    #[test]
    fn v18_entry_decodes_records_and_position() {
        let document = v18_document(json!({
            "/a.jsonl": claude_state_null_entry()
        }));
        let decoded = decode_cache_document(&document);
        assert_eq!(decoded.entries.len(), 1);
        let entry = &decoded.entries[0];
        assert_eq!(entry.path, "/a.jsonl");
        assert_eq!(entry.size, 100.0);
        assert_eq!(entry.resume_offset, 100.0);
        assert_eq!(entry.guard_length, 64.0);
        assert_eq!(entry.guard_hash, 12345.0);
        assert_eq!(entry.records.len(), 1);
        let record = &entry.records[0];
        assert_eq!(record.model, "claude-sonnet-4-6");
        assert_eq!(record.session_id, "session-1");
        assert_eq!(reported(record), Some(0.5));
        assert_eq!(record.dedupe_key.as_deref(), Some("msg:req"));
    }

    fn reported(record: &PayloadRecord) -> Option<f64> {
        record.reported_cost_usd
    }

    #[test]
    fn file_order_is_insertion_not_alphabetical() {
        let document = v18_document(json!({
            "/z.jsonl": claude_state_null_entry(),
            "/a.jsonl": claude_state_null_entry(),
            "/m.jsonl": claude_state_null_entry()
        }));
        let decoded = decode_cache_document(&document);
        let order: Vec<&str> = decoded
            .entries
            .iter()
            .map(|entry| entry.path.as_str())
            .collect();
        assert_eq!(order, vec!["/z.jsonl", "/a.jsonl", "/m.jsonl"]);
    }

    #[test]
    fn missing_state_disqualifies_non_legacy_entry() {
        let mut entry = claude_state_null_entry();
        entry.as_object_mut().unwrap().remove("cs");
        let document = v18_document(json!({ "/a.jsonl": entry }));
        let decoded = decode_cache_document(&document);
        assert_eq!(decoded.entries.len(), 0);
    }

    #[test]
    fn legacy_entries_keep_records_but_zero_position_and_negative_size() {
        // claude in a v12 document is legacy (pre-v13 cache-write semantics).
        let mut document = v18_document(json!({ "/a.jsonl": claude_state_null_entry() }));
        document["version"] = json!(12);
        let decoded = decode_cache_document(&document);
        assert_eq!(decoded.entries.len(), 1);
        let entry = &decoded.entries[0];
        assert_eq!(entry.size, -1.0);
        assert_eq!(entry.resume_offset, 0.0);
        assert_eq!(entry.guard_length, 0.0);
        assert_eq!(entry.state_json, "null");
        assert_eq!(
            entry.records.len(),
            1,
            "records are preserved for deleted history"
        );
    }

    #[test]
    fn codex_v15_with_malformed_is_legacy_but_without_is_not() {
        let codex_entry = || {
            json!({
                "s": 100,
                "m": 1730000000000i64,
                "p": "codex",
                "r": [],
                "t": [],
                "mr": 1,
                "mt": [1730000000000i64],
                "o": 100,
                "gl": 64,
                "gh": 1,
                "cs": null
            })
        };
        // codex stateful: v14 document is legacy regardless; cs null is valid so the
        // entry survives either way - check resumability instead.
        let mut document = v18_document(json!({ "/a.jsonl": codex_entry() }));
        document["version"] = json!(14);
        let decoded = decode_cache_document(&document);
        assert_eq!(decoded.entries.len(), 1);
        assert_eq!(decoded.entries[0].resume_offset, 0.0, "v14 codex is legacy");

        let mut document = v18_document(json!({ "/a.jsonl": codex_entry() }));
        document["version"] = json!(15);
        // v15 with malformedCount 1: not legacy, but codex < v16 is non-resumable.
        let decoded = decode_cache_document(&document);
        assert_eq!(decoded.entries.len(), 1);
        assert_eq!(
            decoded.entries[0].resume_offset, 0.0,
            "codex v15 is non-resumable"
        );
        assert_eq!(
            decoded.entries[0].size, 100.0,
            "v15 without legacy keeps size"
        );

        // v17 codex: fully resumable when state valid.
        let mut document = v18_document(json!({ "/a.jsonl": codex_entry() }));
        document["version"] = json!(17);
        let decoded = decode_cache_document(&document);
        assert_eq!(decoded.entries.len(), 1);
        assert_eq!(decoded.entries[0].resume_offset, 100.0);
    }

    #[test]
    fn malformed_count_without_timestamps_is_undated() {
        let mut entry = claude_state_null_entry();
        let object = entry.as_object_mut().unwrap();
        object.insert("mr".to_owned(), json!(3));
        object.remove("mt");
        let document = v18_document(json!({ "/a.jsonl": entry }));
        let decoded = decode_cache_document(&document);
        assert_eq!(decoded.entries.len(), 1);
        let entry = &decoded.entries[0];
        assert_eq!(entry.size, -1.0, "undated entries force whole reparse");
        assert_eq!(
            entry.resume_offset, 0.0,
            "undated entries are non-resumable"
        );
        assert!(entry.malformed_records.is_empty());
    }

    #[test]
    fn invalid_rows_invalidate_whole_entry() {
        let mut entry = claude_state_null_entry();
        entry.as_object_mut().unwrap().insert(
            "r".to_owned(),
            json!([[
                1730000000000i64,
                99,
                0,
                10,
                20,
                5,
                30,
                0,
                null,
                null,
                0,
                null
            ]]),
        );
        let document = v18_document(json!({ "/a.jsonl": entry }));
        let decoded = decode_cache_document(&document);
        assert_eq!(
            decoded.entries.len(),
            0,
            "bad model index invalidates the entry"
        );
    }

    #[test]
    fn optional_tail_decodes_in_legacy_order() {
        // rateModel index 0, unresolved turn id, cacheCreation1h 48, modelCalls 3.
        let row = json!([
            1730000000000i64,
            0,
            0,
            10,
            20,
            5,
            30,
            0,
            "k",
            0.25,
            2,
            0,
            "turn-9",
            48,
            3
        ]);
        let mut entry = claude_state_null_entry();
        entry
            .as_object_mut()
            .unwrap()
            .insert("r".to_owned(), json!([row]));
        let document = v18_document(json!({ "/a.jsonl": entry }));
        let decoded = decode_cache_document(&document);
        let record = &decoded.entries[0].records[0];
        assert_eq!(record.rate_model.as_deref(), Some("claude-sonnet-4-6"));
        assert_eq!(
            record.unresolved_service_tier_turn_id.as_deref(),
            Some("turn-9")
        );
        assert_eq!(record.cache_creation1h_tokens, Some(48.0));
        assert_eq!(record.model_calls, Some(3.0));
        assert_eq!(record.speed, UsageSpeed::Ultrafast);
    }

    #[test]
    fn grok_legacy_key_rewrite_inserts_timestamp() {
        let row = json!([
            1730000000000i64,
            0,
            0,
            10,
            20,
            5,
            30,
            0,
            "sess:prompt:grok-model",
            null,
            0,
            null
        ]);
        let entry = json!({
            "s": 100, "m": 1730000000000i64, "p": "grok",
            "r": [row], "t": [], "mr": 0,
            "o": 100, "gl": 64, "gh": 1, "cs": null
        });
        let mut document = json!({
            "files": { "/g.jsonl": entry },
            "version": 16,
            "models": ["grok-model"],
            "sessions": ["sess"]
        });
        let decoded = decode_cache_document(&document);
        assert_eq!(decoded.entries.len(), 1);
        assert_eq!(
            decoded.entries[0].records[0].dedupe_key.as_deref(),
            Some("sess:prompt:1730000000000:grok-model"),
            "pre-v17 grok keys gain the timestamp segment"
        );
        // v17+ documents never rewrite.
        document["version"] = json!(17);
        let decoded = decode_cache_document(&document);
        assert_eq!(
            decoded.entries[0].records[0].dedupe_key.as_deref(),
            Some("sess:prompt:grok-model")
        );
    }

    #[test]
    fn version_out_of_range_decodes_empty() {
        let mut document = v18_document(json!({ "/a.jsonl": claude_state_null_entry() }));
        document["version"] = json!(3);
        assert_eq!(decode_cache_document(&document).entries.len(), 0);
        document["version"] = json!(19);
        assert_eq!(decode_cache_document(&document).entries.len(), 0);
    }

    #[test]
    fn corrupt_state_disqualifies_but_null_state_survives() {
        // pi is stateful: cs must be null or {sessionId: string}.
        let pi_entry = |cs: Value| {
            json!({
                "s": 100, "m": 1730000000000i64, "p": "pi",
                "r": [], "t": [], "mr": 0,
                "o": 100, "gl": 64, "gh": 1, "cs": cs
            })
        };
        let document = v18_document(json!({ "/p.jsonl": pi_entry(json!({"sessionId": "s"})) }));
        let decoded = decode_cache_document(&document);
        assert_eq!(decoded.entries.len(), 1);
        assert_eq!(decoded.entries[0].resume_offset, 100.0);

        let document = v18_document(json!({ "/p.jsonl": pi_entry(json!({"sessionId": 42})) }));
        assert_eq!(decode_cache_document(&document).entries.len(), 0);

        let document = v18_document(json!({ "/p.jsonl": pi_entry(json!("oops")) }));
        assert_eq!(decode_cache_document(&document).entries.len(), 0);
    }

    #[test]
    fn import_round_trip_through_sqlite() {
        let directory = test_dir("roundtrip");
        let legacy = json!({
            "files": {
                "/z-first.jsonl": claude_state_null_entry(),
                "/a-second.jsonl": claude_state_null_entry()
            },
            "sources": {
                "claude\0/dir": {"dir": "/dir", "volumeId": "vol-1"}
            },
            "coveredSince": { "claude\0/dir": 5000 },
            "version": 18,
            "models": ["claude-sonnet-4-6"],
            "sessions": ["session-1"]
        });
        std::fs::write(
            directory.join(SCAN_CACHE_FILE_NAME),
            serde_json::to_string(&legacy).unwrap(),
        )
        .expect("write legacy cache");
        let (mut store, _) = UsageStore::open(&directory).expect("store opens");
        let outcome = import_legacy_cache(&mut store, &directory, 1).expect("import succeeds");
        assert!(outcome.imported);
        assert_eq!(outcome.imported_files, 2);
        assert_eq!(outcome.source_file.as_deref(), Some(SCAN_CACHE_FILE_NAME));

        let files = store.read_all_files().expect("read files");
        assert_eq!(files.len(), 2);
        assert_eq!(
            files[0].path, "/z-first.jsonl",
            "cache order follows insertion order"
        );
        assert_eq!(files[1].path, "/a-second.jsonl");
        let record = &files[0].usage.committed_records[0];
        assert_eq!(record.model, "claude-sonnet-4-6");

        let sources = store.read_all_sources().expect("read sources");
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].covered_since_ms, Some(5000.0));
        assert!(store.legacy_import_complete().expect("meta"));
        assert_eq!(store.persisted_scan_generation().expect("gen"), 1);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn coverage_dropped_for_incomplete_cache() {
        let directory = test_dir("incomplete");
        // Two file keys but one is corrupt: incomplete, coverage must not import.
        let mut bad_entry = claude_state_null_entry();
        bad_entry
            .as_object_mut()
            .unwrap()
            .insert("s".to_owned(), json!("not-a-number"));
        let legacy = json!({
            "files": {
                "/good.jsonl": claude_state_null_entry(),
                "/bad.jsonl": bad_entry
            },
            "sources": {
                "claude\0/dir": {"dir": "/dir", "volumeId": "vol-1"}
            },
            "coveredSince": { "claude\0/dir": 5000 },
            "version": 18,
            "models": ["claude-sonnet-4-6"],
            "sessions": ["session-1"]
        });
        std::fs::write(
            directory.join(SCAN_CACHE_FILE_NAME),
            serde_json::to_string(&legacy).unwrap(),
        )
        .expect("write legacy");
        let (mut store, _) = UsageStore::open(&directory).expect("store opens");
        import_legacy_cache(&mut store, &directory, 1).expect("import");
        let sources = store.read_all_sources().expect("sources");
        assert_eq!(sources.len(), 1, "sources rows still import");
        assert_eq!(
            sources[0].covered_since_ms, None,
            "coverage is dropped for incomplete caches"
        );
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn import_with_no_legacy_files_marks_complete() {
        let directory = test_dir("empty");
        let (mut store, _) = UsageStore::open(&directory).expect("store opens");
        let outcome = import_legacy_cache(&mut store, &directory, 1).expect("import");
        assert!(!outcome.imported);
        assert!(store.legacy_import_complete().expect("meta"));
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn unparseable_v18_falls_through_to_legacy() {
        let directory = test_dir("fallthrough");
        std::fs::write(directory.join(SCAN_CACHE_FILE_NAME), "{not json").expect("write corrupt");
        std::fs::write(
            directory.join("usage-scan-cache-v17.json"),
            serde_json::to_string(&v18_document(json!({}))).unwrap(),
        )
        .expect("write v17");
        let found = find_legacy_document(&directory).expect("document found");
        assert_eq!(found.0, "usage-scan-cache-v17.json");
        assert!(!found.2, "v17 document is not current");
        let _ = std::fs::remove_dir_all(directory);
    }
}
