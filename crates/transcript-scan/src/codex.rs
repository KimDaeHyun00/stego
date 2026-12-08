use crate::borrowed::JValue;
use serde::{Deserialize, Serialize};

use crate::jsonutil::{
    is_js_object, js_get, js_string, non_negative_integer, parse_timestamp_ms,
    safe_non_negative_integer,
};
use crate::types::{Provider, UsageRecord, UsageSpeed, UsageTokenTotals};

const FORK_COPY_MAX_GAP_MS: i64 = 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct CodexTokenUsage {
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    pub cache_write_input_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_output_tokens: u64,
    pub total_tokens: u64,
}

impl CodexTokenUsage {
    fn zero() -> Self {
        Self {
            input_tokens: 0,
            cached_input_tokens: 0,
            cache_write_input_tokens: 0,
            output_tokens: 0,
            reasoning_output_tokens: 0,
            total_tokens: 0,
        }
    }

    fn validate(self) -> Option<Self> {
        // The schema performs these arithmetic checks as JavaScript f64 operations. Each stored
        // field is itself a safe integer, but a pairwise sum may round beyond the safe range.
        if self.cached_input_tokens as f64 + self.cache_write_input_tokens as f64
            <= self.input_tokens as f64
            && self.reasoning_output_tokens <= self.output_tokens
            && self.total_tokens as f64 >= self.input_tokens as f64 + self.output_tokens as f64
        {
            Some(self)
        } else {
            None
        }
    }

    fn component_sum(&self, other: &Self) -> Option<Self> {
        // JavaScript arithmetic is f64 even when both inputs are safe integers. In particular an
        // out-of-safe-range rounded sum is rejected by the same schema after reconstruction.
        fn add(a: u64, b: u64) -> Option<u64> {
            safe_non_negative_integer(a as f64 + b as f64)
        }
        Self {
            input_tokens: add(self.input_tokens, other.input_tokens)?,
            cached_input_tokens: add(self.cached_input_tokens, other.cached_input_tokens)?,
            cache_write_input_tokens: add(
                self.cache_write_input_tokens,
                other.cache_write_input_tokens,
            )?,
            output_tokens: add(self.output_tokens, other.output_tokens)?,
            reasoning_output_tokens: add(
                self.reasoning_output_tokens,
                other.reasoning_output_tokens,
            )?,
            total_tokens: add(self.total_tokens, other.total_tokens)?,
        }
        .validate()
    }

    fn component_difference(&self, other: &Self) -> Option<Self> {
        fn subtract(a: u64, b: u64) -> Option<u64> {
            safe_non_negative_integer(a as f64 - b as f64)
        }
        Self {
            input_tokens: subtract(self.input_tokens, other.input_tokens)?,
            cached_input_tokens: subtract(self.cached_input_tokens, other.cached_input_tokens)?,
            cache_write_input_tokens: subtract(
                self.cache_write_input_tokens,
                other.cache_write_input_tokens,
            )?,
            output_tokens: subtract(self.output_tokens, other.output_tokens)?,
            reasoning_output_tokens: subtract(
                self.reasoning_output_tokens,
                other.reasoning_output_tokens,
            )?,
            total_tokens: subtract(self.total_tokens, other.total_tokens)?,
        }
        .validate()
    }
}

fn usage_field(usage: &CodexTokenUsage, field: UsageField) -> u64 {
    match field {
        UsageField::Input => usage.input_tokens,
        UsageField::CachedInput => usage.cached_input_tokens,
        UsageField::CacheWriteInput => usage.cache_write_input_tokens,
        UsageField::Output => usage.output_tokens,
        UsageField::ReasoningOutput => usage.reasoning_output_tokens,
        UsageField::Total => usage.total_tokens,
    }
}

#[derive(Debug, Clone, Copy)]
enum UsageField {
    Input,
    CachedInput,
    CacheWriteInput,
    Output,
    ReasoningOutput,
    Total,
}

const USAGE_FIELDS: [UsageField; 6] = [
    UsageField::Input,
    UsageField::CachedInput,
    UsageField::CacheWriteInput,
    UsageField::Output,
    UsageField::ReasoningOutput,
    UsageField::Total,
];

