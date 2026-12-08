//! Claude stream-json protocol-preserving reducer (M6-S1).
//!
//! The reducer consumes the Claude CLI's stdout bytes and emits a reduced but valid
//! stream-json byte stream. It only hot-handles exact positive-match root
//! `content_block_delta` frames. `input_json_delta` and `signature_delta` are
//! dropped because the production adapter has no semantic consumer for them;
//! `text_delta` and `thinking_delta` are concatenated and re-emitted as synthetic
//! stream-event frames. Everything else is spliced through as the original line
//! bytes. Ordering is preserved structurally by flushing pending increments before
//! forwarding any non-delta frame.
//!
//! Framing replicates Node `readline` as used by the vendor SDK: LF, CR, and CRLF
//! are line terminators, CRLF across a chunk boundary is one terminator, and the
//! final EOF remainder is one final line. Malformed JSON is passed through (the SDK
//! logs and skips it); it is not a protocol termination.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use crate::core::{
    Batch, DEFAULT_BATCH_BYTE_CAP, DEFAULT_BATCH_EVENT_CAP, DEFAULT_FLUSH_INTERVAL_MS, ProvEvent,
    TerminationError, TerminationTag,
};
use crate::json::{Json, JsonStr, js_trim_empty, parse};

pub const CLAUDE_MARKER_KEY: &str = "stego_provcore";

#[derive(Debug, Clone)]
pub struct ClaudeReducerConfig {
    pub flush_interval_ms: f64,
    pub batch_byte_cap: usize,
    pub batch_event_cap: usize,
}

