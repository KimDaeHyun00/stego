use serde::{Deserialize, Serialize};

use crate::borrowed::JValue;
use crate::jsonutil::{js_get, js_number, js_string, parse_iso_timestamp_ms, token_count};
use crate::types::{Provider, UsageRecord, UsageSpeed, UsageTokenTotals};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PiScanState {
    #[serde(rename = "sessionId")]
    pub session_id: String,
}

impl PiScanState {
    pub fn initial() -> Self {
        Self {
            session_id: String::new(),
        }
    }
}

fn non_empty_string<'v>(value: Option<&'v JValue<'_>>) -> Option<&'v str> {
    js_string(value).filter(|value| !value.is_empty())
}

/// Decode the Usage struct shared by the Pi entry variants. Unlike the hand-rolled Claude/Grok
/// gates, this shape comes from Effect Schema.Struct: arrays are not objects here, optional fields
/// may be absent, and a present `cost` object must contain `total` (whose value is Unknown).
fn read_pi_usage<'v>(value: Option<&'v JValue<'_>>) -> Option<&'v JValue<'v>> {
    let usage = value?;
    if !usage.is_object() {
        return None;
    }
    if let Some(cost) = js_get(usage, "cost") {
        if !cost.is_object() || js_get(cost, "total").is_none() {
            return None;
        }
    }
    Some(usage)
}

struct PiAssistant<'v> {
    provider: &'v str,
    model: &'v str,
    response_model: Option<&'v str>,
    usage: &'v JValue<'v>,
}

enum PiMessage<'v> {
    Assistant(PiAssistant<'v>),
    ToolResult { usage: &'v JValue<'v> },
}

enum PiEntry<'v> {
    Session {
        id: &'v str,
    },
    Message {
        id: &'v str,
        timestamp: &'v str,
        message: PiMessage<'v>,
    },
    Usage {
        id: &'v str,
        timestamp: &'v str,
        provider: &'v str,
        model: &'v str,
        usage: &'v JValue<'v>,
    },
    Auxiliary {
        id: &'v str,
        timestamp: &'v str,
        usage: &'v JValue<'v>,
    },
}

fn decode_pi_entry<'v>(parsed: &'v JValue<'_>) -> Option<PiEntry<'v>> {
    if !parsed.is_object() {
        return None;
    }
    let entry_type = js_string(js_get(parsed, "type"))?;
    match entry_type {
        "session" => Some(PiEntry::Session {
            id: non_empty_string(js_get(parsed, "id"))?,
        }),
        "message" => {
            let id = non_empty_string(js_get(parsed, "id"))?;
            let timestamp = js_string(js_get(parsed, "timestamp"))?;
            let message = js_get(parsed, "message")?;
            if !message.is_object() {
                return None;
            }
            let role = js_string(js_get(message, "role"))?;
            let message = match role {
                "assistant" => {
                    let provider = non_empty_string(js_get(message, "provider"))?;
                    let model = non_empty_string(js_get(message, "model"))?;
                    let response_model = match js_get(message, "responseModel") {
                        None => None,
                        Some(value) => Some(non_empty_string(Some(value))?),
                    };
                    let usage = read_pi_usage(js_get(message, "usage"))?;
                    PiMessage::Assistant(PiAssistant {
                        provider,
                        model,
                        response_model,
                        usage,
                    })
                }
                "toolResult" => PiMessage::ToolResult {
                    usage: read_pi_usage(js_get(message, "usage"))?,
                },
                _ => return None,
            };
            Some(PiEntry::Message {
                id,
                timestamp,
                message,
            })
        }
        "usage" => Some(PiEntry::Usage {
            id: non_empty_string(js_get(parsed, "id"))?,
            timestamp: js_string(js_get(parsed, "timestamp"))?,
            provider: non_empty_string(js_get(parsed, "provider"))?,
            model: non_empty_string(js_get(parsed, "model"))?,
            usage: read_pi_usage(js_get(parsed, "usage"))?,
        }),
        "compaction" | "branch_summary" => Some(PiEntry::Auxiliary {
            id: non_empty_string(js_get(parsed, "id"))?,
            timestamp: js_string(js_get(parsed, "timestamp"))?,
            usage: read_pi_usage(js_get(parsed, "usage"))?,
        }),
        _ => None,
    }
}