fn read_codex_token_usage(value: Option<&JValue<'_>>) -> Option<CodexTokenUsage> {
    // Unlike most JS object checks in these parsers, this schema explicitly rejects arrays.
    let raw = value?;
    if !matches!(raw, JValue::Object(_)) {
        return None;
    }

    // input_tokens and output_tokens are required numbers before defaults are applied.
    let input_number = crate::jsonutil::js_number(js_get(raw, "input_tokens"))?;
    let output_number = crate::jsonutil::js_number(js_get(raw, "output_tokens"))?;

    let input_tokens = non_negative_integer(js_get(raw, "input_tokens"))?;
    let output_tokens = non_negative_integer(js_get(raw, "output_tokens"))?;
    let cached_input_tokens = match js_get(raw, "cached_input_tokens") {
        None => 0,
        Some(_) => non_negative_integer(js_get(raw, "cached_input_tokens"))?,
    };
    let cache_write_input_tokens = match js_get(raw, "cache_write_input_tokens") {
        None => 0,
        Some(_) => non_negative_integer(js_get(raw, "cache_write_input_tokens"))?,
    };
    let reasoning_output_tokens = match js_get(raw, "reasoning_output_tokens") {
        None => 0,
        Some(_) => non_negative_integer(js_get(raw, "reasoning_output_tokens"))?,
    };
    let total_tokens = match js_get(raw, "total_tokens") {
        None => {
            // JavaScript performs this addition as f64 before schema validation. Corpus values are
            // ordinary integers, and checked addition is the exact path for them.
            if !input_number.is_finite()
                || !output_number.is_finite()
                || input_number.trunc() != input_number
                || output_number.trunc() != output_number
            {
                return None;
            }
            input_tokens.checked_add(output_tokens)?
        }
        Some(_) => non_negative_integer(js_get(raw, "total_tokens"))?,
    };

    CodexTokenUsage {
        input_tokens,
        cached_input_tokens,
        cache_write_input_tokens,
        output_tokens,
        reasoning_output_tokens,
        total_tokens,
    }
    .validate()
}

fn usage_signature(usage: &CodexTokenUsage) -> String {
    // JSON.stringify of the object constructed in readCodexTokenUsage. Property order is fixed by
    // that constructor and is significant because this string is itself persisted in parser state.
    format!(
        "{{\"input_tokens\":{},\"cached_input_tokens\":{},\"cache_write_input_tokens\":{},\"output_tokens\":{},\"reasoning_output_tokens\":{},\"total_tokens\":{}}}",
        usage.input_tokens,
        usage.cached_input_tokens,
        usage.cache_write_input_tokens,
        usage.output_tokens,
        usage.reasoning_output_tokens,
        usage.total_tokens
    )
}

fn sequence_signature(timestamp_ms: i64, usage: &CodexTokenUsage) -> String {
    format!("[{},{}]", timestamp_ms, usage_signature(usage))
}

fn date_codex_baseline(state: &mut CodexScanState, timestamp_ms: i64) {
    state.latest_cumulative_at_ms = Some(
        state
            .latest_cumulative_at_ms
            .unwrap_or(timestamp_ms)
            .max(timestamp_ms),
    );
}

fn rebase_codex_usage(state: &mut CodexScanState, cumulative: CodexTokenUsage, timestamp_ms: i64) {
    state.last_cumulative_usage = Some(cumulative);
    date_codex_baseline(state, timestamp_ms);
    state.unreported_requests = None;
    if cumulative.input_tokens as f64 + cumulative.output_tokens as f64 == 0.0 {
        state.sequence_start_signature = None;
    }
}

