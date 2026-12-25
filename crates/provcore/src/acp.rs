//! ACP (`Antigravity` / `Kiro` / standard ACP) JSON-RPC 2.0 NDJSON reducer.
//!
//! Coalesces contiguous `method: "session/update"` notifications carrying text
//! `agent_message_chunk` or `agent_thought_chunk` payloads within a bounded time
//! window (default 50ms), byte cap (default 256KB), and UTF-16 length cap matching
//! `MAX_ACP_CONTENT_TEXT_LENGTH` (65,536 code units) so downstream display slicing
//! never truncates coalesced text.
//!
//! Every non-text notification (`tool_call`, `tool_call_update`, `plan`, etc.),
//! JSON-RPC request/response/error, session/kind/messageId/replay transition,
//! lone-surrogate frame, or unparseable line flushes pending text first and passes
//! the original line bytes through verbatim.
//!
//! Pure state machine: no IO, no threads, no wall clock.

use std::borrow::Cow;

use crate::core::{
    Batch, DEFAULT_BATCH_BYTE_CAP, DEFAULT_BATCH_EVENT_CAP, DEFAULT_FLUSH_INTERVAL_MS, ProvEvent,
    TerminationError, TerminationTag, WireOut,
};
use crate::json::{Json, js_trim_empty, object_get_mut, parse, utf16_len, write_json};

/// Matches `MAX_ACP_CONTENT_TEXT_LENGTH` in `packages/provider-acp/src/server/runtimeModel.ts`
/// so a coalesced text chunk is never truncated by `acpContentBlockDisplayText`.
pub const DEFAULT_ACP_MAX_CHUNK_UTF16_LEN: usize = 65_536;

#[derive(Debug, Clone)]
pub struct AcpReducerConfig {
    pub flush_interval_ms: f64,
    pub batch_byte_cap: usize,
    pub batch_event_cap: usize,
    pub max_chunk_utf16_len: usize,
}

