//! OpenCode2 (`opencode2-http.sse` & NDJSON) event-stream reducer.
//!
//! Coalesces contiguous text and reasoning delta frames within a bounded time
//! window (default 50ms) and byte cap (default 256KB) for both SSE
//! (`text/event-stream`, e.g. `data: {...}\n\n`) and NDJSON (`{...}\n`) transports:
//!   - OpenCode 2.x events (`type: "session.text.delta"` / `"session.reasoning.delta"`
//!     keyed by `(sessionID, assistantMessageID, kind, ordinal)`).
//!   - OpenCode 1.x events (`type: "message.part.delta"` with `properties.field == "text"`,
//!     keyed by `(sessionID, messageID, partID)`).
//!
//! Every part start/end (`session.text.started/ended`, `session.reasoning.started/ended`),
//! tool event (`session.tool.*`), step/execution/compaction/retry event, SSE comment or
//! custom `event:` block, key switch, lone surrogate, or unparseable frame flushes pending
//! text first and passes the original bytes through verbatim.
//!
//! Pure state machine: no IO, no threads, no wall clock.

use std::borrow::Cow;

use crate::core::{
    Batch, DEFAULT_BATCH_BYTE_CAP, DEFAULT_BATCH_EVENT_CAP, DEFAULT_FLUSH_INTERVAL_MS, ProvEvent,
    TerminationError, TerminationTag, WireOut,
};
use crate::json::{Json, js_trim_empty, object_get_mut, parse, safe_integer, write_json};

#[derive(Debug, Clone)]
pub struct OpenCodeReducerConfig {
    pub flush_interval_ms: f64,
    pub batch_byte_cap: usize,
    pub batch_event_cap: usize,
}