fn advance_codex_usage(
    previous: Option<&CodexTokenUsage>,
    last: &CodexTokenUsage,
) -> Option<CodexTokenUsage> {
    previous
        .copied()
        .unwrap_or_else(CodexTokenUsage::zero)
        .component_sum(last)
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CodexUnreportedRequest {
    #[serde(rename = "timestampMs")]
    pub timestamp_ms: i64,
    pub model: String,
    #[serde(rename = "turnId")]
    pub turn_id: String,
    pub speed: UsageSpeed,
    #[serde(rename = "sawThreadSettings")]
    pub saw_thread_settings: bool,
    pub usage: CodexTokenUsage,
}

#[derive(Debug, Clone)]
pub struct CodexRequestAttribution {
    pub timestamp_ms: i64,
    pub model: String,
    pub turn_id: String,
    pub speed: UsageSpeed,
    pub saw_thread_settings: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CodexScanState {
    pub model: String,
    pub speed: UsageSpeed,
    #[serde(rename = "sessionId")]
    pub session_id: String,
    #[serde(rename = "lastUsageSignature")]
    pub last_usage_signature: Option<String>,
    #[serde(rename = "lastCumulativeUsage")]
    pub last_cumulative_usage: Option<CodexTokenUsage>,
    #[serde(
        rename = "sequenceStartSignature",
        skip_serializing_if = "Option::is_none"
    )]
    pub sequence_start_signature: Option<String>,
    #[serde(
        rename = "latestCumulativeAtMs",
        skip_serializing_if = "Option::is_none"
    )]
    pub latest_cumulative_at_ms: Option<i64>,
    #[serde(rename = "unreportedRequests", skip_serializing_if = "Option::is_none")]
    pub unreported_requests: Option<Vec<CodexUnreportedRequest>>,
    #[serde(
        rename = "requestLedgerActive",
        skip_serializing_if = "Option::is_none"
    )]
    pub request_ledger_active: Option<bool>,
    #[serde(rename = "malformedRecords")]
    pub malformed_records: u64,
    #[serde(
        rename = "malformedRecordTimestamps",
        skip_serializing_if = "Option::is_none"
    )]
    pub malformed_record_timestamps: Option<Vec<i64>>,
    #[serde(rename = "sawSessionMeta")]
    pub saw_session_meta: bool,
    #[serde(rename = "modelProvider")]
    pub model_provider: String,
    #[serde(rename = "turnId")]
    pub turn_id: String,
    #[serde(rename = "sawThreadSettings")]
    pub saw_thread_settings: bool,
    #[serde(rename = "suppressingForkCopies")]
    pub suppressing_fork_copies: bool,
    #[serde(rename = "forkCopyAnchorMs")]
    pub fork_copy_anchor_ms: i64,
}

fn decode_schema_usage(value: &serde_json::Value) -> Option<CodexTokenUsage> {
    let object = value.as_object()?;
    fn integer(object: &serde_json::Map<String, serde_json::Value>, key: &str) -> Option<u64> {
        safe_non_negative_integer(object.get(key)?.as_f64()?)
    }
    CodexTokenUsage {
        input_tokens: integer(object, "input_tokens")?,
        cached_input_tokens: integer(object, "cached_input_tokens")?,
        cache_write_input_tokens: integer(object, "cache_write_input_tokens")?,
        output_tokens: integer(object, "output_tokens")?,
        reasoning_output_tokens: integer(object, "reasoning_output_tokens")?,
        total_tokens: integer(object, "total_tokens")?,
    }
    .validate()
}

fn decode_schema_speed(value: &serde_json::Value) -> Option<UsageSpeed> {
    match value.as_str()? {
        "standard" => Some(UsageSpeed::Standard),
        "fast" => Some(UsageSpeed::Fast),
        "ultrafast" => Some(UsageSpeed::Ultrafast),
        _ => None,
    }
}

fn decode_required_integer(value: &serde_json::Value) -> Option<i64> {
    let number = value.as_f64()?;
    if !number.is_finite()
        || number.trunc() != number
        || number < i64::MIN as f64
        || number > i64::MAX as f64
    {
        return None;
    }
    Some(number as i64)
}

fn decode_unreported_request(value: &serde_json::Value) -> Option<CodexUnreportedRequest> {
    let object = value.as_object()?;
    Some(CodexUnreportedRequest {
        timestamp_ms: decode_required_integer(object.get("timestampMs")?)?,
        model: object.get("model")?.as_str()?.to_owned(),
        turn_id: object.get("turnId")?.as_str()?.to_owned(),
        speed: decode_schema_speed(object.get("speed")?)?,
        saw_thread_settings: object.get("sawThreadSettings")?.as_bool()?,
        usage: decode_schema_usage(object.get("usage")?)?,
    })
}