fn total_tokens(totals: &UsageTokenTotals) -> f64 {
    totals.uncached_input_tokens as f64
        + totals.cached_input_tokens as f64
        + totals.cache_creation_tokens as f64
        + totals.output_tokens as f64
}

fn compact_pi_key(id: &str, timestamp: &str, model: &str) -> String {
    serde_json::to_string(&vec!["pi", id, timestamp, model]).unwrap_or_else(|_| "\"pi\"".to_owned())
}

pub fn parse_pi_line(line: &str, state: &mut PiScanState) -> Vec<UsageRecord> {
    let Some(projected) = crate::project::project_json_for_provider(line, Provider::Pi) else {
        return Vec::new();
    };
    parse_pi_record(&projected, state)
}

pub fn parse_pi_record(parsed: &JValue<'_>, state: &mut PiScanState) -> Vec<UsageRecord> {
    let Some(entry) = decode_pi_entry(parsed) else {
        return Vec::new();
    };
    if let PiEntry::Session { id } = entry {
        state.session_id = id.to_owned();
        return Vec::new();
    }

    let (id, timestamp, source_model, usage) = match entry {
        PiEntry::Session { .. } => unreachable!("session entries return before usage parsing"),
        PiEntry::Message {
            id,
            timestamp,
            message: PiMessage::Assistant(assistant),
        } => {
            let rate_model = assistant.response_model.unwrap_or(assistant.model);
            (
                id,
                timestamp,
                Some((assistant.provider, rate_model)),
                assistant.usage,
            )
        }
        PiEntry::Message {
            id,
            timestamp,
            message: PiMessage::ToolResult { usage },
        } => (id, timestamp, None, usage),
        PiEntry::Usage {
            id,
            timestamp,
            provider,
            model,
            usage,
        } => (id, timestamp, Some((provider, model)), usage),
        PiEntry::Auxiliary {
            id,
            timestamp,
            usage,
        } => (id, timestamp, None, usage),
    };

    let Some(timestamp_ms) = parse_iso_timestamp_ms(timestamp) else {
        return Vec::new();
    };
    let output_tokens = token_count(js_get(usage, "output"));
    let totals = UsageTokenTotals {
        // Pi's input/cache counters are already disjoint.
        uncached_input_tokens: token_count(js_get(usage, "input")),
        cached_input_tokens: token_count(js_get(usage, "cacheRead")),
        cache_creation_tokens: token_count(js_get(usage, "cacheWrite")),
        output_tokens,
        reasoning_tokens: output_tokens.min(token_count(js_get(usage, "reasoning"))),
    };
    let cost = js_get(usage, "cost").and_then(|cost| js_number(js_get(cost, "total")));
    // Omitted Pi rates default to zero; use shared estimates without positive transcript cost.
    let reported_cost_usd = cost.filter(|cost| cost.is_finite() && *cost > 0.0);
    if total_tokens(&totals) == 0.0 && reported_cost_usd.is_none() {
        return Vec::new();
    }

    let (model, rate_model) = match source_model {
        Some((provider, rate_model)) => (format!("{provider}/{rate_model}"), Some(rate_model)),
        None => ("Tools/summaries".to_owned(), None),
    };

    vec![UsageRecord {
        provider: Provider::Pi,
        timestamp_ms: timestamp_ms as f64,
        model: model.clone(),
        rate_model: rate_model.map(str::to_owned),
        session_id: state.session_id.clone(),
        totals,
        cache_creation1h_tokens: None,
        reported_cost_usd,
        speed: UsageSpeed::Standard,
        model_calls: None,
        unresolved_service_tier_turn_id: None,
        // Forks preserve IDs/timestamps; timestamp/model avoid cross-session collisions.
        dedupe_key: Some(compact_pi_key(id, timestamp, &model)),
    }]
}