impl Default for ClaudeReducerConfig {
    fn default() -> Self {
        ClaudeReducerConfig {
            flush_interval_ms: DEFAULT_FLUSH_INTERVAL_MS,
            batch_byte_cap: DEFAULT_BATCH_BYTE_CAP,
            batch_event_cap: DEFAULT_BATCH_EVENT_CAP,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum HotKind {
    Text,
    Thinking,
    InputJson,
    Signature,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum TextKind {
    Text,
    Thinking,
}

impl TextKind {
    fn payload_key(self) -> &'static str {
        match self {
            TextKind::Text => "text",
            TextKind::Thinking => "thinking",
        }
    }
}

type BlockKey = (String, i64, TextKind);

#[derive(Debug)]
struct HotDelta {
    kind: HotKind,
    index: i64,
    identity: String,
    payload: String,
    payload_lone_surrogate: bool,
}

#[derive(Debug)]
struct TextAccum {
    template: Json<'static>,
    pending: String,
    first_seq: u64,
    last_seq: u64,
    dirty: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionState {
    Running,
    Terminated,
}

/// Pure Claude reduction state machine. Bytes and logical time in, ordered wire
/// byte batches out. No IO, no threads, no wall clock.
pub struct ClaudeReducerSession {
    config: ClaudeReducerConfig,
    line_bytes: Vec<u8>,
    skip_lf_after_cr: bool,
    input_line_seq: u64,
    current_message_id: Option<String>,
    text_keys: Vec<BlockKey>,
    text_index: HashMap<BlockKey, usize>,
    text_accums: Vec<TextAccum>,
    disabled_blocks: HashSet<BlockKey>,
    flush_deadline: Option<f64>,
    state: SessionState,
}

impl ClaudeReducerSession {
    pub fn new(config: ClaudeReducerConfig) -> Self {
        ClaudeReducerSession {
            config,
            line_bytes: Vec::new(),
            skip_lf_after_cr: false,
            input_line_seq: 0,
            current_message_id: None,
            text_keys: Vec::new(),
            text_index: HashMap::new(),
            text_accums: Vec::new(),
            disabled_blocks: HashSet::new(),
            flush_deadline: None,
            state: SessionState::Running,
        }
    }

    /// When the armed flush timer expires, in ms — the daemon kernel's timer source.
    pub fn next_flush_deadline(&self) -> Option<f64> {
        self.flush_deadline
    }

    /// Feed stdout bytes. The byte-space CR/LF scanner is equivalent to Node
    /// readline because neither byte can occur inside a multi-byte UTF-8 sequence.
    pub fn feed(&mut self, bytes: &[u8], now_ms: f64) -> Vec<Batch> {
        let mut wire = WireOut::default();
        if matches!(self.state, SessionState::Terminated) {
            return Vec::new();
        }
        for &byte in bytes {
            if self.skip_lf_after_cr {
                self.skip_lf_after_cr = false;
                if byte == b'\n' {
                    continue;
                }
            }
            match byte {
                b'\r' => {
                    let line = std::mem::take(&mut self.line_bytes);
                    self.process_line(&line, now_ms, &mut wire);
                    self.skip_lf_after_cr = true;
                }
                b'\n' => {
                    let line = std::mem::take(&mut self.line_bytes);
                    self.process_line(&line, now_ms, &mut wire);
                }
                _ => self.line_bytes.push(byte),
            }
            if matches!(self.state, SessionState::Terminated) {
                break;
            }
        }
        wire.finish(&self.config)
    }

    /// Timer expiry handling. Returns ordered reduced wire bytes when increments were due.
    /// Unlike the codex semantic path a flush can legitimately exceed one capped batch;
    /// every batch must be emitted to avoid byte-stream loss.
    pub fn flush_tick(&mut self, now_ms: f64) -> Vec<Batch> {
        if matches!(self.state, SessionState::Terminated) {
            return Vec::new();
        }
        let due = self
            .flush_deadline
            .is_some_and(|deadline| deadline <= now_ms);
        if !due {
            return Vec::new();
        }
        let mut wire = WireOut::default();
        self.flush_pending_wire(&mut wire);
        wire.finish(&self.config)
    }

    /// stdout EOF: process the trailing partial line, flush any pending increment,
    /// then emit the terminal event. EOF itself is not a stream-json frame; the TS
    /// bridge uses the terminal event to end proxy stdout only after the final bytes.
    pub fn eof(&mut self, now_ms: f64) -> Vec<Batch> {
        if matches!(self.state, SessionState::Terminated) {
            return Vec::new();
        }
        let mut wire = WireOut::default();
        if !self.line_bytes.is_empty() {
            let line = std::mem::take(&mut self.line_bytes);
            self.process_line(&line, now_ms, &mut wire);
        }
        self.flush_pending_wire(&mut wire);
        let mut batches = wire.finish(&self.config);
        self.state = SessionState::Terminated;
        batches.push(Batch {
            events: vec![ProvEvent::Terminated {
                error: TerminationError {
                    tag: TerminationTag::InputStreamEnded,
                    operation: None,
                    message: "Claude stream-json input stream ended.".to_owned(),
                    payload_kind: None,
                    present_fields: None,
                    method: None,
                    request_id: None,
                },
            }],
        });
        batches
    }

    /// Abandon the session (provClose): flush nothing, emit nothing further.
    pub fn close(&mut self) {
        self.state = SessionState::Terminated;
    }

    fn process_line(&mut self, line_bytes: &[u8], now_ms: f64, wire: &mut WireOut) {
        self.input_line_seq += 1;
        // Node readline decodes the stream as UTF-8 before JSON.parse. Per-line
        // lossy decode is equivalent because CR/LF cannot split a multi-byte sequence.
        let decoded = String::from_utf8_lossy(line_bytes);
        if decoded.is_empty() || js_trim_empty(&decoded) {
            return;
        }
        let Ok(value) = parse(&decoded) else {
            // Claude SDK semantics: malformed lines are logged and skipped. Keep the
            // bytes exactly so the SDK observes the same skip; never terminate.
            self.forward_raw(line_bytes, wire);
            return;
        };

        let hot = classify_hot_delta(&value, self.current_message_id.as_deref());
        if let Some(hot) = hot {
            self.handle_hot_delta(&value, hot, line_bytes, now_ms, wire);
            return;
        }

        self.forward_raw(line_bytes, wire);
        self.observe_boundary(&value);
    }

    fn handle_hot_delta(
        &mut self,
        value: &Json<'_>,
        hot: HotDelta,
        line_bytes: &[u8],
        now_ms: f64,
        wire: &mut WireOut,
    ) {
        match hot.kind {
            HotKind::InputJson | HotKind::Signature => {
                // Production ClaudeAdapterV2 has no semantic reference to either delta.
                // The completed tool input/signature arrives in the assistant snapshot.
                return;
            }
            HotKind::Text | HotKind::Thinking => {}
        }

        let text_kind = match hot.kind {
            HotKind::Text => TextKind::Text,
            HotKind::Thinking => TextKind::Thinking,
            HotKind::InputJson | HotKind::Signature => unreachable!(),
        };
        let key = (hot.identity.clone(), hot.index, text_kind);

        if self.disabled_blocks.contains(&key) {
            self.forward_raw(line_bytes, wire);
            return;
        }

        if hot.payload_lone_surrogate {
            // Rust strings cannot represent the JS string exactly. Flush the safe
            // prefix at its correct position, pass this delta and the rest of this
            // block through raw, and never synthesize this block again.
            self.disabled_blocks.insert(key);
            self.forward_raw(line_bytes, wire);
            return;
        }

        if value.any_lone_surrogate() {
            // A lone surrogate outside the payload still cannot be faithfully carried
            // in a synthetic template. This frame is a one-off legacy append; it does
            // not disable later coalescing because the payload itself is representable.
            self.forward_raw(line_bytes, wire);
            return;
        }

        // Empty text/thinking deltas are semantic no-ops in the production coalescer
        // (`append` returns before key creation or scheduling), so reduction may omit
        // them entirely without changing adapter-observable state.
        if hot.payload.is_empty() {
            return;
        }

        let position = match self.text_index.get(&key) {
            Some(position) => *position,
            None => {
                let position = self.text_keys.len();
                self.text_keys.push(key.clone());
                self.text_accums.push(TextAccum {
                    template: value.to_owned_static(),
                    pending: String::new(),
                    first_seq: self.input_line_seq,
                    last_seq: self.input_line_seq,
                    dirty: false,
                });
                self.text_index.insert(key, position);
                position
            }
        };
        let accum = &mut self.text_accums[position];
        if accum.pending.is_empty() && !accum.dirty {
            accum.first_seq = self.input_line_seq;
        }
        accum.pending.push_str(&hot.payload);
        accum.last_seq = self.input_line_seq;
        accum.dirty = true;
        if self.flush_deadline.is_none() {
            self.flush_deadline = Some(now_ms + self.config.flush_interval_ms.max(1.0));
        }
        if self.increments_oversized() {
            self.flush_pending_wire(wire);
        }
    }

    fn forward_raw(&mut self, line_bytes: &[u8], wire: &mut WireOut) {
        // Every non-delta frame is a hard ordering boundary. In particular this
        // covers content_block_start/stop, message_delta/stop, snapshots, results,
        // compaction, subagent frames, control frames, malformed input, and unknowns.
        self.flush_pending_wire(wire);
        wire.push_line(line_bytes);
    }

    fn observe_boundary(&mut self, value: &Json<'_>) {
        if !is_root_stream_event(value) {
            return;
        }
        let Some(event) = value.get("event") else {
            return;
        };
        let Some(event_type) = event.get("type").and_then(Json::as_str) else {
            return;
        };
        match event_type {
            "message_start" => {
                if let Some(id) = event
                    .get("message")
                    .and_then(|message| message.get("id"))
                    .and_then(Json::as_str)
                {
                    self.current_message_id = Some(id.to_owned());
                }
            }
            "content_block_start" => {
                let Some(index) = safe_integer(event.get("index")) else {
                    return;
                };
                let identity = frame_identity(value, self.current_message_id.as_deref());
                let block_type = event
                    .get("content_block")
                    .and_then(|block| block.get("type"))
                    .and_then(Json::as_str);
                for kind in [TextKind::Text, TextKind::Thinking] {
                    self.disabled_blocks
                        .remove(&(identity.clone(), index, kind));
                }
                // A start carrying initial text/thinking is itself forwarded raw and
                // adapter state appends it. Its type is not needed by the reducer, but
                // reading it here keeps the boundary intentionally block-aware.
                let _ = block_type;
            }
            "content_block_stop" => {
                let Some(index) = safe_integer(event.get("index")) else {
                    return;
                };
                let identity = frame_identity(value, self.current_message_id.as_deref());
                // The stop ended this block generation. A later block reusing the same
                // message/index is a new block and must not inherit lone-surrogate
                // disablement. Pending increments were already flush-before-forwarded.
                for kind in [TextKind::Text, TextKind::Thinking] {
                    self.disabled_blocks
                        .remove(&(identity.clone(), index, kind));
                }
            }
            _ => {}
        }
    }

    fn increments_oversized(&self) -> bool {
        let bytes: usize = self
            .text_accums
            .iter()
            .filter(|accum| accum.dirty)
            .map(|accum| accum.pending.len())
            .sum();
        bytes >= self.config.batch_byte_cap.max(1) || {
            let count = self.text_accums.iter().filter(|accum| accum.dirty).count();
            count >= self.config.batch_event_cap.max(1)
        }
    }

    /// Drain pending text/thinking increments in first-append insertion order and
    /// serialize each as one synthetic stream-json line.
    fn flush_pending_wire(&mut self, wire: &mut WireOut) {
        for index in 0..self.text_accums.len() {
            if !self.text_accums[index].dirty {
                continue;
            }
            let (_, _, kind) = self.text_keys[index];
            let accum = &mut self.text_accums[index];
            let payload = std::mem::take(&mut accum.pending);
            let line = serialize_synthetic_delta(
                &mut accum.template,
                kind,
                &payload,
                accum.first_seq,
                accum.last_seq,
            );
            wire.push_line(line.as_bytes());
            accum.dirty = false;
        }
        self.flush_deadline = None;
    }
}

/// Exact positive match from SPEC §4.1. Anything else is raw passthrough.
fn classify_hot_delta(value: &Json<'_>, current_message_id: Option<&str>) -> Option<HotDelta> {
    if value.get("type").and_then(Json::as_str) != Some("stream_event") {
        return None;
    }
    if let Some(parent) = value.get("parent_tool_use_id")
        && !matches!(parent, Json::Null)
    {
        return None;
    }
    // The reducer owns this marker namespace. A provider frame already carrying it
    // must not be mistaken for a daemon synthetic increment by downstream mirror code.
    if value.has_key(CLAUDE_MARKER_KEY) {
        return None;
    }
    let event = value.get("event")?;
    if !event.is_object() || event.get("type").and_then(Json::as_str) != Some("content_block_delta")
    {
        return None;
    }
    let index = safe_integer(event.get("index"))?;
    let delta = event.get("delta")?;
    if !delta.is_object() {
        return None;
    }
    let (kind, payload_key) = match delta.get("type").and_then(Json::as_str) {
        Some("text_delta") => (HotKind::Text, "text"),
        Some("thinking_delta") => (HotKind::Thinking, "thinking"),
        Some("input_json_delta") => (HotKind::InputJson, "partial_json"),
        Some("signature_delta") => (HotKind::Signature, "signature"),
        _ => return None,
    };
    let payload = match delta.get(payload_key) {
        Some(Json::Str(text)) => text,
        _ => return None,
    };
    Some(HotDelta {
        kind,
        index,
        identity: frame_identity(value, current_message_id),
        payload: payload.text.as_ref().to_owned(),
        payload_lone_surrogate: payload.has_lone_surrogate,
    })
}

fn is_root_stream_event(value: &Json<'_>) -> bool {
    if value.get("type").and_then(Json::as_str) != Some("stream_event") {
        return false;
    }
    matches!(value.get("parent_tool_use_id"), None | Some(Json::Null))
}

fn frame_identity(value: &Json<'_>, current_message_id: Option<&str>) -> String {
    if let Some(id) = value.get("api_message_id").and_then(Json::as_str) {
        return id.to_owned();
    }
    if let Some(id) = current_message_id {
        return id.to_owned();
    }
    if let Some(id) = value.get("session_id").and_then(Json::as_str) {
        return id.to_owned();
    }
    String::new()
}

/// JavaScript `Number.isSafeInteger` semantics for stream block indexes.
fn safe_integer(value: Option<&Json<'_>>) -> Option<i64> {
    let number = value?.as_number()?;
    if number == number.trunc() && number.abs() < 9007199254740992.0 {
        Some(number as i64)
    } else {
        None
    }
}

fn object_get_mut<'a>(value: &'a mut Json<'static>, key: &str) -> Option<&'a mut Json<'static>> {
    let Json::Object(entries) = value else {
        return None;
    };
    entries
        .iter_mut()
        .rev()
        .find(|(entry_key, _)| entry_key.text.as_ref() == key)
        .map(|(_, entry_value)| entry_value)
}

fn serialize_synthetic_delta(
    template: &mut Json<'static>,
    kind: TextKind,
    payload: &str,
    first_seq: u64,
    last_seq: u64,
) -> String {
    if let Some(event) = object_get_mut(template, "event")
        && let Some(delta) = object_get_mut(event, "delta")
        && let Some(Json::Str(text)) = object_get_mut(delta, kind.payload_key())
    {
        text.text = Cow::Owned(payload.to_owned());
        text.has_lone_surrogate = false;
    }
    if let Json::Object(entries) = template {
        entries.retain(|(key, _)| key.text.as_ref() != CLAUDE_MARKER_KEY);
        entries.push((
            JsonStr {
                text: Cow::Borrowed(CLAUDE_MARKER_KEY),
                has_lone_surrogate: false,
            },
            Json::Object(vec![
                (
                    JsonStr {
                        text: Cow::Borrowed("coalesced"),
                        has_lone_surrogate: false,
                    },
                    Json::Bool(true),
                ),
                (
                    JsonStr {
                        text: Cow::Borrowed("firstSeq"),
                        has_lone_surrogate: false,
                    },
                    Json::Number(first_seq as f64),
                ),
                (
                    JsonStr {
                        text: Cow::Borrowed("lastSeq"),
                        has_lone_surrogate: false,
                    },
                    Json::Number(last_seq as f64),
                ),
            ]),
        ));
    }
    let mut out = String::new();
    write_json(template, &mut out);
    out
}

fn write_json(value: &Json<'_>, out: &mut String) {
    match value {
        Json::Null => out.push_str("null"),
        Json::Bool(true) => out.push_str("true"),
        Json::Bool(false) => out.push_str("false"),
        Json::Number(number) => {
            if number.is_finite() {
                out.push_str(&serde_json::to_string(number).expect("finite number serializes"));
            } else if *number == f64::INFINITY {
                // The output is input to JSON.parse, not JSON.stringify. Overflowing
                // exponent syntax is valid JSON and reproduces the exact binary64
                // Infinity the original `1e999`-style wire frame produced in the SDK.
                out.push_str("1e999");
            } else if *number == f64::NEG_INFINITY {
                out.push_str("-1e999");
            } else {
                // NaN cannot be produced by JSON.parse; this branch is defensive only.
                out.push_str("null");
            }
        }
        Json::Str(text) => write_json_string(text.text.as_ref(), out),
        Json::Array(items) => {
            out.push('[');
            for (index, item) in items.iter().enumerate() {
                if index != 0 {
                    out.push(',');
                }
                write_json(item, out);
            }
            out.push(']');
        }
        Json::Object(entries) => {
            out.push('{');
            for (index, (key, item)) in entries.iter().enumerate() {
                if index != 0 {
                    out.push(',');
                }
                write_json_string(key.text.as_ref(), out);
                out.push(':');
                write_json(item, out);
            }
            out.push('}');
        }
    }
}

fn write_json_string(text: &str, out: &mut String) {
    out.push_str(&serde_json::to_string(text).expect("string serialization"));
}

#[derive(Default)]
struct WireOut {
    segments: Vec<Vec<u8>>,
}

impl WireOut {
    fn push_line(&mut self, line: &[u8]) {
        let mut bytes = Vec::with_capacity(line.len() + 1);
        bytes.extend_from_slice(line);
        bytes.push(b'\n');
        self.segments.push(bytes);
    }

    /// Pack ordered segments into capped batches. WireBytes chunks are pure byte-stream
    /// fragments, so an oversize frame may be split at an arbitrary byte boundary;
    /// the SDK's streaming UTF-8 decoder and readline reassemble it exactly.
    fn finish(self, config: &ClaudeReducerConfig) -> Vec<Batch> {
        let byte_cap = config.batch_byte_cap.max(1);
        let event_cap = config.batch_event_cap.max(1);
        let mut batches = Vec::new();
        let mut events = Vec::new();
        let mut batch_bytes = 0usize;
        for segment in self.segments {
            let mut offset = 0usize;
            while offset < segment.len() {
                if events.len() >= event_cap || batch_bytes >= byte_cap {
                    batches.push(Batch {
                        events: std::mem::take(&mut events),
                    });
                    batch_bytes = 0;
                }
                let remaining = byte_cap - batch_bytes;
                let take = remaining.min(segment.len() - offset).max(1);
                events.push(ProvEvent::WireBytes {
                    bytes: segment[offset..offset + take].to_vec(),
                });
                batch_bytes += take;
                offset += take;
            }
        }
        if !events.is_empty() {
            batches.push(Batch { events });
        }
        batches
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> ClaudeReducerSession {
        ClaudeReducerSession::new(ClaudeReducerConfig::default())
    }

    fn envelope(event: &str) -> String {
        format!(
            r#"{{"type":"stream_event","event":{event},"session_id":"s","parent_tool_use_id":null,"uuid":"u","api_message_id":"m1"}}"#
        )
    }

    fn delta(index: i64, kind: &str, field: &str, payload: &str) -> String {
        envelope(&format!(
            r#"{{"type":"content_block_delta","index":{index},"delta":{{"type":"{kind}","{field}":{payload:?}}}}}"#
        ))
    }

    fn text_delta(index: i64, payload: &str) -> String {
        delta(index, "text_delta", "text", payload)
    }

    fn thinking_delta(index: i64, payload: &str) -> String {
        delta(index, "thinking_delta", "thinking", payload)
    }

    fn input_delta(index: i64, payload: &str) -> String {
        delta(index, "input_json_delta", "partial_json", payload)
    }

    fn block_start(index: i64, kind: &str) -> String {
        let content = if kind == "text" {
            r#"{"type":"text","text":""}"#
        } else {
            r#"{"type":"thinking","thinking":"","signature":""}"#
        };
        envelope(&format!(
            r#"{{"type":"content_block_start","index":{index},"content_block":{content}}}"#
        ))
    }

    fn block_stop(index: i64) -> String {
        envelope(&format!(
            r#"{{"type":"content_block_stop","index":{index}}}"#
        ))
    }

    fn collect_wire(batches: &[Batch]) -> Vec<u8> {
        let mut out = Vec::new();
        for batch in batches {
            for event in &batch.events {
                if let ProvEvent::WireBytes { bytes } = event {
                    out.extend_from_slice(bytes);
                }
            }
        }
        out
    }

    fn wire_lines(batches: &[Batch]) -> Vec<String> {
        String::from_utf8(collect_wire(batches))
            .unwrap()
            .split('\n')
            .filter(|line| !line.is_empty())
            .map(str::to_owned)
            .collect()
    }

    #[test]
    fn text_deltas_coalesce_and_flush_before_stop() {
        let mut s = session();
        let mut input = String::new();
        for line in [
            block_start(0, "text"),
            text_delta(0, "hello "),
            text_delta(0, "world"),
            block_stop(0),
        ] {
            input.push_str(&line);
            input.push('\n');
        }
        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], block_start(0, "text"));
        let synthetic: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        assert_eq!(synthetic["event"]["delta"]["text"], "hello world");
        assert_eq!(synthetic["stego_provcore"]["coalesced"], true);
        assert!(synthetic["stego_provcore"]["firstSeq"].is_number());
        assert_eq!(lines[2], block_stop(0));
    }

    #[test]
    fn input_json_and_signature_drop() {
        let mut s = session();
        let sig = delta(2, "signature_delta", "signature", "sig");
        let mut input = String::new();
        for line in [input_delta(2, "{\"x\":"), sig, input_delta(2, "1}")] {
            input.push_str(&line);
            input.push('\n');
        }
        let batches = s.feed(input.as_bytes(), 0.0);
        assert!(collect_wire(&batches).is_empty());
        assert!(s.flush_tick(1000.0).is_empty());
    }

    #[test]
    fn malformed_json_passes_through_without_termination() {
        let mut s = session();
        let batches = s.feed(
            b"{not json}\n{\"type\":\"system\",\"subtype\":\"status\"}\n",
            0.0,
        );
        let lines = wire_lines(&batches);
        assert_eq!(lines[0], "{not json}");
        assert_eq!(lines[1], r#"{"type":"system","subtype":"status"}"#);
        assert!(!batches.iter().any(|batch| {
            batch
                .events
                .iter()
                .any(|event| matches!(event, ProvEvent::Terminated { .. }))
        }));
    }

    #[test]
    fn subagent_frames_pass_through() {
        let mut s = session();
        let line = text_delta(0, "root").replace(
            r#""parent_tool_use_id":null"#,
            r#""parent_tool_use_id":"toolu_1""#,
        );
        let batches = s.feed(format!("{line}\n").as_bytes(), 0.0);
        assert_eq!(wire_lines(&batches), vec![line]);
    }

    #[test]
    fn positive_mismatch_passes_through() {
        let mut s = session();
        let bad_index = envelope(
            r#"{"type":"content_block_delta","index":1.5,"delta":{"type":"text_delta","text":"x"}}"#,
        );
        let bad_payload = envelope(
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":5}}"#,
        );
        let input = format!("{bad_index}\n{bad_payload}\n");
        let batches = s.feed(input.as_bytes(), 0.0);
        assert_eq!(wire_lines(&batches), vec![bad_index, bad_payload]);
    }

    #[test]
    fn timer_flush_emits_synthetic_increment() {
        let mut s = session();
        let input = format!("{}\n{}\n", text_delta(0, "a"), thinking_delta(1, "t"));
        assert!(s.feed(input.as_bytes(), 10.0).is_empty());
        assert_eq!(s.next_flush_deadline(), Some(60.0));
        let batches = s.flush_tick(60.0);
        assert!(!batches.is_empty(), "due flush");
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 2);
        let first: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
        let second: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        assert_eq!(first["event"]["delta"]["text"], "a");
        assert_eq!(second["event"]["delta"]["thinking"], "t");
        assert_eq!(s.next_flush_deadline(), None);
    }

    #[test]
    fn readline_framing_cr_lf_crlf_and_chunk_boundary() {
        let stream = b"one\rtwo\nthree\r\nfour\r\rfive".to_vec();
        let reference = {
            let mut s = session();
            let mut all = s.feed(&stream, 0.0);
            all.extend(s.eof(0.0));
            collect_wire(&all)
        };
        for chunk_size in [1usize, 2, 3, 7, stream.len()] {
            let mut s = session();
            let mut all = Vec::new();
            for chunk in stream.chunks(chunk_size) {
                all.extend(s.feed(chunk, 0.0));
            }
            all.extend(s.eof(0.0));
            assert_eq!(collect_wire(&all), reference, "chunk {chunk_size}");
        }
        let text = String::from_utf8(reference).unwrap();
        // Empty readline lines are skipped by the SDK before JSON.parse, so the
        // reducer omits them; frame lines and chunking independence are the contract.
        assert_eq!(
            text.lines().collect::<Vec<_>>(),
            vec!["one", "two", "three", "four", "five"]
        );
    }

    #[test]
    fn eof_flushes_pending_increment_then_terminates() {
        let mut s = session();
        s.feed(format!("{}\n", text_delta(0, "tail")).as_bytes(), 0.0);
        let batches = s.eof(0.0);
        assert!(matches!(
            batches.last().unwrap().events.last().unwrap(),
            ProvEvent::Terminated { .. }
        ));
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 1);
        assert!(lines[0].contains(r#""text":"tail""#));
    }

    #[test]
    fn lone_surrogate_disables_only_that_block() {
        let mut s = session();
        let lone = envelope(
            r#"{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"\ud800x"}}"#,
        );
        let mut input = String::new();
        for line in [
            text_delta(0, "safe"),
            lone.clone(),
            text_delta(0, "after"),
            block_stop(0),
            block_start(0, "text"),
            text_delta(0, "new-block"),
            block_stop(0),
        ] {
            input.push_str(&line);
            input.push('\n');
        }
        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        // safe prefix synthetic, lone raw, after raw, stop raw; then new block coalesces.
        assert!(lines[0].contains(r#""text":"safe""#));
        assert_eq!(lines[1], lone);
        assert_eq!(lines[2], text_delta(0, "after"));
        assert!(lines[5].contains(r#""text":"new-block""#));
        assert!(lines[5].contains(CLAUDE_MARKER_KEY));
    }

    #[test]
    fn synthetic_template_preserves_unknown_fields_and_numeric_overflow() {
        let mut s = session();
        let first = r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"a","estimated_tokens":null},"eventExtra":1e999},"session_id":"s","parent_tool_use_id":null,"uuid":"u","api_message_id":"m1","zUnknown":{"inf":1e999,"arr":[true,null,-1e999]},"keep":"yes"}"#;
        let input = format!("{first}\n{}\n{}\n", text_delta(0, "b"), block_stop(0));
        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        let synthetic = parse(&lines[0]).unwrap_or_else(|_| panic!("synthetic parses"));
        assert_eq!(
            synthetic
                .get("zUnknown")
                .and_then(|v| v.get("inf"))
                .and_then(Json::as_number),
            Some(f64::INFINITY)
        );
        assert!(lines[0].contains(r#""inf":1e999"#));
        assert!(lines[0].contains(r#""keep":"yes""#));
        assert!(lines[0].contains(r#""eventExtra":1e999"#));
        assert!(lines[0].contains(r#""text":"ab""#));
    }

    #[test]
    fn duplicate_keys_last_wins_like_json_parse() {
        let mut s = session();
        let duplicated = r#"{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"a","text":"b"}},"session_id":"s","parent_tool_use_id":null,"uuid":"u","api_message_id":"m1"}"#;
        let input = format!("{duplicated}\n{}\n{}\n", text_delta(0, "c"), block_stop(0));
        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        let synthetic = parse(&lines[0]).unwrap_or_else(|_| panic!("synthetic parses"));
        let text = synthetic
            .get("event")
            .and_then(|v| v.get("delta"))
            .and_then(|v| v.get("text"))
            .and_then(Json::as_str);
        assert_eq!(text, Some("bc"));
    }

    #[test]
    fn invalid_utf8_malformed_line_passthrough_byte_exact() {
        let mut s = session();
        let input = b"{\"type\":\"x\",\"bad\":\xff}\n".to_vec();
        let batches = s.feed(&input, 0.0);
        assert_eq!(collect_wire(&batches), input);
    }

    #[test]
    fn interleaved_blocks_accumulate_independently() {
        let mut s = session();
        let mut input = String::new();
        for line in [
            block_start(0, "text"),
            text_delta(0, "a"),
            block_start(1, "thinking"),
            thinking_delta(1, "x"),
            text_delta(0, "b"),
            thinking_delta(1, "y"),
            block_stop(0),
            block_stop(1),
        ] {
            input.push_str(&line);
            input.push('\n');
        }
        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        let synthetics: Vec<serde_json::Value> = lines
            .iter()
            .filter(|line| line.contains(CLAUDE_MARKER_KEY))
            .map(|line| serde_json::from_str(line).unwrap())
            .collect();
        let texts: Vec<String> = synthetics
            .iter()
            .map(|frame| {
                frame["event"]["delta"]["text"]
                    .as_str()
                    .or_else(|| frame["event"]["delta"]["thinking"].as_str())
                    .unwrap()
                    .to_owned()
            })
            .collect();
        assert_eq!(texts, vec!["a", "b", "xy"]);
    }

    #[test]
    fn non_hot_frames_are_verbatim() {
        let mut s = session();
        let frames = [
            r#"{"type":"control_request","request_id":"r1","request":{"subtype":"x"}}"#,
            r#"{"type":"system","subtype":"compact_boundary","uuid":"u"}"#,
            r#"{"type":"assistant","message":{"id":"m1","content":[]},"parent_tool_use_id":null}"#,
        ];
        let input = frames.map(|frame| format!("{frame}\n")).concat();
        let batches = s.feed(input.as_bytes(), 0.0);
        assert_eq!(wire_lines(&batches), frames);
    }
}