/// Decode persisted Codex parser state with the same required-key/type/invariant checks as the
/// TypeScript Effect Schema. Serde's derive treats missing `Option` keys as `None`, but the two
/// nullable baseline fields are required keys in the oracle schema, so state validation lives here.
pub fn decode_codex_scan_state(value: &serde_json::Value) -> Option<CodexScanState> {
    let object = value.as_object()?;
    let required = [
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
    if required.iter().any(|key| !object.contains_key(*key)) {
        return None;
    }

    let last_usage_signature = match object.get("lastUsageSignature")? {
        serde_json::Value::Null => None,
        serde_json::Value::String(value) => Some(value.clone()),
        _ => return None,
    };
    let last_cumulative_usage = match object.get("lastCumulativeUsage")? {
        serde_json::Value::Null => None,
        value => Some(decode_schema_usage(value)?),
    };
    let sequence_start_signature = match object.get("sequenceStartSignature") {
        None => None,
        Some(serde_json::Value::String(value)) => Some(value.clone()),
        Some(_) => return None,
    };
    let latest_cumulative_at_ms = match object.get("latestCumulativeAtMs") {
        None => None,
        Some(value) => Some(decode_required_integer(value)?),
    };
    let unreported_requests = match object.get("unreportedRequests") {
        None => None,
        Some(serde_json::Value::Array(values)) => Some(
            values
                .iter()
                .map(decode_unreported_request)
                .collect::<Option<Vec<_>>>()?,
        ),
        Some(_) => return None,
    };
    let request_ledger_active = match object.get("requestLedgerActive") {
        None => None,
        Some(serde_json::Value::Bool(value)) => Some(*value),
        Some(_) => return None,
    };
    let malformed_record_timestamps = match object.get("malformedRecordTimestamps") {
        None => None,
        Some(serde_json::Value::Array(values)) => Some(
            values
                .iter()
                .map(decode_required_integer)
                .collect::<Option<Vec<_>>>()?,
        ),
        Some(_) => return None,
    };

    Some(CodexScanState {
        model: object.get("model")?.as_str()?.to_owned(),
        speed: decode_schema_speed(object.get("speed")?)?,
        session_id: object.get("sessionId")?.as_str()?.to_owned(),
        last_usage_signature,
        last_cumulative_usage,
        sequence_start_signature,
        latest_cumulative_at_ms,
        unreported_requests,
        request_ledger_active,
        malformed_records: safe_non_negative_integer(object.get("malformedRecords")?.as_f64()?)?,
        malformed_record_timestamps,
        saw_session_meta: object.get("sawSessionMeta")?.as_bool()?,
        model_provider: object.get("modelProvider")?.as_str()?.to_owned(),
        turn_id: object.get("turnId")?.as_str()?.to_owned(),
        saw_thread_settings: object.get("sawThreadSettings")?.as_bool()?,
        suppressing_fork_copies: object.get("suppressingForkCopies")?.as_bool()?,
        fork_copy_anchor_ms: decode_required_integer(object.get("forkCopyAnchorMs")?)?,
    })
}

impl CodexScanState {
    pub fn initial() -> Self {
        Self {
            model: String::new(),
            speed: UsageSpeed::Standard,
            session_id: String::new(),
            last_usage_signature: None,
            last_cumulative_usage: None,
            sequence_start_signature: None,
            latest_cumulative_at_ms: None,
            unreported_requests: None,
            request_ledger_active: None,
            malformed_records: 0,
            malformed_record_timestamps: None,
            saw_session_meta: false,
            model_provider: String::new(),
            turn_id: String::new(),
            saw_thread_settings: false,
            suppressing_fork_copies: false,
            fork_copy_anchor_ms: 0,
        }
    }

    pub fn malformed_timestamps(&self) -> Vec<i64> {
        self.malformed_record_timestamps.clone().unwrap_or_default()
    }
}

fn is_forked_session_meta(payload: &JValue<'_>) -> bool {
    if js_string(js_get(payload, "forked_from_id")).is_some() {
        return true;
    }
    let Some(source) = js_get(payload, "source") else {
        return false;
    };
    if !is_js_object(source) {
        return false;
    }
    let Some(subagent) = js_get(source, "subagent") else {
        return false;
    };
    if !is_js_object(subagent) {
        return false;
    }
    let Some(spawn) = js_get(subagent, "thread_spawn") else {
        return false;
    };
    if !is_js_object(spawn) {
        return false;
    }
    js_string(js_get(spawn, "parent_thread_id")).is_some()
}

fn is_fork_copy(state: &mut CodexScanState, timestamp_ms: i64) -> bool {
    if !state.suppressing_fork_copies {
        return false;
    }
    if timestamp_ms - state.fork_copy_anchor_ms < FORK_COPY_MAX_GAP_MS {
        state.fork_copy_anchor_ms = timestamp_ms;
        return true;
    }
    state.suppressing_fork_copies = false;
    state.last_usage_signature = None;
    false
}

fn codex_attribution(state: &CodexScanState, timestamp_ms: i64) -> CodexRequestAttribution {
    CodexRequestAttribution {
        timestamp_ms,
        model: state.model.clone(),
        turn_id: state.turn_id.clone(),
        speed: state.speed,
        saw_thread_settings: state.saw_thread_settings,
    }
}

fn attribution_to_unreported(
    attribution: &CodexRequestAttribution,
    usage: CodexTokenUsage,
) -> CodexUnreportedRequest {
    CodexUnreportedRequest {
        timestamp_ms: attribution.timestamp_ms,
        model: attribution.model.clone(),
        turn_id: attribution.turn_id.clone(),
        speed: attribution.speed,
        saw_thread_settings: attribution.saw_thread_settings,
        usage,
    }
}

fn codex_request_record(
    state: &CodexScanState,
    usage: &CodexTokenUsage,
    attribution: &CodexRequestAttribution,
) -> UsageRecord {
    let input_tokens = usage.input_tokens;
    let cached_input_tokens = usage.cached_input_tokens;
    let cache_creation_tokens = usage.cache_write_input_tokens;
    let output_tokens = usage.output_tokens;

    UsageRecord {
        provider: Provider::Codex,
        timestamp_ms: attribution.timestamp_ms as f64,
        model: attribution.model.clone(),
        rate_model: None,
        session_id: state.session_id.clone(),
        totals: UsageTokenTotals {
            uncached_input_tokens: input_tokens - cached_input_tokens - cache_creation_tokens,
            cached_input_tokens,
            cache_creation_tokens,
            output_tokens,
            reasoning_tokens: usage.reasoning_output_tokens,
        },
        cache_creation1h_tokens: None,
        reported_cost_usd: None,
        speed: attribution.speed,
        model_calls: None,
        unresolved_service_tier_turn_id: if !attribution.saw_thread_settings
            && state.model_provider == "openai"
            && !state.session_id.is_empty()
            && !attribution.turn_id.is_empty()
        {
            Some(attribution.turn_id.clone())
        } else {
            None
        },
        dedupe_key: None,
    }
}

fn attribution_from_unreported(request: &CodexUnreportedRequest) -> CodexRequestAttribution {
    CodexRequestAttribution {
        timestamp_ms: request.timestamp_ms,
        model: request.model.clone(),
        turn_id: request.turn_id.clone(),
        speed: request.speed,
        saw_thread_settings: request.saw_thread_settings,
    }
}

fn note_malformed_record(state: &mut CodexScanState, timestamp_ms: i64, count: u64) {
    state.malformed_records += count;
    let timestamps = state
        .malformed_record_timestamps
        .get_or_insert_with(Vec::new);
    for _ in 0..count {
        timestamps.push(timestamp_ms);
    }
}

fn unreported_requests(
    previous: Option<&CodexTokenUsage>,
    cumulative: &CodexTokenUsage,
    last: &CodexTokenUsage,
    pending: Option<&[CodexUnreportedRequest]>,
) -> Option<Vec<CodexUnreportedRequest>> {
    let previous = previous?;
    let pending = pending?;
    if pending.is_empty() {
        // The TypeScript implementation would throw here because pending.at(-1) is undefined.
        // Treating it as no bridge is the total-function equivalent; corpus states never do this.
        return None;
    }
    for field in USAGE_FIELDS {
        let counter_delta =
            usage_field(cumulative, field) as f64 - usage_field(previous, field) as f64;
        let pending_sum: f64 = pending
            .iter()
            .map(|request| usage_field(&request.usage, field) as f64)
            .sum();
        if counter_delta != pending_sum {
            return None;
        }
    }
    let final_request = pending.last()?;
    let remainder = final_request.usage.component_difference(last)?;
    let mut bridged: Vec<_> = pending[..pending.len() - 1].to_vec();
    let mut final_with_remainder = final_request.clone();
    final_with_remainder.usage = remainder;
    bridged.push(final_with_remainder);
    bridged.retain(|request| {
        request.usage.input_tokens as f64 + request.usage.output_tokens as f64 > 0.0
    });
    Some(bridged)
}

fn discarded_requests(pending: Option<&[CodexUnreportedRequest]>, last: &CodexTokenUsage) -> u64 {
    let Some(pending) = pending else {
        return 0;
    };
    let Some(final_request) = pending.last() else {
        return 0;
    };
    let reported = USAGE_FIELDS
        .iter()
        .all(|field| usage_field(&final_request.usage, *field) == usage_field(last, *field));
    pending.len() as u64 - u64::from(reported)
}

fn codex_speed(service_tier: Option<&JValue<'_>>) -> UsageSpeed {
    match js_string(service_tier) {
        Some("priority") | Some("fast") => UsageSpeed::Fast,
        Some("ultrafast") => UsageSpeed::Ultrafast,
        _ => UsageSpeed::Standard,
    }
}

pub fn parse_codex_line(line: &str, state: &mut CodexScanState) -> Vec<UsageRecord> {
    let Some(projected) = crate::project::project_json_for_provider(line, Provider::Codex) else {
        return Vec::new();
    };
    parse_codex_record(&projected, state)
}

pub fn parse_codex_record(parsed: &JValue<'_>, state: &mut CodexScanState) -> Vec<UsageRecord> {
    if !is_js_object(parsed) {
        return Vec::new();
    }
    let Some(payload) = js_get(parsed, "payload") else {
        return Vec::new();
    };
    if !is_js_object(payload) {
        return Vec::new();
    }
    let payload_type = js_string(js_get(payload, "type"));

    if js_string(js_get(parsed, "type")) == Some("session_meta") {
        // Only the first meta identifies this session; copied ancestor metas would misattribute later records.
        if state.saw_session_meta {
            return Vec::new();
        }
        state.saw_session_meta = true;
        let id = match js_get(payload, "id") {
            None | Some(JValue::Null) => js_get(payload, "session_id"),
            some => some,
        };
        if let Some(id) = js_string(id) {
            state.session_id = id.to_owned();
        }
        if let Some(provider) = js_string(js_get(payload, "model_provider")) {
            state.model_provider = provider.to_owned();
        }
        if let Some(meta_timestamp_ms) = parse_timestamp_ms(js_get(parsed, "timestamp")) {
            if is_forked_session_meta(payload) {
                state.suppressing_fork_copies = true;
                state.fork_copy_anchor_ms = meta_timestamp_ms;
            }
        }
        return Vec::new();
    }

    if js_string(js_get(parsed, "type")) == Some("turn_context") {
        state.request_ledger_active = Some(false);
        let model = js_string(js_get(payload, "model"));
        if let Some(model) = model {
            state.model = model.to_owned();
        }
        state.turn_id = if js_string(js_get(payload, "turn_id")).is_some()
            && model.is_some_and(|model| !model.is_empty())
        {
            js_string(js_get(payload, "turn_id")).unwrap().to_owned()
        } else {
            String::new()
        };
        return Vec::new();
    }

    // Request ledgers include spending that context snapshots can omit.
    if js_string(js_get(parsed, "type")) == Some("token_usage_record") {
        let timestamp_ms = parse_timestamp_ms(js_get(parsed, "timestamp"));
        let usage = read_codex_token_usage(js_get(payload, "usage"));
        let (Some(timestamp_ms), Some(usage)) = (timestamp_ms, usage) else {
            return Vec::new();
        };
        if state.model.is_empty() {
            return Vec::new();
        }
        // Copied history is already billed in the parent.
        if is_fork_copy(state, timestamp_ms) {
            return Vec::new();
        }
        let response_id = js_string(js_get(payload, "response_id"));
        if let Some(response_id) = response_id.filter(|id| !id.is_empty()) {
            let pending = state.unreported_requests.clone().unwrap_or_default();
            state.request_ledger_active = Some(true);
            for request in &pending {
                state.last_cumulative_usage =
                    advance_codex_usage(state.last_cumulative_usage.as_ref(), &request.usage);
            }
            state.last_cumulative_usage =
                advance_codex_usage(state.last_cumulative_usage.as_ref(), &usage);
            date_codex_baseline(state, timestamp_ms);
            state.unreported_requests = None;

            let mut output: Vec<UsageRecord> = pending
                .iter()
                .map(|request| {
                    codex_request_record(
                        state,
                        &request.usage,
                        &attribution_from_unreported(request),
                    )
                })
                .collect();
            let attribution = codex_attribution(state, timestamp_ms);
            let mut current = codex_request_record(state, &usage, &attribution);
            current.dedupe_key = Some(format!(
                "[\"codex\",{},{}]",
                serde_json::to_string(&state.session_id).unwrap_or_else(|_| "\"\"".to_string()),
                serde_json::to_string(response_id).unwrap_or_else(|_| "\"\"".to_string())
            ));
            output.push(current);
            return output;
        }
        state.request_ledger_active = Some(false);
        let attribution = codex_attribution(state, timestamp_ms);
        state
            .unreported_requests
            .get_or_insert_with(Vec::new)
            .push(attribution_to_unreported(&attribution, usage));
        return Vec::new();
    }

    if payload_type == Some("thread_settings_applied") {
        state.saw_thread_settings = true;
        if let Some(settings) = js_get(payload, "thread_settings") {
            if is_js_object(settings) {
                state.speed = codex_speed(js_get(settings, "service_tier"));
            }
        }
        return Vec::new();
    }

    if payload_type != Some("token_count") {
        return Vec::new();
    }

    let Some(info) = js_get(payload, "info") else {
        return Vec::new();
    };
    if !is_js_object(info) {
        return Vec::new();
    }

    // Codex may re-emit these counters after the model or timestamp becomes available.
    let Some(timestamp_ms) = parse_timestamp_ms(js_get(parsed, "timestamp")) else {
        return Vec::new();
    };
    if state.model.is_empty() {
        return Vec::new();
    }

    let last = read_codex_token_usage(js_get(info, "last_token_usage"));
    let raw_cumulative = js_get(info, "total_token_usage");
    let has_cumulative = matches!(raw_cumulative, Some(value) if !value.is_null());
    let cumulative = if has_cumulative {
        read_codex_token_usage(raw_cumulative)
    } else {
        None
    };

    if is_fork_copy(state, timestamp_ms) {
        // Copied history is already billed in the parent, but establishes the child's baseline.
        let signature = last.as_ref().map(usage_signature);
        if let Some(cumulative) = cumulative {
            rebase_codex_usage(state, cumulative, timestamp_ms);
        } else if !has_cumulative {
            if let Some(last) = last.as_ref() {
                if signature != state.last_usage_signature {
                    state.last_cumulative_usage =
                        advance_codex_usage(state.last_cumulative_usage.as_ref(), last);
                    date_codex_baseline(state, timestamp_ms);
                }
            }
        }
        state.last_usage_signature = signature;
        return Vec::new();
    }

    // Context snapshots can rewind on resume and omit compaction spending; identified requests are authoritative.
    if state.request_ledger_active == Some(true) {
        if let Some(cumulative) = cumulative {
            rebase_codex_usage(state, cumulative, timestamp_ms);
        }
        return Vec::new();
    }

    let previous = state.last_cumulative_usage;
    let latest_cumulative_at_ms = state.latest_cumulative_at_ms;
    let pending = state.unreported_requests.clone();
    // A valid snapshot remains the next baseline even when its paired request is malformed.
    if let Some(cumulative) = cumulative {
        rebase_codex_usage(state, cumulative, timestamp_ms);
    }
    let Some(last) = last else {
        note_malformed_record(state, timestamp_ms, 1);
        return Vec::new();
    };
    if has_cumulative && cumulative.is_none() {
        note_malformed_record(state, timestamp_ms, 1);
        return Vec::new();
    }

    // Zero-component counters report context size, not a request.
    if last.input_tokens as f64 + last.output_tokens as f64 == 0.0 {
        state.last_usage_signature = None;
        return Vec::new();
    }

    if let (Some(cumulative), Some(previous)) = (cumulative, previous) {
        if USAGE_FIELDS
            .iter()
            .all(|field| usage_field(&cumulative, *field) == usage_field(&previous, *field))
        {
            return Vec::new();
        }
    }

    if last.total_tokens as f64 != last.input_tokens as f64 + last.output_tokens as f64 {
        note_malformed_record(state, timestamp_ms, 1);
        return Vec::new();
    }

    let signature = usage_signature(&last);
    let mut unreported: Vec<CodexUnreportedRequest> = Vec::new();
    if let Some(cumulative) = cumulative {
        // A session resumed in a new Codex process restarts its cumulative counters at this request.
        let restarted = USAGE_FIELDS
            .iter()
            .all(|field| usage_field(&cumulative, *field) == usage_field(&last, *field));
        let sequence_start = sequence_signature(timestamp_ms, &last);
        // Only the same event is a replay; a later request can restart with identical counters.
        if restarted && state.sequence_start_signature.as_deref() == Some(sequence_start.as_str()) {
            state.last_cumulative_usage = previous;
            if latest_cumulative_at_ms.is_none() {
                state.latest_cumulative_at_ms = None;
            }
            return Vec::new();
        }
        // Forks and paginated continuations can inherit totals without copying a counter snapshot.
        let lowered = previous.is_some_and(|previous| {
            USAGE_FIELDS
                .iter()
                .any(|field| usage_field(&cumulative, *field) < usage_field(&previous, *field))
        });
        let rewound =
            lowered && latest_cumulative_at_ms.is_some_and(|latest| timestamp_ms > latest);
        let reconciled = match previous {
            None => cumulative.component_difference(&last).is_some(),
            Some(_) if rewound => cumulative.component_difference(&last).is_some(),
            Some(previous) => USAGE_FIELDS.iter().all(|field| {
                usage_field(&cumulative, *field) as f64 - usage_field(&previous, *field) as f64
                    == usage_field(&last, *field) as f64
            }),
        };
        if !restarted && !reconciled {
            let bridged =
                unreported_requests(previous.as_ref(), &cumulative, &last, pending.as_deref());
            match bridged {
                None => {
                    // A rejected snapshot from before the baseline's time is a replay, not the next baseline.
                    let replayed = latest_cumulative_at_ms.is_some_and(|latest| {
                        timestamp_ms < latest
                            || (timestamp_ms == latest
                                && lowered
                                && cumulative.input_tokens as f64 + cumulative.output_tokens as f64
                                    > 0.0)
                    });
                    if replayed {
                        state.last_cumulative_usage = previous;
                        if let Some(pending) = pending {
                            state.unreported_requests = Some(pending);
                        }
                    }
                    note_malformed_record(state, timestamp_ms, 1);
                    return Vec::new();
                }
                Some(bridged) => {
                    unreported = bridged;
                }
            }
        } else if !restarted && rewound {
            note_malformed_record(
                state,
                timestamp_ms,
                discarded_requests(pending.as_deref(), &last),
            );
        }
        if restarted {
            state.sequence_start_signature = Some(sequence_start);
        }
    } else {
        if Some(signature.as_str()) == state.last_usage_signature.as_deref() {
            return Vec::new();
        }
        // Advance expected totals for billed legacy requests so a cumulative re-emission is stale.
        let Some(advanced) = advance_codex_usage(previous.as_ref(), &last) else {
            note_malformed_record(state, timestamp_ms, 1);
            return Vec::new();
        };
        state.last_cumulative_usage = Some(advanced);
        date_codex_baseline(state, timestamp_ms);
    }
    state.last_usage_signature = Some(signature);

    let mut output: Vec<UsageRecord> = unreported
        .iter()
        .map(|request| {
            codex_request_record(state, &request.usage, &attribution_from_unreported(request))
        })
        .collect();
    let attribution = codex_attribution(state, timestamp_ms);
    output.push(codex_request_record(state, &last, &attribution));
    output
}
