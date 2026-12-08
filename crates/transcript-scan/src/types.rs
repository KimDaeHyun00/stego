use serde::{Deserialize, Serialize, Serializer};

/// JSON.stringify has one number type: integral f64 values (including -0) print as integers.
/// serde_json otherwise preserves Rust's float syntax as `0.0`, which is a different serde_json
/// value even though it is the same JavaScript number. Use JavaScript's canonical spelling here.
fn serialize_js_number<S>(value: &f64, serializer: S) -> Result<S::Ok, S::Error>
where
    S: Serializer,
{
    let number = *value;
    if number.is_finite()
        && number.trunc() == number
        && number >= i64::MIN as f64
        && number <= i64::MAX as f64
    {
        serializer.serialize_i64(number as i64)
    } else {
        serializer.serialize_f64(number)
    }
}

fn serialize_js_number_option<S>(value: &Option<f64>, serializer: S) -> Result<S::Ok, S::Error>
where
    S: Serializer,
{
    match value {
        None => serializer.serialize_none(),
        Some(number) => serialize_js_number(number, serializer),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    Claude,
    Codex,
    Grok,
    Pi,
    Muse,
}

impl Provider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Grok => "grok",
            Self::Pi => "pi",
            Self::Muse => "muse",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "claude" => Some(Self::Claude),
            "codex" => Some(Self::Codex),
            "grok" => Some(Self::Grok),
            "pi" => Some(Self::Pi),
            "muse" => Some(Self::Muse),
            _ => None,
        }
    }

    pub const ALL: [Self; 5] = [Self::Claude, Self::Codex, Self::Grok, Self::Pi, Self::Muse];
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum UsageSpeed {
    Standard,
    Fast,
    Ultrafast,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UsageTokenTotals {
    #[serde(rename = "uncachedInputTokens")]
    pub uncached_input_tokens: u64,
    #[serde(rename = "cachedInputTokens")]
    pub cached_input_tokens: u64,
    #[serde(rename = "cacheCreationTokens")]
    pub cache_creation_tokens: u64,
    #[serde(rename = "outputTokens")]
    pub output_tokens: u64,
    #[serde(rename = "reasoningTokens")]
    pub reasoning_tokens: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct UsageRecord {
    pub provider: Provider,
    #[serde(rename = "timestampMs", serialize_with = "serialize_js_number")]
    pub timestamp_ms: f64,
    pub model: String,
    #[serde(rename = "rateModel", skip_serializing_if = "Option::is_none")]
    pub rate_model: Option<String>,
    #[serde(rename = "sessionId")]
    pub session_id: String,
    pub totals: UsageTokenTotals,
    #[serde(
        rename = "cacheCreation1hTokens",
        skip_serializing_if = "Option::is_none"
    )]
    pub cache_creation1h_tokens: Option<u64>,
    #[serde(
        rename = "reportedCostUsd",
        serialize_with = "serialize_js_number_option"
    )]
    pub reported_cost_usd: Option<f64>,
    pub speed: UsageSpeed,
    #[serde(rename = "modelCalls", skip_serializing_if = "Option::is_none")]
    pub model_calls: Option<u64>,
    #[serde(
        rename = "unresolvedServiceTierTurnId",
        skip_serializing_if = "Option::is_none"
    )]
    pub unresolved_service_tier_turn_id: Option<String>,
    #[serde(rename = "dedupeKey")]
    pub dedupe_key: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ResumePosition {
    #[serde(rename = "resumeOffset")]
    pub resume_offset: u64,
    #[serde(rename = "guardLength")]
    pub guard_length: u64,
    #[serde(rename = "guardHash")]
    pub guard_hash: u32,
    pub state: serde_json::Value,
}

impl From<&TranscriptParsePosition> for ResumePosition {
    fn from(position: &TranscriptParsePosition) -> Self {
        Self {
            resume_offset: position.resume_offset,
            guard_length: position.guard_length,
            guard_hash: position.guard_hash,
            state: position.state.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptParsePosition {
    #[serde(rename = "resumeOffset")]
    pub resume_offset: u64,
    #[serde(rename = "guardLength")]
    pub guard_length: u64,
    #[serde(rename = "guardHash")]
    pub guard_hash: u32,
    pub state: serde_json::Value,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TranscriptParseResult {
    pub records: Vec<UsageRecord>,
    #[serde(rename = "tailRecords")]
    pub tail_records: Vec<UsageRecord>,
    #[serde(rename = "malformedRecords")]
    pub malformed_records: Vec<i64>,
    pub position: TranscriptParsePosition,
    pub resumed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ConformanceDocument {
    pub schema: String,
    pub provider: Provider,
    pub fixture: String,
    #[serde(rename = "inputBytes")]
    pub input_bytes: u64,
    #[serde(rename = "inputSha256")]
    pub input_sha256: String,
    pub records: Vec<UsageRecord>,
    #[serde(rename = "tailRecords")]
    pub tail_records: Vec<UsageRecord>,
    #[serde(rename = "malformedRecords")]
    pub malformed_records: Vec<i64>,
    #[serde(rename = "scanCacheCommittedRecords")]
    pub scan_cache_committed_records: Vec<UsageRecord>,
    pub position: TranscriptParsePosition,
    pub resumed: bool,
}