impl Default for OpenCodeReducerConfig {
    fn default() -> Self {
        OpenCodeReducerConfig {
            flush_interval_ms: DEFAULT_FLUSH_INTERVAL_MS,
            batch_byte_cap: DEFAULT_BATCH_BYTE_CAP,
            batch_event_cap: DEFAULT_BATCH_EVENT_CAP,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum WireFormat {
    Ndjson,
    Sse,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum OpenCodeTextKind {
    Text,
    Reasoning,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum OpenCodeDeltaKey {
    V2 {
        session_id: String,
        assistant_message_id: String,
        kind: OpenCodeTextKind,
        ordinal: i64,
    },
    V1Part {
        session_id: String,
        message_id: Option<String>,
        part_id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct OpenCodeStreamKey {
    wire_format: WireFormat,
    delta_key: OpenCodeDeltaKey,
}

#[derive(Debug)]
struct OpenCodeHotDelta {
    key: OpenCodeStreamKey,
    delta: String,
}

#[derive(Debug)]
struct OpenCodePendingDelta {
    key: OpenCodeStreamKey,
    template: Json<'static>,
    delta: String,
}

#[derive(Debug, Default)]
struct SseBlock {
    raw_bytes: Vec<u8>,
    data_payloads: Vec<Vec<u8>>,
    has_non_default_meta: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionState {
    Running,
    Terminated,
}

/// Pure OpenCode2 SSE / NDJSON reduction state machine.
pub struct OpenCodeReducerSession {
    config: OpenCodeReducerConfig,
    line_bytes: Vec<u8>,
    pending_cr: bool,
    sse_block: Option<SseBlock>,
    pending: Option<OpenCodePendingDelta>,
    flush_deadline: Option<f64>,
    state: SessionState,
}

impl OpenCodeReducerSession {
    pub fn new(config: OpenCodeReducerConfig) -> Self {
        OpenCodeReducerSession {
            config,
            line_bytes: Vec::new(),
            pending_cr: false,
            sse_block: None,
            pending: None,
            flush_deadline: None,
            state: SessionState::Running,
        }
    }

    pub fn next_flush_deadline(&self) -> Option<f64> {
        self.flush_deadline
    }

    /// Feed HTTP SSE (`text/event-stream`) or NDJSON bytes with arbitrary chunk boundaries.
    pub fn feed(&mut self, bytes: &[u8], now_ms: f64) -> Vec<Batch> {
        if matches!(self.state, SessionState::Terminated) {
            return Vec::new();
        }
        let mut wire = WireOut::default();
        let mut input = bytes;
        while !input.is_empty() {
            if std::mem::take(&mut self.pending_cr) {
                let line = std::mem::take(&mut self.line_bytes);
                if input[0] == b'\n' {
                    self.accept_line(&line, b"\r\n", now_ms, &mut wire);
                    input = &input[1..];
                } else {
                    self.accept_line(&line, b"\r", now_ms, &mut wire);
                }
                continue;
            }
            let Some(end) = memchr::memchr2(b'\r', b'\n', input) else {
                self.line_bytes.extend_from_slice(input);
                break;
            };
            // SSE passthrough preserves the exact delimiter. Defer a trailing CR.
            if input[end] == b'\r' && end + 1 == input.len() {
                self.line_bytes.extend_from_slice(&input[..end]);
                self.pending_cr = true;
                break;
            }
            let next = end
                + if input[end..].starts_with(b"\r\n") {
                    2
                } else {
                    1
                };
            let line = crate::core::complete_line(&mut self.line_bytes, &input[..end]);
            self.accept_line(&line, &input[end..next], now_ms, &mut wire);
            input = &input[next..];
        }
        wire.finish(self.config.batch_byte_cap, self.config.batch_event_cap)
    }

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
        self.flush_pending(&mut wire);
        wire.finish(self.config.batch_byte_cap, self.config.batch_event_cap)
    }

    pub fn eof(&mut self, now_ms: f64) -> Vec<Batch> {
        if matches!(self.state, SessionState::Terminated) {
            return Vec::new();
        }
        let mut wire = WireOut::default();
        if self.pending_cr {
            self.pending_cr = false;
            let line = std::mem::take(&mut self.line_bytes);
            self.accept_line(&line, b"\r", now_ms, &mut wire);
        } else if !self.line_bytes.is_empty() {
            let line = std::mem::take(&mut self.line_bytes);
            if let Some(block) = self.sse_block.as_mut() {
                block.raw_bytes.extend_from_slice(&line);
            } else if is_sse_block_start(&line) {
                self.flush_pending(&mut wire);
                wire.push_raw(&line);
            } else {
                self.process_ndjson_line(&line, now_ms, &mut wire);
            }
        }
        if let Some(block) = self.sse_block.take() {
            // Unterminated trailing SSE block: flush buffered deltas first, then forward
            // raw bytes verbatim so downstream SSE decoding sees the exact EOF state.
            self.flush_pending(&mut wire);
            wire.push_raw(&block.raw_bytes);
        }
        self.flush_pending(&mut wire);
        let mut batches = wire.finish(self.config.batch_byte_cap, self.config.batch_event_cap);
        self.state = SessionState::Terminated;
        self.flush_deadline = None;
        batches.push(Batch {
            events: vec![ProvEvent::Terminated {
                error: TerminationError {
                    tag: TerminationTag::InputStreamEnded,
                    operation: None,
                    message: "OpenCode event stream ended.".to_owned(),
                    payload_kind: None,
                    present_fields: None,
                    method: None,
                    request_id: None,
                },
            }],
        });
        batches
    }

    pub fn close(&mut self) {
        self.state = SessionState::Terminated;
        self.pending = None;
        self.sse_block = None;
        self.flush_deadline = None;
        self.line_bytes.clear();
        self.pending_cr = false;
    }

    fn accept_line(&mut self, line: &[u8], eol: &[u8], now_ms: f64, wire: &mut WireOut) {
        if let Some(mut block) = self.sse_block.take() {
            block.raw_bytes.extend_from_slice(line);
            block.raw_bytes.extend_from_slice(eol);
            if line.is_empty() {
                self.process_sse_block(block, now_ms, wire);
            } else {
                record_sse_field(&mut block, line);
                self.sse_block = Some(block);
            }
            return;
        }

        if line.is_empty() {
            return;
        }

        if is_sse_block_start(line) {
            let mut block = SseBlock::default();
            block.raw_bytes.extend_from_slice(line);
            block.raw_bytes.extend_from_slice(eol);
            record_sse_field(&mut block, line);
            self.sse_block = Some(block);
            return;
        }

        self.process_ndjson_line(line, now_ms, wire);
    }

    fn process_sse_block(&mut self, block: SseBlock, now_ms: f64, wire: &mut WireOut) {
        if block.has_non_default_meta || block.data_payloads.len() != 1 {
            self.flush_pending(wire);
            wire.push_raw(&block.raw_bytes);
            return;
        }
        let payload = &block.data_payloads[0];
        let decoded = String::from_utf8_lossy(payload);
        if decoded.is_empty() || js_trim_empty(&decoded) {
            self.flush_pending(wire);
            wire.push_raw(&block.raw_bytes);
            return;
        }
        let Ok(value) = parse(&decoded) else {
            self.flush_pending(wire);
            wire.push_raw(&block.raw_bytes);
            return;
        };
        if let Some(hot) = classify_opencode_delta(&value, WireFormat::Sse) {
            self.handle_hot_delta(&value, hot, &block.raw_bytes, true, now_ms, wire);
            return;
        }
        self.flush_pending(wire);
        wire.push_raw(&block.raw_bytes);
    }

    fn process_ndjson_line(&mut self, line_bytes: &[u8], now_ms: f64, wire: &mut WireOut) {
        let decoded = String::from_utf8_lossy(line_bytes);
        if decoded.is_empty() || js_trim_empty(&decoded) {
            return;
        }
        let Ok(value) = parse(&decoded) else {
            self.flush_pending(wire);
            wire.push_line(line_bytes);
            return;
        };
        if let Some(hot) = classify_opencode_delta(&value, WireFormat::Ndjson) {
            self.handle_hot_delta(&value, hot, line_bytes, false, now_ms, wire);
            return;
        }
        self.flush_pending(wire);
        wire.push_line(line_bytes);
    }

    fn handle_hot_delta(
        &mut self,
        value: &Json<'_>,
        hot: OpenCodeHotDelta,
        raw_bytes: &[u8],
        is_raw_block: bool,
        now_ms: f64,
        wire: &mut WireOut,
    ) {
        if value.any_lone_surrogate() {
            self.forward_original(raw_bytes, is_raw_block, wire);
            return;
        }

        if hot.delta.is_empty() {
            if self
                .pending
                .as_ref()
                .is_some_and(|pending| pending.key == hot.key)
            {
                return;
            }
            self.forward_original(raw_bytes, is_raw_block, wire);
            return;
        }

        let byte_cap = self.config.batch_byte_cap.max(1);
        if let Some(existing) = self.pending.as_ref() {
            let key_changed = existing.key != hot.key;
            let exceeds_bytes = existing.delta.len().saturating_add(hot.delta.len()) > byte_cap;
            if key_changed || exceeds_bytes {
                self.flush_pending(wire);
            }
        }

        match self.pending.as_mut() {
            Some(existing) => {
                existing.delta.push_str(&hot.delta);
            }
            None => {
                self.pending = Some(OpenCodePendingDelta {
                    key: hot.key,
                    template: value.to_owned_static(),
                    delta: hot.delta,
                });
                self.flush_deadline = Some(now_ms + self.config.flush_interval_ms.max(1.0));
            }
        }

        if let Some(existing) = self.pending.as_ref()
            && existing.delta.len() >= byte_cap
        {
            self.flush_pending(wire);
        }
    }

    fn forward_original(&mut self, raw_bytes: &[u8], is_raw_block: bool, wire: &mut WireOut) {
        self.flush_pending(wire);
        if is_raw_block {
            wire.push_raw(raw_bytes);
        } else {
            wire.push_line(raw_bytes);
        }
    }

    fn flush_pending(&mut self, wire: &mut WireOut) {
        if let Some(mut pending) = self.pending.take() {
            let json = serialize_opencode_delta(
                &pending.key.delta_key,
                &mut pending.template,
                &pending.delta,
            );
            match pending.key.wire_format {
                WireFormat::Ndjson => wire.push_line(json.as_bytes()),
                WireFormat::Sse => {
                    let mut frame = Vec::with_capacity(json.len() + 8);
                    frame.extend_from_slice(b"data: ");
                    frame.extend_from_slice(json.as_bytes());
                    frame.extend_from_slice(b"\n\n");
                    wire.push_raw(&frame);
                }
            }
        }
        self.flush_deadline = None;
    }
}

fn is_sse_block_start(line: &[u8]) -> bool {
    if line.starts_with(b":") {
        return true;
    }
    let field = match line.iter().position(|&b| b == b':') {
        Some(pos) => &line[..pos],
        None => line,
    };
    matches!(field, b"data" | b"event" | b"id" | b"retry")
}

fn record_sse_field(block: &mut SseBlock, line: &[u8]) {
    if line.starts_with(b":") {
        block.has_non_default_meta = true;
        return;
    }
    let (field, value) = match line.iter().position(|&b| b == b':') {
        Some(pos) => {
            let raw_val = &line[pos + 1..];
            let trimmed = raw_val.strip_prefix(b" ").unwrap_or(raw_val);
            (&line[..pos], trimmed)
        }
        None => (line, &b""[..]),
    };
    match field {
        b"data" => block.data_payloads.push(value.to_vec()),
        b"event" => {
            if value != b"message" {
                block.has_non_default_meta = true;
            }
        }
        _ => {
            block.has_non_default_meta = true;
        }
    }
}

fn classify_opencode_delta(value: &Json<'_>, wire_format: WireFormat) -> Option<OpenCodeHotDelta> {
    if !value.is_object() {
        return None;
    }
    let event_type = value.get("type")?.as_str()?;
    match event_type {
        "session.text.delta" | "session.reasoning.delta" => {
            let kind = if event_type == "session.text.delta" {
                OpenCodeTextKind::Text
            } else {
                OpenCodeTextKind::Reasoning
            };
            let data = value.get("data")?;
            if !data.is_object() {
                return None;
            }
            let session_id = data.get("sessionID")?.as_str()?.to_owned();
            let assistant_message_id = data.get("assistantMessageID")?.as_str()?.to_owned();
            let ordinal = safe_integer(data.get("ordinal"))?;
            let delta = data.get("delta")?.as_str()?.to_owned();
            Some(OpenCodeHotDelta {
                key: OpenCodeStreamKey {
                    wire_format,
                    delta_key: OpenCodeDeltaKey::V2 {
                        session_id,
                        assistant_message_id,
                        kind,
                        ordinal,
                    },
                },
                delta,
            })
        }
        "message.part.delta" => {
            let props = value.get("properties")?;
            if !props.is_object() {
                return None;
            }
            if props.get("field").and_then(Json::as_str) != Some("text") {
                return None;
            }
            let session_id = props.get("sessionID")?.as_str()?.to_owned();
            let part_id = props.get("partID")?.as_str()?.to_owned();
            let message_id = match props.get("messageID") {
                None | Some(Json::Null) => None,
                Some(Json::Str(id)) => Some(id.text.as_ref().to_owned()),
                _ => return None,
            };
            let delta = props.get("delta")?.as_str()?.to_owned();
            Some(OpenCodeHotDelta {
                key: OpenCodeStreamKey {
                    wire_format,
                    delta_key: OpenCodeDeltaKey::V1Part {
                        session_id,
                        message_id,
                        part_id,
                    },
                },
                delta,
            })
        }
        _ => None,
    }
}

fn serialize_opencode_delta(
    key: &OpenCodeDeltaKey,
    template: &mut Json<'static>,
    delta: &str,
) -> String {
    match key {
        OpenCodeDeltaKey::V2 { .. } => {
            if let Some(data) = object_get_mut(template, "data")
                && let Some(Json::Str(field)) = object_get_mut(data, "delta")
            {
                field.text = Cow::Owned(delta.to_owned());
                field.has_lone_surrogate = false;
            }
        }
        OpenCodeDeltaKey::V1Part { .. } => {
            if let Some(props) = object_get_mut(template, "properties")
                && let Some(Json::Str(field)) = object_get_mut(props, "delta")
            {
                field.text = Cow::Owned(delta.to_owned());
                field.has_lone_surrogate = false;
            }
        }
    }
    let mut out = String::new();
    write_json(template, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> OpenCodeReducerSession {
        OpenCodeReducerSession::new(OpenCodeReducerConfig::default())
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

    fn v2_delta(kind: &str, session_id: &str, msg_id: &str, ordinal: i64, delta: &str) -> String {
        format!(
            r#"{{"id":"evt_1","created":1000,"type":{kind:?},"data":{{"sessionID":{session_id:?},"assistantMessageID":{msg_id:?},"ordinal":{ordinal},"delta":{delta:?}}}}}"#
        )
    }

    #[test]
    fn coalesces_sse_opencode2_text_and_reasoning_and_preserves_boundaries() {
        let mut s = session();
        let heartbeat = ": heartbeat\n\n";
        let text_started = r#"data: {"id":"evt_0","created":999,"type":"session.text.started","data":{"sessionID":"ses_1","assistantMessageID":"msg_1","ordinal":0}}"#;
        let text_ended = r#"data: {"id":"evt_9","created":1009,"type":"session.text.ended","data":{"sessionID":"ses_1","assistantMessageID":"msg_1","ordinal":0,"text":"Hello world"}}"#;
        let tool_called = r#"data: {"id":"evt_10","created":1010,"type":"session.tool.called","data":{"sessionID":"ses_1","assistantMessageID":"msg_1","id":"call_1","input":{},"executed":false}}"#;

        let stream = format!(
            "{heartbeat}{text_started}\n\ndata: {}\n\ndata: {}\n\n{text_ended}\n\ndata: {}\n\ndata: {}\n\n{tool_called}\n\n",
            v2_delta("session.text.delta", "ses_1", "msg_1", 0, "Hello "),
            v2_delta("session.text.delta", "ses_1", "msg_1", 0, "world"),
            v2_delta("session.reasoning.delta", "ses_1", "msg_1", 0, "think "),
            v2_delta("session.reasoning.delta", "ses_1", "msg_1", 0, "hard"),
        );

        // Feed in small chunks including mid-CRLF/LF boundaries.
        let mut batches = Vec::new();
        for chunk in stream.as_bytes().chunks(13) {
            batches.extend(s.feed(chunk, 0.0));
        }
        batches.extend(s.eof(10.0));

        let output = String::from_utf8(collect_wire(&batches)).unwrap();
        let blocks: Vec<&str> = output.split("\n\n").filter(|b| !b.is_empty()).collect();
        assert_eq!(blocks.len(), 6);
        assert_eq!(blocks[0], ": heartbeat");
        assert_eq!(blocks[1], text_started);
        let merged_text: serde_json::Value =
            serde_json::from_str(blocks[2].strip_prefix("data: ").unwrap()).unwrap();
        assert_eq!(merged_text["type"], "session.text.delta");
        assert_eq!(merged_text["data"]["delta"], "Hello world");
        assert_eq!(blocks[3], text_ended);
        let merged_reason: serde_json::Value =
            serde_json::from_str(blocks[4].strip_prefix("data: ").unwrap()).unwrap();
        assert_eq!(merged_reason["type"], "session.reasoning.delta");
        assert_eq!(merged_reason["data"]["delta"], "think hard");
        assert_eq!(blocks[5], tool_called);
    }

    #[test]
    fn switches_on_ordinal_message_session_and_supports_ndjson_and_v1_part_delta() {
        let mut s = session();
        let input = [
            v2_delta("session.text.delta", "ses_1", "msg_1", 0, "a"),
            v2_delta("session.text.delta", "ses_1", "msg_1", 0, "b"),
            v2_delta("session.text.delta", "ses_1", "msg_1", 1, "c"),
            v2_delta("session.text.delta", "ses_1", "msg_2", 1, "d"),
            v2_delta("session.text.delta", "ses_2", "msg_2", 1, "e"),
            r#"{"type":"message.part.delta","properties":{"sessionID":"ses_2","messageID":"m1","partID":"p1","field":"text","delta":"x"}}"#.to_owned(),
            r#"{"type":"message.part.delta","properties":{"sessionID":"ses_2","messageID":"m1","partID":"p1","field":"text","delta":"y"}}"#.to_owned(),
            r#"{"type":"message.part.delta","properties":{"sessionID":"ses_2","messageID":"m1","partID":"p2","field":"text","delta":"z"}}"#.to_owned(),
            "{malformed".to_owned(),
        ]
        .join("\n")
            + "\n";

        let batches = s.feed(input.as_bytes(), 0.0);
        let output = String::from_utf8(collect_wire(&batches)).unwrap();
        let lines: Vec<&str> = output.split('\n').filter(|l| !l.is_empty()).collect();
        assert_eq!(lines.len(), 7);
        let v0: serde_json::Value = serde_json::from_str(lines[0]).unwrap();
        let v1: serde_json::Value = serde_json::from_str(lines[1]).unwrap();
        let v2: serde_json::Value = serde_json::from_str(lines[2]).unwrap();
        let v3: serde_json::Value = serde_json::from_str(lines[3]).unwrap();
        let v4: serde_json::Value = serde_json::from_str(lines[4]).unwrap();
        let v5: serde_json::Value = serde_json::from_str(lines[5]).unwrap();
        assert_eq!(v0["data"]["delta"], "ab");
        assert_eq!(v1["data"]["delta"], "c");
        assert_eq!(v1["data"]["ordinal"], 1);
        assert_eq!(v2["data"]["delta"], "d");
        assert_eq!(v2["data"]["assistantMessageID"], "msg_2");
        assert_eq!(v3["data"]["delta"], "e");
        assert_eq!(v3["data"]["sessionID"], "ses_2");
        assert_eq!(v4["properties"]["delta"], "xy");
        assert_eq!(v5["properties"]["delta"], "z");
        assert_eq!(lines[6], "{malformed");
    }

    #[test]
    fn timer_flush_and_crlf_sse_blocks_work_across_chunks() {
        let mut s = session();
        let part1 = format!(
            "data: {}\r\n\r\ndata: {}\r\n\r\n",
            v2_delta("session.text.delta", "s1", "m1", 0, "hi "),
            v2_delta("session.text.delta", "s1", "m1", 0, "there"),
        );
        let mut batches = Vec::new();
        for chunk in part1.as_bytes().chunks(5) {
            batches.extend(s.feed(chunk, 100.0));
        }
        assert!(collect_wire(&batches).is_empty());
        assert_eq!(s.next_flush_deadline(), Some(150.0));
        assert!(s.flush_tick(149.0).is_empty());
        let flushed = s.flush_tick(150.0);
        let out = String::from_utf8(collect_wire(&flushed)).unwrap();
        let payload = out
            .strip_prefix("data: ")
            .unwrap()
            .strip_suffix("\n\n")
            .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(payload).unwrap();
        assert_eq!(parsed["data"]["delta"], "hi there");
    }

    #[test]
    fn custom_sse_meta_and_chunking_independence_and_unterminated_eof_preserve_bytes() {
        let custom_block = "id: 42\nevent: custom\nretry: 3000\ndata: {\"ok\":true}\n\n";
        let multiline_data = "data: line1\ndata: line2\n\n";
        let trailing_unterminated = "data: {\"partial\":true";
        let stream = format!(
            "data: {}\r\n\r\ndata: {}\r\n\r\n{custom_block}{multiline_data}{trailing_unterminated}",
            v2_delta("session.text.delta", "s1", "m1", 0, "한글 "),
            v2_delta("session.text.delta", "s1", "m1", 0, "완료!"),
        );

        let reference = {
            let mut s = session();
            let mut out = s.feed(stream.as_bytes(), 0.0);
            out.extend(s.eof(100.0));
            collect_wire(&out)
        };
        for step in [1usize, 2, 3, 7, 17, stream.len()] {
            let mut s = session();
            let mut out = Vec::new();
            for chunk in stream.as_bytes().chunks(step) {
                out.extend(s.feed(chunk, 0.0));
            }
            out.extend(s.eof(100.0));
            assert_eq!(collect_wire(&out), reference, "chunk step {step}");
        }
        let text = String::from_utf8(reference).unwrap();
        assert!(text.contains("한글 완료!"));
        assert!(text.contains(custom_block));
        assert!(text.contains(multiline_data));
        assert!(text.ends_with(trailing_unterminated));

        let mut closed = session();
        let line = format!("{}\n", v2_delta("session.text.delta", "s1", "m1", 0, "x"));
        assert!(closed.feed(line.as_bytes(), 0.0).is_empty());
        closed.close();
        assert_eq!(closed.next_flush_deadline(), None);
        assert!(closed.flush_tick(1000.0).is_empty());
        assert!(closed.eof(1000.0).is_empty());
    }
}
