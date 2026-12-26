//! Provider ingestion core: byte-exact replication of the TypeScript pipeline's
//! data plane — `protocol.ts` framing/routing/termination, opportunistic hot-path
//! validation, `ProviderTextDeltaCoalescer` accumulation semantics, and fused batch
//! assembly per `crates-scratch/m5-design/SPEC.md` §4-5.
//!
//! The core is a pure state machine: bytes and logical time in, batches out. No IO,
//! no threads, no wall clock — the daemon kernel and the parity harness drive it.

use crate::json::{Json, js_trim_empty, parse};

pub const DEFAULT_MAX_MESSAGE_BYTES: u64 = 128 * 1024 * 1024;
pub const DEFAULT_FLUSH_INTERVAL_MS: f64 = 50.0;
pub const DEFAULT_BATCH_BYTE_CAP: usize = 256 * 1024;
pub const DEFAULT_BATCH_EVENT_CAP: usize = 256;

#[derive(Debug, Clone)]
pub struct ProvcoreConfig {
    pub flush_interval_ms: f64,
    pub max_message_bytes: u64,
    pub batch_byte_cap: usize,
    pub batch_event_cap: usize,
}

impl Default for ProvcoreConfig {
    fn default() -> Self {
        ProvcoreConfig {
            flush_interval_ms: DEFAULT_FLUSH_INTERVAL_MS,
            max_message_bytes: DEFAULT_MAX_MESSAGE_BYTES,
            batch_byte_cap: DEFAULT_BATCH_BYTE_CAP,
            batch_event_cap: DEFAULT_BATCH_EVENT_CAP,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TextStream {
    Agent,
    Plan,
    ReasoningSummary,
    ReasoningContent,
}

impl TextStream {
    pub fn as_str(self) -> &'static str {
        match self {
            TextStream::Agent => "agent",
            TextStream::Plan => "plan",
            TextStream::ReasoningSummary => "reasoningSummary",
            TextStream::ReasoningContent => "reasoningContent",
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum ProvEvent {
    /// Passthrough frame: the exact line text the TypeScript pipeline would have
    /// processed (post `\r`-strip, WHATWG-decoded). Never re-serialized.
    Raw { line: String },
    /// Incremental text delta for one coalescer key. `seq` is the per-key increment
    /// counter (1-based) so a consumer can detect loss.
    TextInc {
        stream: TextStream,
        turn_id: String,
        item_id: String,
        index: Option<i64>,
        text: String,
        seq: u64,
    },
    /// Merged consecutive command-output delta.
    OutInc {
        turn_id: String,
        item_id: String,
        text: String,
    },
    /// Ordered reduced provider-wire bytes (Claude stream-json reduction mode).
    /// Consumers concatenate these byte strings verbatim; chunk boundaries carry
    /// no meaning and may split UTF-8 or JSON lines.
    WireBytes { bytes: Vec<u8> },
    /// Terminal session event: the last event the session ever emits.
    Terminated { error: TerminationError },
}

#[derive(Debug, Clone, PartialEq)]
pub struct TerminationError {
    pub tag: TerminationTag,
    /// `read-input-stream` for transport/parse failures, absent for clean EOF.
    pub operation: Option<&'static str>,
    pub message: String,
    /// route-wire-message diagnostics, mirroring `CodexAppServerProtocolParseError`.
    pub payload_kind: Option<&'static str>,
    pub present_fields: Option<Vec<&'static str>>,
    pub method: Option<String>,
    pub request_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TerminationTag {
    /// `CodexAppServerInputStreamEndedError` — EOF after the trailing line was processed.
    InputStreamEnded,
    /// `CodexAppServerTransportError` — message byte cap exceeded.
    TransportError,
    /// `CodexAppServerProtocolParseError` — malformed JSON or unroutable frame.
    ParseError,
}

#[derive(Debug, Clone, Default)]
pub struct Batch {
    pub events: Vec<ProvEvent>,
}

impl Batch {
    pub fn is_empty(&self) -> bool {
        self.events.is_empty()
    }
}

/// Only a line spanning input chunks needs an owned buffer.
pub(crate) fn complete_line<'a>(
    pending: &mut Vec<u8>,
    fragment: &'a [u8],
) -> std::borrow::Cow<'a, [u8]> {
    if pending.is_empty() {
        return std::borrow::Cow::Borrowed(fragment);
    }
    pending.extend_from_slice(fragment);
    std::borrow::Cow::Owned(std::mem::take(pending))
}

/// Node readline emits CR immediately and absorbs one following LF, even across reads.
pub(crate) fn feed_readline(
    mut input: &[u8],
    pending: &mut Vec<u8>,
    skip_lf: &mut bool,
    mut emit: impl FnMut(&[u8]),
) {
    while !input.is_empty() {
        if std::mem::take(skip_lf) && input[0] == b'\n' {
            input = &input[1..];
        }
        let Some(end) = memchr::memchr2(b'\r', b'\n', input) else {
            pending.extend_from_slice(input);
            return;
        };
        emit(&complete_line(pending, &input[..end]));
        *skip_lf = input[end] == b'\r';
        input = &input[end + 1..];
    }
}

/// Ordered byte-stream accumulator shared by wire-reducing provider sessions.
/// Packs output segments into capped `WireBytes` batches without dropping bytes.
#[derive(Default)]
pub(crate) struct WireOut {
    segments: Vec<Vec<u8>>,
}

impl WireOut {
    pub(crate) fn push_line(&mut self, line: &[u8]) {
        let mut bytes = Vec::with_capacity(line.len() + 1);
        bytes.extend_from_slice(line);
        bytes.push(b'\n');
        self.segments.push(bytes);
    }

    pub(crate) fn push_raw(&mut self, raw: &[u8]) {
        if !raw.is_empty() {
            self.segments.push(raw.to_vec());
        }
    }

    pub(crate) fn finish(self, batch_byte_cap: usize, batch_event_cap: usize) -> Vec<Batch> {
        let byte_cap = batch_byte_cap.max(1);
        let event_cap = batch_event_cap.max(1);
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
                if offset == 0 && segment.len() <= remaining {
                    batch_bytes += segment.len();
                    events.push(ProvEvent::WireBytes { bytes: segment });
                    break;
                }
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

// ---------------------------------------------------------------------------
// Framing state machine (protocol.ts:454-530 replicated in byte space)
// ---------------------------------------------------------------------------
//
// UTF-8 is self-synchronizing and 0x0A never appears inside a multi-byte sequence,
// so LF-splitting raw bytes is equivalent to the TypeScript decode-then-split.
// Per-line WHATWG-lossy decode is identical to streaming decode for the same reason
// (a split sequence always completes inside its line, or at EOF). Byte-cap counting
// uses the *decoded* byte length exactly like `Buffer.byteLength(fragment)`; since
// replacement expansion only ever grows the count, aborting when the raw line bytes
// exceed the cap is a correct early termination — the exact decoded check runs when
// the line completes. Both termination points are observably equivalent because a
// terminated line is never processed either way.

struct TextAccum {
    pending: String,
    seq: u64,
    dirty: bool,
}

struct OutAccum {
    turn_id: String,
    item_id: String,
    text: String,
}

enum SessionState {
    Running,
    Terminated,
}

pub struct CodexSession {
    config: ProvcoreConfig,
    // framing
    line_bytes: Vec<u8>,
    // coalescing: insertion-ordered by first append, keys never removed
    // (the daemon is completion-agnostic — see SPEC §5.4.5)
    text_keys: Vec<(TextStream, String, String, Option<i64>)>,
    text_index: std::collections::HashMap<(u8, String, String, Option<i64>), usize>,
    text_accums: Vec<TextAccum>,
    out_pending: Vec<OutAccum>,
    flush_deadline: Option<f64>,
    state: SessionState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Route {
    Request,
    Notification,
    Response,
    Unroutable,
}

impl CodexSession {
    pub fn new(config: ProvcoreConfig) -> Self {
        CodexSession {
            config,
            line_bytes: Vec::new(),
            text_keys: Vec::new(),
            text_index: std::collections::HashMap::new(),
            text_accums: Vec::new(),
            out_pending: Vec::new(),
            flush_deadline: None,
            state: SessionState::Running,
        }
    }

    /// When the armed flush timer expires, in ms — the daemon kernel's timer source.
    pub fn next_flush_deadline(&self) -> Option<f64> {
        self.flush_deadline
    }

    /// Feed stdout bytes. `now_ms` arms the flush timer exactly like the production
    /// coalescer's append-time scheduling. Returns any batches completed by this input.
    pub fn feed(&mut self, bytes: &[u8], now_ms: f64) -> Vec<Batch> {
        let mut out = Vec::new();
        if matches!(self.state, SessionState::Terminated) {
            return out;
        }
        let mut start = 0usize;
        while start < bytes.len() {
            let window = &bytes[start..];
            let newline = memchr::memchr(b'\n', window);
            let fragment = match newline {
                Some(pos) => &window[..pos],
                None => window,
            };
            // Byte-cap accounting mirrors protocol.ts: the cap counts the decoded
            // line byte length. Because lossy replacement never shrinks the byte
            // count, exceeding the cap in raw bytes guarantees termination.
            let projected = self.line_bytes.len() as u64 + fragment.len() as u64;
            if newline.is_none() {
                if projected > self.config.max_message_bytes {
                    self.terminate_transport(&mut out);
                } else {
                    self.line_bytes.extend_from_slice(fragment);
                }
                break;
            }
            if projected > self.config.max_message_bytes {
                self.terminate_transport(&mut out);
                break;
            }
            let line_raw = complete_line(&mut self.line_bytes, fragment);
            self.process_line_bytes(&line_raw, now_ms, &mut out);
            if matches!(self.state, SessionState::Terminated) {
                break;
            }
            start += fragment.len() + 1;
        }
        out
    }

    fn terminate_transport(&mut self, out: &mut Vec<Batch>) {
        self.state = SessionState::Terminated;
        let max = self.config.max_message_bytes;
        self.emit_terminal(
            out,
            TerminationError {
                tag: TerminationTag::TransportError,
                operation: Some("read-input-stream"),
                message: "Codex App Server transport operation 'read-input-stream' failed."
                    .to_owned(),
                payload_kind: None,
                present_fields: None,
                method: None,
                request_id: None,
            },
        );
        let _ = max;
    }

    /// Timer expiry handling. Returns a batch when increments were due.
    pub fn flush_tick(&mut self, now_ms: f64) -> Option<Batch> {
        if matches!(self.state, SessionState::Terminated) {
            return None;
        }
        let due = self
            .flush_deadline
            .is_some_and(|deadline| deadline <= now_ms);
        if !due {
            return None;
        }
        self.flush_deadline = None;
        let events = self.drain_increments();
        if events.is_empty() {
            return None;
        }
        Some(Batch { events })
    }

    /// stdout EOF: the trailing remainder is processed as a final line first,
    /// then the session terminates with the input-stream-ended error.
    pub fn eof(&mut self, now_ms: f64) -> Vec<Batch> {
        let mut out = Vec::new();
        if matches!(self.state, SessionState::Terminated) {
            return out;
        }
        if !self.line_bytes.is_empty() {
            let line_raw = std::mem::take(&mut self.line_bytes);
            // EOF trailing remainder is processed WITHOUT the `\r` strip — the
            // production EOF path joins remainder fragments with no `replace(/\r$/)`.
            self.process_line_bytes_inner(&line_raw, false, now_ms, &mut out);
        }
        if matches!(self.state, SessionState::Running) {
            self.state = SessionState::Terminated;
            self.emit_terminal(
                &mut out,
                TerminationError {
                    tag: TerminationTag::InputStreamEnded,
                    operation: None,
                    message: "Codex App Server input stream ended.".to_owned(),
                    payload_kind: None,
                    present_fields: None,
                    method: None,
                    request_id: None,
                },
            );
        }
        out
    }

    /// Abandon the session (provClose): flush nothing, emit nothing further.
    pub fn close(&mut self) {
        self.state = SessionState::Terminated;
    }

    /// Emit the terminal batch: pending increments first (flush-before-forward
    /// ordering), the terminated event last — one final batch.
    fn emit_terminal(&mut self, out: &mut Vec<Batch>, error: TerminationError) {
        let mut events = self.drain_increments();
        events.push(ProvEvent::Terminated { error });
        out.push(Batch { events });
    }

    fn process_line_bytes(&mut self, line_raw: &[u8], now_ms: f64, out: &mut Vec<Batch>) {
        self.process_line_bytes_inner(line_raw, true, now_ms, out);
    }

    fn process_line_bytes_inner(
        &mut self,
        line_raw: &[u8],
        strip_cr: bool,
        now_ms: f64,
        out: &mut Vec<Batch>,
    ) {
        // WHATWG-lossy decode; equivalent to the streaming decoder output per line.
        let decoded = String::from_utf8_lossy(line_raw);
        let decoded_len = decoded.len() as u64;
        if decoded_len > self.config.max_message_bytes {
            self.terminate_transport(out);
            return;
        }
        let line = if strip_cr {
            decoded.strip_suffix('\r').unwrap_or(&decoded).to_owned()
        } else {
            decoded.into_owned()
        };
        self.process_line(&line, now_ms, out);
    }

    fn process_line(&mut self, line: &str, now_ms: f64, out: &mut Vec<Batch>) {
        if js_trim_empty(line) {
            return;
        }
        let Ok(value) = parse(line) else {
            self.state = SessionState::Terminated;
            self.emit_terminal(
                out,
                TerminationError {
                    tag: TerminationTag::ParseError,
                    operation: Some("decode-wire-message"),
                    message: "Codex App Server protocol operation 'decode-wire-message' failed."
                        .to_owned(),
                    payload_kind: None,
                    present_fields: None,
                    method: None,
                    request_id: None,
                },
            );
            return;
        };
        match classify(&value) {
            Route::Unroutable => {
                let error = unroutable_error(&value);
                self.state = SessionState::Terminated;
                self.emit_terminal(out, error);
            }
            route => {
                // Hot-path opportunistic validation happens only for notifications.
                if route == Route::Notification
                    && let Some(delta) = validate_hot_delta(&value)
                {
                    self.accumulate_delta(delta, now_ms);
                    // Cap-driven early flush: increments too large to hold.
                    if self.increments_oversized() {
                        let events = self.drain_increments();
                        if !events.is_empty() {
                            out.push(Batch { events });
                        }
                        self.flush_deadline = None;
                    }
                    return;
                }
                // Raw passthrough: flush-before-forward, then the frame, ship now.
                // The drain empties every pending increment, so the armed deadline —
                // if any — can only fire into an empty flush later; keep it (harmless)
                // or clear it here. Clearing keeps the timer surface minimal.
                let mut events = self.drain_increments();
                if !self.any_dirty() {
                    self.flush_deadline = None;
                }
                events.push(ProvEvent::Raw {
                    line: line.to_owned(),
                });
                out.push(Batch { events });
            }
        }
    }

    fn any_dirty(&self) -> bool {
        self.text_accums.iter().any(|accum| accum.dirty) || !self.out_pending.is_empty()
    }

    fn increments_oversized(&self) -> bool {
        let bytes: usize = self
            .text_accums
            .iter()
            .filter(|accum| accum.dirty)
            .map(|accum| accum.pending.len())
            .sum::<usize>()
            + self
                .out_pending
                .iter()
                .map(|out| out.text.len())
                .sum::<usize>();
        bytes >= self.config.batch_byte_cap || {
            let count =
                self.text_accums.iter().filter(|a| a.dirty).count() + self.out_pending.len();
            count >= self.config.batch_event_cap
        }
    }

    /// Drain pending increments in emission order: output increments in arrival
    /// order first, then text increments in key insertion order (see QUIRKS.md —
    /// cross-type ordering is not semantic in production; this is a deterministic
    /// deterministic fusion rule).
    fn drain_increments(&mut self) -> Vec<ProvEvent> {
        let mut events = Vec::new();
        for out in self.out_pending.drain(..) {
            events.push(ProvEvent::OutInc {
                turn_id: out.turn_id,
                item_id: out.item_id,
                text: out.text,
            });
        }
        for (index, accum) in self.text_accums.iter_mut().enumerate() {
            if !accum.dirty {
                continue;
            }
            let (stream, turn_id, item_id, key_index) = &self.text_keys[index];
            accum.seq += 1;
            events.push(ProvEvent::TextInc {
                stream: *stream,
                turn_id: turn_id.clone(),
                item_id: item_id.clone(),
                index: *key_index,
                text: std::mem::take(&mut accum.pending),
                seq: accum.seq,
            });
            accum.dirty = false;
        }
        events
    }

    fn accumulate_delta(&mut self, delta: HotDelta, now_ms: f64) {
        match delta {
            HotDelta::Text {
                stream,
                turn_id,
                item_id,
                index,
                delta,
            } => {
                // Empty deltas are a no-op: no key creation, no scheduling — the exact
                // production coalescer `append` early-return.
                if delta.is_empty() {
                    return;
                }
                let tag = match stream {
                    TextStream::Agent => 0u8,
                    TextStream::Plan => 1,
                    TextStream::ReasoningSummary => 2,
                    TextStream::ReasoningContent => 3,
                };
                let lookup = (tag, turn_id.clone(), item_id.clone(), index);
                let position = match self.text_index.get(&lookup) {
                    Some(position) => *position,
                    None => {
                        let position = self.text_keys.len();
                        self.text_keys.push((stream, turn_id, item_id, index));
                        self.text_accums.push(TextAccum {
                            pending: String::new(),
                            seq: 0,
                            dirty: false,
                        });
                        self.text_index.insert(lookup, position);
                        position
                    }
                };
                let accum = &mut self.text_accums[position];
                accum.pending.push_str(&delta);
                accum.dirty = true;
                if self.flush_deadline.is_none() {
                    self.flush_deadline = Some(now_ms + self.config.flush_interval_ms.max(1.0));
                }
            }
            HotDelta::Output {
                turn_id,
                item_id,
                delta,
            } => {
                if let Some(last) = self.out_pending.last_mut()
                    && last.turn_id == turn_id
                    && last.item_id == item_id
                {
                    last.text.push_str(&delta);
                } else {
                    self.out_pending.push(OutAccum {
                        turn_id,
                        item_id,
                        text: delta,
                    });
                }
                if self.flush_deadline.is_none() {
                    self.flush_deadline = Some(now_ms + self.config.flush_interval_ms.max(1.0));
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Classification (protocol.ts routeMessage, exact order)
// ---------------------------------------------------------------------------

fn classify(value: &Json) -> Route {
    if !value.is_object() {
        return Route::Unroutable;
    }
    let method_is_string = value.get("method").and_then(Json::as_str).is_some();
    let has_id = value.has_key("id");
    if method_is_string && has_id {
        let id_valid = matches!(value.get("id"), Some(Json::Number(_)) | Some(Json::Str(_)));
        return if id_valid {
            Route::Request
        } else {
            Route::Unroutable
        };
    }
    if method_is_string && !has_id {
        return Route::Notification;
    }
    // Response envelope: id (number|string) required; error, when present, must be an
    // object with numeric code and string message. Excess keys ignored (open structs).
    if has_id {
        let id_valid = matches!(value.get("id"), Some(Json::Number(_)) | Some(Json::Str(_)));
        if !id_valid {
            return Route::Unroutable;
        }
        if let Some(error) = value.get("error") {
            let valid = error.is_object()
                && matches!(error.get("code"), Some(Json::Number(_)))
                && error.get("message").and_then(Json::as_str).is_some();
            if !valid {
                return Route::Unroutable;
            }
        }
        return Route::Response;
    }
    Route::Unroutable
}

fn unroutable_error(value: &Json) -> TerminationError {
    let payload_kind = Some(value.payload_kind());
    let mut present_fields = None;
    let mut method = None;
    let mut request_id = None;
    if value.is_object() {
        let fields: Vec<&'static str> = ["id", "method", "params", "result", "error"]
            .into_iter()
            .filter(|field| value.has_key(field))
            .collect();
        present_fields = Some(fields);
        if let Some(m) = value.get("method").and_then(Json::as_str) {
            method = Some(m.to_owned());
        }
        if let Some(id) = value.get("id") {
            request_id = match id {
                Json::Str(s) => Some(s.text.to_string()),
                Json::Number(n) => Some(js_number_to_string(*n)),
                _ => None,
            };
        }
    }
    TerminationError {
        tag: TerminationTag::ParseError,
        operation: Some("route-wire-message"),
        message: "Codex App Server protocol operation 'route-wire-message' failed.".to_owned(),
        payload_kind,
        present_fields,
        method,
        request_id,
    }
}

/// JavaScript `String(number)` for the integer cases that occur as JSON-RPC ids.
/// Shortest-round-trip float formatting diverges between Rust and V8 in exponent
/// notation; realistic ids are small integers or strings — see QUIRKS.md.
fn js_number_to_string(n: f64) -> String {
    if n == n.trunc() && n.abs() < 1e21 {
        // integer-valued and below the exponential-notation threshold
        if n == 0.0 {
            return "0".to_owned();
        }
        format!("{n:.0}")
    } else {
        format!("{n}")
    }
}

// ---------------------------------------------------------------------------
// Hot-path opportunistic validation
// ---------------------------------------------------------------------------

pub enum HotDelta {
    Text {
        stream: TextStream,
        turn_id: String,
        item_id: String,
        index: Option<i64>,
        delta: String,
    },
    Output {
        turn_id: String,
        item_id: String,
        delta: String,
    },
}

/// Validate a notification frame against the five hot schemas exactly as the
/// generated Effect schemas would (all keys required, exact primitive types,
/// excess keys ignored, integer indices restricted to `Number.isSafeInteger`).
/// Returns the extraction needed for coalescing. Anything not positively matched
/// falls through to raw passthrough — the daemon never drops a frame.
fn validate_hot_delta(value: &Json) -> Option<HotDelta> {
    // Conservative escape hatch: lone surrogates cannot round-trip through Rust
    // strings, so such frames always pass through verbatim (SPEC §5.3).
    if value.any_lone_surrogate() {
        return None;
    }
    let method = value.get("method")?.as_str()?;
    let params = value.get("params")?;
    if !params.is_object() {
        return None;
    }
    let string_field =
        |key: &str| -> Option<String> { params.get(key)?.as_str().map(str::to_owned) };
    let index_field = |key: &str| -> Option<i64> {
        let n = params.get(key)?.as_number()?;
        // Number.isSafeInteger: integer-valued and |v| < 2^53.
        if n == n.trunc() && n.abs() < 9007199254740992.0 {
            Some(n as i64)
        } else {
            None
        }
    };
    match method {
        "item/agentMessage/delta" => {
            let delta = string_field("delta")?;
            let item_id = string_field("itemId")?;
            let _thread_id = string_field("threadId")?;
            let turn_id = string_field("turnId")?;
            Some(HotDelta::Text {
                stream: TextStream::Agent,
                turn_id,
                item_id,
                index: None,
                delta,
            })
        }
        "item/plan/delta" => {
            let delta = string_field("delta")?;
            let item_id = string_field("itemId")?;
            let _thread_id = string_field("threadId")?;
            let turn_id = string_field("turnId")?;
            Some(HotDelta::Text {
                stream: TextStream::Plan,
                turn_id,
                item_id,
                index: None,
                delta,
            })
        }
        "item/reasoning/summaryTextDelta" => {
            let delta = string_field("delta")?;
            let item_id = string_field("itemId")?;
            let summary_index = index_field("summaryIndex")?;
            let _thread_id = string_field("threadId")?;
            let turn_id = string_field("turnId")?;
            Some(HotDelta::Text {
                stream: TextStream::ReasoningSummary,
                turn_id,
                item_id,
                index: Some(summary_index),
                delta,
            })
        }
        "item/reasoning/textDelta" => {
            let content_index = index_field("contentIndex")?;
            let delta = string_field("delta")?;
            let item_id = string_field("itemId")?;
            let _thread_id = string_field("threadId")?;
            let turn_id = string_field("turnId")?;
            Some(HotDelta::Text {
                stream: TextStream::ReasoningContent,
                turn_id,
                item_id,
                index: Some(content_index),
                delta,
            })
        }
        "item/commandExecution/outputDelta" => {
            let delta = string_field("delta")?;
            let item_id = string_field("itemId")?;
            let _thread_id = string_field("threadId")?;
            let turn_id = string_field("turnId")?;
            Some(HotDelta::Output {
                turn_id,
                item_id,
                delta,
            })
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session() -> CodexSession {
        CodexSession::new(ProvcoreConfig::default())
    }

    fn delta_frame(turn: &str, item: &str, delta: &str) -> String {
        format!(
            r#"{{"method":"item/agentMessage/delta","params":{{"turnId":"{turn}","itemId":"{item}","threadId":"th","delta":"{delta}"}}}}"#
        )
    }

    #[test]
    fn framing_basic_line_split() {
        let mut s = session();
        let frame = format!("{}\n", delta_frame("t1", "i1", "abc"));
        let batches = s.feed(frame.as_bytes(), 0.0);
        assert!(
            batches.is_empty(),
            "delta frames accumulate, no immediate batch"
        );
        let flushed = s.flush_tick(1000.0).expect("timer flush");
        assert_eq!(flushed.events.len(), 1);
        match &flushed.events[0] {
            ProvEvent::TextInc { text, seq, .. } => {
                assert_eq!(text, "abc");
                assert_eq!(*seq, 1);
            }
            other => panic!("expected textInc, got {other:?}"),
        }
    }

    #[test]
    fn flush_before_forward_orders_increments_before_raw() {
        let mut s = session();
        let mut input = format!("{}\n", delta_frame("t1", "i1", "abc"));
        input.push_str("{\"id\":5,\"result\":{}}\n");
        let batches = s.feed(input.as_bytes(), 0.0);
        assert_eq!(batches.len(), 1);
        assert_eq!(batches[0].events.len(), 2);
        assert!(matches!(batches[0].events[0], ProvEvent::TextInc { .. }));
        assert!(matches!(batches[0].events[1], ProvEvent::Raw { .. }));
    }

    #[test]
    fn empty_delta_is_noop() {
        let mut s = session();
        let frame = format!("{}\n", delta_frame("t1", "i1", ""));
        let batches = s.feed(frame.as_bytes(), 0.0);
        assert!(batches.is_empty());
        assert!(s.flush_tick(1000.0).is_none());
    }

    #[test]
    fn invalid_delta_passes_through_raw() {
        let mut s = session();
        // missing threadId → schema invalid → passthrough
        let frame = "{\"method\":\"item/agentMessage/delta\",\"params\":{\"turnId\":\"t\",\"itemId\":\"i\",\"delta\":\"x\"}}\n";
        let batches = s.feed(frame.as_bytes(), 0.0);
        assert_eq!(batches.len(), 1);
        assert!(matches!(batches[0].events[0], ProvEvent::Raw { .. }));
    }

    #[test]
    fn malformed_json_terminates_with_parse_error() {
        let mut s = session();
        let batches = s.feed(b"{not json}\n", 0.0);
        assert_eq!(batches.len(), 1);
        let last = batches[0].events.last().unwrap();
        match last {
            ProvEvent::Terminated { error } => {
                assert_eq!(error.tag, TerminationTag::ParseError);
                assert_eq!(error.operation, Some("decode-wire-message"));
            }
            other => panic!("expected terminated, got {other:?}"),
        }
        // input after termination is ignored
        assert!(s.feed(b"{\"id\":1}\n", 0.0).is_empty());
    }

    #[test]
    fn unroutable_frame_terminates() {
        let mut s = session();
        let batches = s.feed(b"{\"method\":\"x\",\"id\":null}\n", 0.0);
        let last = batches[0].events.last().unwrap();
        match last {
            ProvEvent::Terminated { error } => {
                assert_eq!(error.tag, TerminationTag::ParseError);
                assert_eq!(error.operation, Some("route-wire-message"));
                assert_eq!(error.method.as_deref(), Some("x"));
                assert_eq!(
                    error.present_fields.as_ref().unwrap(),
                    &vec!["id", "method"]
                );
            }
            other => panic!("expected terminated, got {other:?}"),
        }
    }

    #[test]
    fn eof_trailing_line_processed_before_termination() {
        let mut s = session();
        s.feed(b"", 0.0);
        let batches = s.eof(0.0);
        let last = batches.last().unwrap().events.last().unwrap();
        assert!(matches!(
            last,
            ProvEvent::Terminated {
                error: TerminationError {
                    tag: TerminationTag::InputStreamEnded,
                    ..
                }
            }
        ));

        let mut s2 = session();
        s2.feed(b"{\"id\":1,\"result\":{}}", 0.0); // no newline
        let batches = s2.eof(0.0);
        assert_eq!(batches.len(), 2);
        assert!(matches!(batches[0].events[0], ProvEvent::Raw { .. }));
    }

    #[test]
    fn eof_trailing_line_keeps_carriage_return_but_parses() {
        let mut s = session();
        // trailing "\r" is NOT stripped at EOF; JSON.parse tolerates it as whitespace.
        s.feed(b"{\"id\":1}\r", 0.0);
        let batches = s.eof(0.0);
        assert!(matches!(batches[0].events[0], ProvEvent::Raw { .. }));
        match &batches[0].events[0] {
            ProvEvent::Raw { line } => assert_eq!(line, "{\"id\":1}\r"),
            _ => unreachable!(),
        }
    }

    #[test]
    fn newline_terminated_line_strips_one_cr() {
        let mut s = session();
        let batches = s.feed(b"{\"id\":1}\r\r\n", 0.0);
        match &batches[0].events[0] {
            ProvEvent::Raw { line } => assert_eq!(line, "{\"id\":1}\r"),
            other => panic!("expected raw, got {other:?}"),
        }
    }

    #[test]
    fn whitespace_lines_skipped() {
        let mut s = session();
        assert!(s.feed(b"   \n\t\n\r\n", 0.0).is_empty());
        // U+FEFF is JS whitespace: skipped
        assert!(s.feed("\u{FEFF}\n".as_bytes(), 0.0).is_empty());
        // U+0085 is NOT JS whitespace: parse error termination
        let batches = s.feed("\u{0085}\n".as_bytes(), 0.0);
        assert!(matches!(
            batches[0].events.last().unwrap(),
            ProvEvent::Terminated { .. }
        ));
    }

    #[test]
    fn byte_cap_terminates() {
        let mut s = CodexSession::new(ProvcoreConfig {
            max_message_bytes: 16,
            ..ProvcoreConfig::default()
        });
        let batches = s.feed(b"{\"id\":12345678901234567890}\n", 0.0);
        assert!(matches!(
            batches[0].events.last().unwrap(),
            ProvEvent::Terminated {
                error: TerminationError {
                    tag: TerminationTag::TransportError,
                    ..
                }
            }
        ));
    }

    #[test]
    fn chunking_independence() {
        let mut stream = Vec::new();
        stream.extend_from_slice(format!("{}\n", delta_frame("t", "i", "hello")).as_bytes());
        stream.extend_from_slice(b"{\"id\":1,\"result\":{}}\n");
        stream.extend_from_slice(format!("{}\n", delta_frame("t", "i", "world")).as_bytes());
        let reference = {
            let mut s = session();
            let mut all = s.feed(&stream, 0.0);
            if let Some(b) = s.flush_tick(100.0) {
                all.push(b);
            }
            all.extend(s.eof(0.0));
            format!("{all:?}")
        };
        for chunk_size in [1usize, 2, 3, 7, stream.len()] {
            let mut s = session();
            let mut all = Vec::new();
            for chunk in stream.chunks(chunk_size) {
                all.extend(s.feed(chunk, 0.0));
            }
            if let Some(b) = s.flush_tick(100.0) {
                all.push(b);
            }
            all.extend(s.eof(0.0));
            assert_eq!(format!("{all:?}"), reference, "chunk size {chunk_size}");
        }
    }

    #[test]
    fn output_merging_consecutive_only() {
        let mut s = session();
        let out = |turn: &str, item: &str, delta: &str| {
            format!(
                r#"{{"method":"item/commandExecution/outputDelta","params":{{"turnId":"{turn}","itemId":"{item}","threadId":"th","delta":"{delta}"}}}}"#
            )
        };
        let mut input = String::new();
        input.push_str(&format!("{}\n", out("t", "a", "1")));
        input.push_str(&format!("{}\n", out("t", "a", "2")));
        input.push_str(&format!("{}\n", out("t", "b", "x")));
        input.push_str(&format!("{}\n", out("t", "a", "3")));
        s.feed(input.as_bytes(), 0.0);
        let batch = s.flush_tick(100.0).expect("flush");
        let texts: Vec<&str> = batch
            .events
            .iter()
            .map(|e| match e {
                ProvEvent::OutInc { text, .. } => text.as_str(),
                _ => panic!(),
            })
            .collect();
        assert_eq!(
            texts,
            vec!["12", "x", "3"],
            "consecutive same-key merge only"
        );
    }

    #[test]
    fn insertion_order_preserved_in_flush() {
        let mut s = session();
        let mut input = String::new();
        input.push_str(&format!("{}\n", delta_frame("t", "a", "1")));
        input.push_str(&format!("{}\n", delta_frame("t", "b", "2")));
        input.push_str(&format!("{}\n", delta_frame("t", "a", "3")));
        s.feed(input.as_bytes(), 0.0);
        let batch = s.flush_tick(100.0).expect("flush");
        let order: Vec<(String, String)> = batch
            .events
            .iter()
            .map(|e| match e {
                ProvEvent::TextInc { item_id, text, .. } => (item_id.clone(), text.clone()),
                _ => panic!(),
            })
            .collect();
        assert_eq!(
            order,
            vec![
                ("a".to_owned(), "13".to_owned()),
                ("b".to_owned(), "2".to_owned())
            ]
        );
    }

    #[test]
    fn timer_arms_on_first_append_only() {
        let mut s = session();
        s.feed(
            format!("{}\n", delta_frame("t", "a", "1")).as_bytes(),
            100.0,
        );
        assert_eq!(s.next_flush_deadline(), Some(150.0));
        // second append does not move the deadline
        s.feed(
            format!("{}\n", delta_frame("t", "a", "2")).as_bytes(),
            120.0,
        );
        assert_eq!(s.next_flush_deadline(), Some(150.0));
        // not due yet
        assert!(s.flush_tick(149.0).is_none());
        assert!(s.flush_tick(150.0).is_some());
        assert_eq!(s.next_flush_deadline(), None);
    }
}
