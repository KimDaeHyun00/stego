//! Cursor NDJSON / `stream-json` protocol-preserving reducer.
//!
//! Coalesces contiguous text and reasoning delta frames within a bounded time
//! window (default 50ms) and byte cap (default 256KB) across both Cursor wire
//! surfaces used in Stego:
//!   1. `CursorAgentSdkWorker` NDJSON (`{"type":"delta","sendId":N,"update":{"type":"text-delta"|"thinking-delta",...}}`
//!      and subagent `tool-call-delta` carrying `taskUpdate.type == "text-delta"|"thinking-delta"`),
//!      as well as bare `InteractionUpdate` NDJSON lines.
//!   2. Cursor CLI `stream-json` NDJSON (`{"type":"thinking","subtype":"delta","text":"..."}`
//!      and partial `{"type":"assistant","timestamp_ms":...,"message":{"role":"assistant","content":[{"type":"text","text":"..."}]}}`).
//!
//! Every tool call/result, step/turn completion, system/result frame, final assistant
//! snapshot (absent `timestamp_ms`), sendId/session/stream switch, lone surrogate, or
//! malformed line flushes pending text first and passes the original bytes verbatim.
//!
//! Pure state machine: no IO, no threads, no wall clock.

use std::borrow::Cow;

use crate::core::{
    Batch, DEFAULT_BATCH_BYTE_CAP, DEFAULT_BATCH_EVENT_CAP, DEFAULT_FLUSH_INTERVAL_MS, ProvEvent,
    TerminationError, TerminationTag, WireOut,
};
use crate::json::{Json, js_trim_empty, object_get_mut, parse, safe_integer, write_json};

#[derive(Debug, Clone)]
pub struct CursorReducerConfig {
    pub flush_interval_ms: f64,
    pub batch_byte_cap: usize,
    pub batch_event_cap: usize,
}