impl Default for AcpReducerConfig {
    fn default() -> Self {
        AcpReducerConfig {
            flush_interval_ms: DEFAULT_FLUSH_INTERVAL_MS,
            batch_byte_cap: DEFAULT_BATCH_BYTE_CAP,
            batch_event_cap: DEFAULT_BATCH_EVENT_CAP,
            max_chunk_utf16_len: DEFAULT_ACP_MAX_CHUNK_UTF16_LEN,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum AcpChunkKind {
    AgentMessage,
    AgentThought,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct AcpStreamKey {
    session_id: String,
    kind: AcpChunkKind,
    message_id: Option<String>,
    is_replay: bool,
}

#[derive(Debug)]
struct AcpHotChunk {
    key: AcpStreamKey,
    text: String,
}

#[derive(Debug)]
struct AcpPendingChunk {
    key: AcpStreamKey,
    template: Json<'static>,
    text: String,
    utf16_len: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionState {
    Running,
    Terminated,
}

/// Pure ACP JSON-RPC 2.0 NDJSON reduction state machine.
pub struct AcpReducerSession {
    config: AcpReducerConfig,
    line_bytes: Vec<u8>,
    pending: Option<AcpPendingChunk>,
    flush_deadline: Option<f64>,
    state: SessionState,
}

impl AcpReducerSession {
    pub fn new(config: AcpReducerConfig) -> Self {
        AcpReducerSession {
            config,
            line_bytes: Vec::new(),
            pending: None,
            flush_deadline: None,
            state: SessionState::Running,
        }
    }

    pub fn next_flush_deadline(&self) -> Option<f64> {
        self.flush_deadline
    }

    /// Feed stdout bytes (LF-delimited JSON-RPC NDJSON, matching `effect-acp/protocol.ts`).
    pub fn feed(&mut self, bytes: &[u8], now_ms: f64) -> Vec<Batch> {
        if matches!(self.state, SessionState::Terminated) {
            return Vec::new();
        }
        let mut wire = WireOut::default();
        let mut start = 0usize;
        while start < bytes.len() {
            let window = &bytes[start..];
            match window.iter().position(|&b| b == b'\n') {
                Some(pos) => {
                    self.line_bytes.extend_from_slice(&window[..pos]);
                    let line = std::mem::take(&mut self.line_bytes);
                    self.process_line(&line, true, now_ms, &mut wire);
                    start += pos + 1;
                }
                None => {
                    self.line_bytes.extend_from_slice(window);
                    break;
                }
            }
            if matches!(self.state, SessionState::Terminated) {
                break;
            }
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
        if !self.line_bytes.is_empty() {
            let line = std::mem::take(&mut self.line_bytes);
            self.process_line(&line, false, now_ms, &mut wire);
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
                    message: "ACP JSON-RPC input stream ended.".to_owned(),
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
        self.flush_deadline = None;
        self.line_bytes.clear();
    }

    fn process_line(&mut self, line_bytes: &[u8], strip_cr: bool, now_ms: f64, wire: &mut WireOut) {
        let body = if strip_cr && line_bytes.ends_with(b"\r") {
            &line_bytes[..line_bytes.len() - 1]
        } else {
            line_bytes
        };
        let decoded = String::from_utf8_lossy(body);
        if decoded.is_empty() || js_trim_empty(&decoded) {
            return;
        }
        let Ok(value) = parse(&decoded) else {
            // Preserve malformed lines verbatim after flushing buffered deltas so the
            // TypeScript strict JSON-RPC decoder observes the exact failure boundary.
            self.forward_raw(body, wire);
            return;
        };

        if let Some(hot) = classify_acp_chunk(&value) {
            self.handle_hot_chunk(&value, hot, body, now_ms, wire);
            return;
        }

        self.forward_raw(body, wire);
    }

    fn handle_hot_chunk(
        &mut self,
        value: &Json<'_>,
        hot: AcpHotChunk,
        line_bytes: &[u8],
        now_ms: f64,
        wire: &mut WireOut,
    ) {
        if value.any_lone_surrogate() {
            self.forward_raw(line_bytes, wire);
            return;
        }

        // Preserve empty chunks on segment start or replay activity; absorb when already
        // accumulating the exact same contiguous stream key.
        if hot.text.is_empty() {
            if !hot.key.is_replay
                && self
                    .pending
                    .as_ref()
                    .is_some_and(|pending| pending.key == hot.key)
            {
                return;
            }
            self.forward_raw(line_bytes, wire);
            return;
        }

        let byte_cap = self.config.batch_byte_cap.max(1);
        let utf16_cap = self.config.max_chunk_utf16_len.max(1);
        let delta_utf16 = utf16_len(&hot.text);

        if let Some(existing) = self.pending.as_ref() {
            let key_changed = existing.key != hot.key;
            let exceeds_bytes = existing.text.len().saturating_add(hot.text.len()) > byte_cap;
            let exceeds_utf16 = existing.utf16_len.saturating_add(delta_utf16) > utf16_cap;
            if key_changed || exceeds_bytes || exceeds_utf16 {
                self.flush_pending(wire);
            }
        }

        match self.pending.as_mut() {
            Some(existing) => {
                existing.text.push_str(&hot.text);
                existing.utf16_len += delta_utf16;
            }
            None => {
                self.pending = Some(AcpPendingChunk {
                    key: hot.key,
                    template: value.to_owned_static(),
                    text: hot.text,
                    utf16_len: delta_utf16,
                });
                self.flush_deadline = Some(now_ms + self.config.flush_interval_ms.max(1.0));
            }
        }

        if let Some(existing) = self.pending.as_ref()
            && (existing.text.len() >= byte_cap || existing.utf16_len >= utf16_cap)
        {
            self.flush_pending(wire);
        }
    }

    fn forward_raw(&mut self, line_bytes: &[u8], wire: &mut WireOut) {
        self.flush_pending(wire);
        wire.push_line(line_bytes);
    }

    fn flush_pending(&mut self, wire: &mut WireOut) {
        if let Some(mut pending) = self.pending.take() {
            let line = serialize_acp_chunk(&mut pending.template, &pending.text);
            wire.push_line(line.as_bytes());
        }
        self.flush_deadline = None;
    }
}

fn classify_acp_chunk(value: &Json<'_>) -> Option<AcpHotChunk> {
    if !value.is_object() {
        return None;
    }
    // Notifications only: exclude JSON-RPC requests, responses, and errors.
    if value.has_key("id") || value.has_key("result") || value.has_key("error") {
        return None;
    }
    if value.get("jsonrpc").and_then(Json::as_str) != Some("2.0") {
        return None;
    }
    if value.get("method").and_then(Json::as_str) != Some("session/update") {
        return None;
    }
    let params = value.get("params")?;
    if !params.is_object() {
        return None;
    }
    let session_id = params.get("sessionId")?.as_str()?.to_owned();
    let update = params.get("update")?;
    if !update.is_object() {
        return None;
    }
    let kind = match update.get("sessionUpdate")?.as_str()? {
        "agent_message_chunk" => AcpChunkKind::AgentMessage,
        "agent_thought_chunk" => AcpChunkKind::AgentThought,
        _ => return None,
    };
    let message_id = match update.get("messageId") {
        None | Some(Json::Null) => None,
        Some(Json::Str(id)) => Some(id.text.as_ref().to_owned()),
        _ => return None,
    };
    let content = update.get("content")?;
    if !content.is_object() {
        return None;
    }
    if content.get("type").and_then(Json::as_str) != Some("text") {
        return None;
    }
    // Preserve annotated text blocks verbatim instead of merging across annotations.
    if let Some(annotations) = content.get("annotations")
        && !matches!(annotations, Json::Null)
    {
        return None;
    }
    let text = content.get("text")?.as_str()?.to_owned();
    let is_replay = matches!(
        params.get("_meta").and_then(|meta| meta.get("isReplay")),
        Some(Json::Bool(true))
    );

    Some(AcpHotChunk {
        key: AcpStreamKey {
            session_id,
            kind,
            message_id,
            is_replay,
        },
        text,
    })
}

fn serialize_acp_chunk(template: &mut Json<'static>, text: &str) -> String {
    if let Some(params) = object_get_mut(template, "params")
        && let Some(update) = object_get_mut(params, "update")
        && let Some(content) = object_get_mut(update, "content")
        && let Some(Json::Str(field)) = object_get_mut(content, "text")
    {
        field.text = Cow::Owned(text.to_owned());
        field.has_lone_surrogate = false;
    }
    let mut out = String::new();
    write_json(template, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> AcpReducerSession {
        AcpReducerSession::new(AcpReducerConfig::default())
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

    fn acp_chunk(session_id: &str, update_kind: &str, text: &str) -> String {
        format!(
            r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":{session_id:?},"update":{{"sessionUpdate":{update_kind:?},"content":{{"type":"text","text":{text:?}}}}}}}}}"#
        )
    }

    fn acp_tool_call(session_id: &str, tool_id: &str) -> String {
        format!(
            r#"{{"jsonrpc":"2.0","method":"session/update","params":{{"sessionId":{session_id:?},"update":{{"sessionUpdate":"tool_call","toolCallId":{tool_id:?},"title":"Run shell","status":"pending"}}}}}}"#
        )
    }

    #[test]
    fn coalesces_contiguous_message_and_thought_chunks_separately() {
        let mut s = session();
        let input = [
            acp_chunk("s1", "agent_thought_chunk", "Let "),
            acp_chunk("s1", "agent_thought_chunk", "me think."),
            acp_chunk("s1", "agent_message_chunk", "Hello "),
            acp_chunk("s1", "agent_message_chunk", "world!"),
        ]
        .join("\n")
            + "\n";

        let mut batches = s.feed(input.as_bytes(), 10.0);
        assert_eq!(s.next_flush_deadline(), Some(60.0));
        batches.extend(s.flush_tick(60.0));

        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 2);
        let first: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
        let second: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        assert_eq!(
            first["params"]["update"]["sessionUpdate"],
            "agent_thought_chunk"
        );
        assert_eq!(
            first["params"]["update"]["content"]["text"],
            "Let me think."
        );
        assert_eq!(
            second["params"]["update"]["sessionUpdate"],
            "agent_message_chunk"
        );
        assert_eq!(
            second["params"]["update"]["content"]["text"],
            "Hello world!"
        );
    }

    #[test]
    fn flushes_before_non_text_boundaries_and_session_switches() {
        let mut s = session();
        let tool = acp_tool_call("s1", "tc_1");
        let response = r#"{"jsonrpc":"2.0","id":7,"result":{"stopReason":"end_turn"}}"#;
        let request = r#"{"jsonrpc":"2.0","id":8,"method":"fs/read_text_file","params":{"sessionId":"s1","path":"a.txt"}}"#;
        let malformed = "{not valid json";

        let input = [
            acp_chunk("s1", "agent_message_chunk", "a"),
            acp_chunk("s1", "agent_message_chunk", "b"),
            tool.clone(),
            acp_chunk("s1", "agent_message_chunk", "c"),
            acp_chunk("s2", "agent_message_chunk", "d"),
            response.to_owned(),
            acp_chunk("s2", "agent_message_chunk", "e"),
            request.to_owned(),
            acp_chunk("s2", "agent_message_chunk", "f"),
            malformed.to_owned(),
        ]
        .join("\n")
            + "\n";

        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 9);
        let v0: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
        assert_eq!(v0["params"]["update"]["content"]["text"], "ab");
        assert_eq!(lines[1], tool);
        let v2: serde_json::Value = serde_json::from_str(&lines[2]).unwrap();
        assert_eq!(v2["params"]["sessionId"], "s1");
        assert_eq!(v2["params"]["update"]["content"]["text"], "c");
        let v3: serde_json::Value = serde_json::from_str(&lines[3]).unwrap();
        assert_eq!(v3["params"]["sessionId"], "s2");
        assert_eq!(v3["params"]["update"]["content"]["text"], "d");
        assert_eq!(lines[4], response);
        let v5: serde_json::Value = serde_json::from_str(&lines[5]).unwrap();
        assert_eq!(v5["params"]["update"]["content"]["text"], "e");
        assert_eq!(lines[6], request);
        let v7: serde_json::Value = serde_json::from_str(&lines[7]).unwrap();
        assert_eq!(v7["params"]["update"]["content"]["text"], "f");
        assert_eq!(lines[8], malformed);
    }

    #[test]
    fn enforces_byte_cap_and_utf16_length_cap_without_truncation() {
        let mut s = AcpReducerSession::new(AcpReducerConfig {
            batch_byte_cap: 256 * 1024,
            max_chunk_utf16_len: 10,
            ..AcpReducerConfig::default()
        });
        let input = [
            acp_chunk("s1", "agent_message_chunk", "123456"),
            acp_chunk("s1", "agent_message_chunk", "7890"),
            acp_chunk("s1", "agent_message_chunk", "ab"),
        ]
        .join("\n")
            + "\n";
        let mut batches = s.feed(input.as_bytes(), 0.0);
        batches.extend(s.eof(10.0));
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 2);
        let first: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
        let second: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        assert_eq!(first["params"]["update"]["content"]["text"], "1234567890");
        assert_eq!(second["params"]["update"]["content"]["text"], "ab");
    }

    #[test]
    fn message_id_and_replay_changes_trigger_flush() {
        let mut s = session();
        let m1 = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","messageId":"m1","content":{"type":"text","text":"one"}}}}"#;
        let m1b = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","messageId":"m1","content":{"type":"text","text":" two"}}}}"#;
        let m2 = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","messageId":"m2","content":{"type":"text","text":"three"}}}}"#;
        let replay = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","_meta":{"isReplay":true},"update":{"sessionUpdate":"agent_message_chunk","messageId":"m2","content":{"type":"text","text":"four"}}}}"#;
        let input = [m1, m1b, m2, replay].join("\n") + "\n";

        let mut batches = s.feed(input.as_bytes(), 0.0);
        batches.extend(s.eof(10.0));
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 3);
        let v0: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
        let v1: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        let v2: serde_json::Value = serde_json::from_str(&lines[2]).unwrap();
        assert_eq!(v0["params"]["update"]["content"]["text"], "one two");
        assert_eq!(v0["params"]["update"]["messageId"], "m1");
        assert_eq!(v1["params"]["update"]["content"]["text"], "three");
        assert_eq!(v1["params"]["update"]["messageId"], "m2");
        assert_eq!(v2["params"]["update"]["content"]["text"], "four");
        assert_eq!(v2["params"]["_meta"]["isReplay"], true);
    }

    #[test]
    fn lone_surrogate_and_non_text_content_passthrough_verbatim() {
        let mut s = session();
        let image = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"image","mimeType":"image/png","data":"AA=="}}}}"#;
        let lone = r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"\ud800"}}}}"#;
        let input = [
            acp_chunk("s1", "agent_message_chunk", "safe"),
            image.to_owned(),
            acp_chunk("s1", "agent_message_chunk", "next"),
            lone.to_owned(),
        ]
        .join("\n")
            + "\n";
        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 4);
        assert_eq!(lines[1], image);
        assert_eq!(lines[3], lone);
    }

    #[test]
    fn chunking_independence_and_close_and_empty_delta_semantics() {
        let stream = [
            acp_chunk("s1", "agent_message_chunk", ""),
            acp_chunk("s1", "agent_message_chunk", "한글 "),
            acp_chunk("s1", "agent_message_chunk", ""),
            acp_chunk("s1", "agent_message_chunk", "🚀"),
            acp_tool_call("s1", "t9"),
            acp_chunk("s1", "agent_thought_chunk", "done"),
        ]
        .join("\r\n")
            + "\r\n";

        let reference = {
            let mut s = session();
            let mut out = s.feed(stream.as_bytes(), 0.0);
            out.extend(s.eof(100.0));
            collect_wire(&out)
        };
        for step in [1usize, 2, 3, 7, 19, stream.len()] {
            let mut s = session();
            let mut out = Vec::new();
            for chunk in stream.as_bytes().chunks(step) {
                out.extend(s.feed(chunk, 0.0));
            }
            out.extend(s.eof(100.0));
            assert_eq!(collect_wire(&out), reference, "chunk step {step}");
        }

        let mut closed = session();
        let line = format!("{}\n", acp_chunk("s1", "agent_message_chunk", "abc"));
        assert!(closed.feed(line.as_bytes(), 0.0).is_empty());
        closed.close();
        assert_eq!(closed.next_flush_deadline(), None);
        assert!(closed.flush_tick(1000.0).is_empty());
        assert!(closed.feed(line.as_bytes(), 1000.0).is_empty());
        assert!(closed.eof(1000.0).is_empty());
    }
}