impl Default for CursorReducerConfig {
    fn default() -> Self {
        CursorReducerConfig {
            flush_interval_ms: DEFAULT_FLUSH_INTERVAL_MS,
            batch_byte_cap: DEFAULT_BATCH_BYTE_CAP,
            batch_event_cap: DEFAULT_BATCH_EVENT_CAP,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum CursorTextKind {
    Text,
    Thinking,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum CursorStreamKey {
    WorkerDelta {
        send_id: i64,
        kind: CursorTextKind,
    },
    WorkerTaskDelta {
        send_id: i64,
        call_id: String,
        kind: CursorTextKind,
    },
    DirectDelta {
        kind: CursorTextKind,
    },
    DirectTaskDelta {
        call_id: String,
        kind: CursorTextKind,
    },
    CliThinking {
        session_id: Option<String>,
        model_call_id: Option<String>,
    },
    CliAssistant {
        session_id: Option<String>,
        model_call_id: Option<String>,
    },
}

#[derive(Debug)]
struct CursorHotDelta {
    key: CursorStreamKey,
    text: String,
}

#[derive(Debug)]
struct CursorPendingDelta {
    key: CursorStreamKey,
    template: Json<'static>,
    text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SessionState {
    Running,
    Terminated,
}

/// Pure Cursor NDJSON / `stream-json` reduction state machine.
pub struct CursorReducerSession {
    config: CursorReducerConfig,
    line_bytes: Vec<u8>,
    skip_lf_after_cr: bool,
    pending: Option<CursorPendingDelta>,
    flush_deadline: Option<f64>,
    state: SessionState,
}

impl CursorReducerSession {
    pub fn new(config: CursorReducerConfig) -> Self {
        CursorReducerSession {
            config,
            line_bytes: Vec::new(),
            skip_lf_after_cr: false,
            pending: None,
            flush_deadline: None,
            state: SessionState::Running,
        }
    }

    pub fn next_flush_deadline(&self) -> Option<f64> {
        self.flush_deadline
    }

    /// Feed stdout bytes (CR, LF, and CRLF line terminators across chunk boundaries).
    pub fn feed(&mut self, bytes: &[u8], now_ms: f64) -> Vec<Batch> {
        if matches!(self.state, SessionState::Terminated) {
            return Vec::new();
        }
        let mut wire = WireOut::default();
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
            self.process_line(&line, now_ms, &mut wire);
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
                    message: "Cursor stream-json input stream ended.".to_owned(),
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

    fn process_line(&mut self, line_bytes: &[u8], now_ms: f64, wire: &mut WireOut) {
        let decoded = String::from_utf8_lossy(line_bytes);
        if decoded.is_empty() || js_trim_empty(&decoded) {
            return;
        }
        let Ok(value) = parse(&decoded) else {
            self.forward_raw(line_bytes, wire);
            return;
        };

        if let Some(hot) = classify_cursor_delta(&value) {
            self.handle_hot_delta(&value, hot, line_bytes, now_ms, wire);
            return;
        }

        self.forward_raw(line_bytes, wire);
    }

    fn handle_hot_delta(
        &mut self,
        value: &Json<'_>,
        hot: CursorHotDelta,
        line_bytes: &[u8],
        now_ms: f64,
        wire: &mut WireOut,
    ) {
        if value.any_lone_surrogate() {
            self.forward_raw(line_bytes, wire);
            return;
        }

        // Preserve empty first deltas so segment initialization / reasoning completion
        // side effects in CursorAdapterV2 stay exact; absorb subsequent empty deltas.
        if hot.text.is_empty() {
            if self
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
        if let Some(existing) = self.pending.as_ref() {
            let key_changed = existing.key != hot.key;
            let exceeds_bytes = existing.text.len().saturating_add(hot.text.len()) > byte_cap;
            if key_changed || exceeds_bytes {
                self.flush_pending(wire);
            }
        }

        match self.pending.as_mut() {
            Some(existing) => {
                existing.text.push_str(&hot.text);
            }
            None => {
                self.pending = Some(CursorPendingDelta {
                    key: hot.key,
                    template: value.to_owned_static(),
                    text: hot.text,
                });
                self.flush_deadline = Some(now_ms + self.config.flush_interval_ms.max(1.0));
            }
        }

        if let Some(existing) = self.pending.as_ref()
            && existing.text.len() >= byte_cap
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
            let line = serialize_cursor_delta(&pending.key, &mut pending.template, &pending.text);
            wire.push_line(line.as_bytes());
        }
        self.flush_deadline = None;
    }
}

fn optional_string_field(obj: &Json<'_>, key: &str) -> Option<Option<String>> {
    match obj.get(key) {
        None | Some(Json::Null) => Some(None),
        Some(Json::Str(s)) => Some(Some(s.text.as_ref().to_owned())),
        _ => None,
    }
}

fn classify_cursor_delta(value: &Json<'_>) -> Option<CursorHotDelta> {
    if !value.is_object() {
        return None;
    }
    let frame_type = value.get("type")?.as_str()?;
    match frame_type {
        // Stego CursorAgentSdkWorker NDJSON wrapper:
        // {"type":"delta","sendId":1,"update":{...}}
        "delta" => {
            let send_id = safe_integer(value.get("sendId"))?;
            let update = value.get("update")?;
            if !update.is_object() {
                return None;
            }
            match update.get("type")?.as_str()? {
                "text-delta" => {
                    let text = update.get("text")?.as_str()?.to_owned();
                    Some(CursorHotDelta {
                        key: CursorStreamKey::WorkerDelta {
                            send_id,
                            kind: CursorTextKind::Text,
                        },
                        text,
                    })
                }
                "thinking-delta" => {
                    let text = update.get("text")?.as_str()?.to_owned();
                    Some(CursorHotDelta {
                        key: CursorStreamKey::WorkerDelta {
                            send_id,
                            kind: CursorTextKind::Thinking,
                        },
                        text,
                    })
                }
                "tool-call-delta" => {
                    let call_id = update.get("callId")?.as_str()?.to_owned();
                    let task_update = update.get("taskUpdate")?;
                    if !task_update.is_object() {
                        return None;
                    }
                    let kind = match task_update.get("type")?.as_str()? {
                        "text-delta" => CursorTextKind::Text,
                        "thinking-delta" => CursorTextKind::Thinking,
                        _ => return None,
                    };
                    let text = task_update.get("text")?.as_str()?.to_owned();
                    Some(CursorHotDelta {
                        key: CursorStreamKey::WorkerTaskDelta {
                            send_id,
                            call_id,
                            kind,
                        },
                        text,
                    })
                }
                _ => None,
            }
        }
        // Bare InteractionUpdate NDJSON lines
        "text-delta" => {
            let text = value.get("text")?.as_str()?.to_owned();
            Some(CursorHotDelta {
                key: CursorStreamKey::DirectDelta {
                    kind: CursorTextKind::Text,
                },
                text,
            })
        }
        "thinking-delta" => {
            let text = value.get("text")?.as_str()?.to_owned();
            Some(CursorHotDelta {
                key: CursorStreamKey::DirectDelta {
                    kind: CursorTextKind::Thinking,
                },
                text,
            })
        }
        "tool-call-delta" => {
            let call_id = value.get("callId")?.as_str()?.to_owned();
            let task_update = value.get("taskUpdate")?;
            if !task_update.is_object() {
                return None;
            }
            let kind = match task_update.get("type")?.as_str()? {
                "text-delta" => CursorTextKind::Text,
                "thinking-delta" => CursorTextKind::Thinking,
                _ => return None,
            };
            let text = task_update.get("text")?.as_str()?.to_owned();
            Some(CursorHotDelta {
                key: CursorStreamKey::DirectTaskDelta { call_id, kind },
                text,
            })
        }
        // Cursor CLI `stream-json` thinking delta:
        // {"type":"thinking","subtype":"delta","text":"..."}
        "thinking" => {
            if value.get("subtype").and_then(Json::as_str) != Some("delta") {
                return None;
            }
            let text = value.get("text")?.as_str()?.to_owned();
            let session_id = optional_string_field(value, "session_id")?;
            let model_call_id = optional_string_field(value, "model_call_id")?;
            Some(CursorHotDelta {
                key: CursorStreamKey::CliThinking {
                    session_id,
                    model_call_id,
                },
                text,
            })
        }
        // Cursor CLI `stream-json` partial assistant text delta:
        // Only frames carrying finite `timestamp_ms` are streaming deltas; frames without
        // `timestamp_ms` are final assistant snapshots and must pass through as boundaries.
        "assistant" => {
            let ts = value.get("timestamp_ms")?.as_number()?;
            if !ts.is_finite() {
                return None;
            }
            let message = value.get("message")?;
            if !message.is_object() {
                return None;
            }
            if message.get("role").and_then(Json::as_str) != Some("assistant") {
                return None;
            }
            let Some(Json::Array(content)) = message.get("content") else {
                return None;
            };
            if content.len() != 1 {
                return None;
            }
            let block = &content[0];
            if !block.is_object() || block.get("type").and_then(Json::as_str) != Some("text") {
                return None;
            }
            let text = block.get("text")?.as_str()?.to_owned();
            let session_id = optional_string_field(value, "session_id")?;
            let model_call_id = optional_string_field(value, "model_call_id")?;
            Some(CursorHotDelta {
                key: CursorStreamKey::CliAssistant {
                    session_id,
                    model_call_id,
                },
                text,
            })
        }
        _ => None,
    }
}

fn serialize_cursor_delta(
    key: &CursorStreamKey,
    template: &mut Json<'static>,
    text: &str,
) -> String {
    match key {
        CursorStreamKey::WorkerDelta { .. } => {
            if let Some(update) = object_get_mut(template, "update")
                && let Some(Json::Str(field)) = object_get_mut(update, "text")
            {
                field.text = Cow::Owned(text.to_owned());
                field.has_lone_surrogate = false;
            }
        }
        CursorStreamKey::WorkerTaskDelta { .. } => {
            if let Some(update) = object_get_mut(template, "update")
                && let Some(task_update) = object_get_mut(update, "taskUpdate")
                && let Some(Json::Str(field)) = object_get_mut(task_update, "text")
            {
                field.text = Cow::Owned(text.to_owned());
                field.has_lone_surrogate = false;
            }
        }
        CursorStreamKey::DirectDelta { .. } | CursorStreamKey::CliThinking { .. } => {
            if let Some(Json::Str(field)) = object_get_mut(template, "text") {
                field.text = Cow::Owned(text.to_owned());
                field.has_lone_surrogate = false;
            }
        }
        CursorStreamKey::DirectTaskDelta { .. } => {
            if let Some(task_update) = object_get_mut(template, "taskUpdate")
                && let Some(Json::Str(field)) = object_get_mut(task_update, "text")
            {
                field.text = Cow::Owned(text.to_owned());
                field.has_lone_surrogate = false;
            }
        }
        CursorStreamKey::CliAssistant { .. } => {
            if let Some(message) = object_get_mut(template, "message")
                && let Some(Json::Array(items)) = object_get_mut(message, "content")
                && let Some(first) = items.first_mut()
                && let Some(Json::Str(field)) = object_get_mut(first, "text")
            {
                field.text = Cow::Owned(text.to_owned());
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

    fn session() -> CursorReducerSession {
        CursorReducerSession::new(CursorReducerConfig::default())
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
    fn coalesces_worker_text_thinking_and_subagent_deltas_with_boundaries() {
        let mut s = session();
        let tool_start = r#"{"type":"delta","sendId":1,"update":{"type":"tool-call-started","callId":"t1","toolCall":{"type":"read","args":{"path":"a.ts"}}}}"#;
        let step_done = r#"{"type":"delta","sendId":1,"update":{"type":"step-completed","stepId":1,"stepDurationMs":5}}"#;
        let run_done =
            r#"{"type":"runDone","sendId":1,"ok":true,"result":{"id":"r1","status":"finished"}}"#;
        let input = [
            r#"{"type":"delta","sendId":1,"update":{"type":"thinking-delta","text":"Plan "}}"#,
            r#"{"type":"delta","sendId":1,"update":{"type":"thinking-delta","text":"step."}}"#,
            r#"{"type":"delta","sendId":1,"update":{"type":"text-delta","text":"Hello "}}"#,
            r#"{"type":"delta","sendId":1,"update":{"type":"text-delta","text":"Cursor!"}}"#,
            tool_start,
            r#"{"type":"delta","sendId":1,"update":{"type":"tool-call-delta","callId":"sub1","taskUpdate":{"type":"text-delta","text":"child "}}}"#,
            r#"{"type":"delta","sendId":1,"update":{"type":"tool-call-delta","callId":"sub1","taskUpdate":{"type":"text-delta","text":"done"}}}"#,
            step_done,
            run_done,
        ]
        .join("\n")
            + "\n";

        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 6);
        let v0: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
        let v1: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        let v3: serde_json::Value = serde_json::from_str(&lines[3]).unwrap();
        assert_eq!(v0["update"]["type"], "thinking-delta");
        assert_eq!(v0["update"]["text"], "Plan step.");
        assert_eq!(v1["update"]["type"], "text-delta");
        assert_eq!(v1["update"]["text"], "Hello Cursor!");
        assert_eq!(lines[2], tool_start);
        assert_eq!(v3["update"]["taskUpdate"]["text"], "child done");
        assert_eq!(lines[4], step_done);
        assert_eq!(lines[5], run_done);
    }

    #[test]
    fn coalesces_cli_stream_json_and_preserves_final_snapshot_and_tools() {
        let mut s = session();
        let system = r#"{"type":"system","subtype":"init","session_id":"c1"}"#;
        let thinking_done = r#"{"type":"thinking","subtype":"completed","session_id":"c1"}"#;
        let tool_call =
            r#"{"type":"tool_call","subtype":"started","call_id":"k1","session_id":"c1"}"#;
        let tool_result = r#"{"type":"tool_result","call_id":"k1","session_id":"c1"}"#;
        let final_snapshot = r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi there"}]},"session_id":"c1"}"#;
        let result = r#"{"type":"result","subtype":"success","session_id":"c1"}"#;

        let input = [
            system,
            r#"{"type":"thinking","subtype":"delta","text":"hmm ","session_id":"c1","timestamp_ms":1}"#,
            r#"{"type":"thinking","subtype":"delta","text":"ok","session_id":"c1","timestamp_ms":2}"#,
            thinking_done,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"Hi "}]},"session_id":"c1","timestamp_ms":3}"#,
            r#"{"type":"assistant","message":{"role":"assistant","content":[{"type":"text","text":"there"}]},"session_id":"c1","timestamp_ms":4}"#,
            tool_call,
            tool_result,
            final_snapshot,
            result,
        ]
        .join("\n")
            + "\n";

        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 8);
        assert_eq!(lines[0], system);
        let think: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        assert_eq!(think["text"], "hmm ok");
        assert_eq!(lines[2], thinking_done);
        let asst: serde_json::Value = serde_json::from_str(&lines[3]).unwrap();
        assert_eq!(asst["message"]["content"][0]["text"], "Hi there");
        assert_eq!(lines[4], tool_call);
        assert_eq!(lines[5], tool_result);
        assert_eq!(lines[6], final_snapshot);
        assert_eq!(lines[7], result);
    }

    #[test]
    fn send_id_switch_and_byte_cap_and_malformed_lines_flush_in_order() {
        let mut s = CursorReducerSession::new(CursorReducerConfig {
            batch_byte_cap: 8,
            ..CursorReducerConfig::default()
        });
        let bad = "{broken";
        let input = [
            r#"{"type":"delta","sendId":1,"update":{"type":"text-delta","text":"abcd"}}"#,
            r#"{"type":"delta","sendId":1,"update":{"type":"text-delta","text":"efgh"}}"#,
            r#"{"type":"delta","sendId":1,"update":{"type":"text-delta","text":"ij"}}"#,
            r#"{"type":"delta","sendId":2,"update":{"type":"text-delta","text":"xy"}}"#,
            bad,
        ]
        .join("\n")
            + "\n";
        let batches = s.feed(input.as_bytes(), 0.0);
        let lines = wire_lines(&batches);
        assert_eq!(lines.len(), 4);
        let v0: serde_json::Value = serde_json::from_str(&lines[0]).unwrap();
        let v1: serde_json::Value = serde_json::from_str(&lines[1]).unwrap();
        let v2: serde_json::Value = serde_json::from_str(&lines[2]).unwrap();
        assert_eq!(v0["update"]["text"], "abcdefgh");
        assert_eq!(v1["update"]["text"], "ij");
        assert_eq!(v2["sendId"], 2);
        assert_eq!(v2["update"]["text"], "xy");
        assert_eq!(lines[3], bad);
    }

    #[test]
    fn direct_interaction_updates_chunking_independence_and_close() {
        let stream = [
            r#"{"type":"text-delta","text":"안녕 "}"#,
            r#"{"type":"text-delta","text":"세상 🌍"}"#,
            r#"{"type":"tool-call-delta","callId":"sub9","taskUpdate":{"type":"thinking-delta","text":"a"}}"#,
            r#"{"type":"tool-call-delta","callId":"sub9","taskUpdate":{"type":"thinking-delta","text":"b"}}"#,
            r#"{"type":"turn-ended"}"#,
        ]
        .join("\r\n")
            + "\r\n";

        let reference = {
            let mut s = session();
            let mut out = s.feed(stream.as_bytes(), 0.0);
            out.extend(s.eof(100.0));
            collect_wire(&out)
        };
        for step in [1usize, 2, 5, 13, stream.len()] {
            let mut s = session();
            let mut out = Vec::new();
            for chunk in stream.as_bytes().chunks(step) {
                out.extend(s.feed(chunk, 0.0));
            }
            out.extend(s.eof(100.0));
            assert_eq!(collect_wire(&out), reference, "chunk step {step}");
        }

        let mut closed = session();
        let line = "{\"type\":\"text-delta\",\"text\":\"x\"}\n";
        assert!(closed.feed(line.as_bytes(), 10.0).is_empty());
        assert_eq!(closed.next_flush_deadline(), Some(60.0));
        closed.close();
        assert_eq!(closed.next_flush_deadline(), None);
        assert!(closed.flush_tick(100.0).is_empty());
        assert!(closed.eof(100.0).is_empty());
    }
}
