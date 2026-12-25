//! provcore — the Rust ingestion core for provider protocol data planes (M5-S1).
//!
//! Byte-exact replication of the TypeScript codex app-server ingestion pipeline:
//! framing/termination (`protocol.ts`), routing classification, opportunistic
//! hot-path validation, and `ProviderTextDeltaCoalescer` accumulation semantics,
//! fused into batched wire events per `crates-scratch/m5-design/SPEC.md`.
//!
//! Pure state machine: no IO, no threads, no wall clock. The daemon kernel drives
//! it with real time; the parity harness drives it with logical time.

mod acp;
mod claude;
mod core;
mod cursor;
mod json;
mod opencode;

pub use acp::{AcpReducerConfig, AcpReducerSession, DEFAULT_ACP_MAX_CHUNK_UTF16_LEN};
pub use claude::{CLAUDE_MARKER_KEY, ClaudeReducerConfig, ClaudeReducerSession};
pub use core::{
    Batch, CodexSession, DEFAULT_BATCH_BYTE_CAP, DEFAULT_BATCH_EVENT_CAP,
    DEFAULT_FLUSH_INTERVAL_MS, DEFAULT_MAX_MESSAGE_BYTES, ProvEvent, ProvcoreConfig,
    TerminationError, TerminationTag, TextStream,
};
pub use cursor::{CursorReducerConfig, CursorReducerSession};
pub use json::{Json, JsonStr, js_trim_empty, parse as parse_json};
pub use opencode::{OpenCodeReducerConfig, OpenCodeReducerSession};

/// M5 compatibility name for the codex app-server session type.
pub type ProvcoreSession = CodexSession;

/// Provider-specific ingestion state machines behind one daemon wire surface.
/// Codex emits semantic increment events; Claude, ACP, Cursor, and OpenCode2 emit
/// ordered reduced wire bytes. Termination semantics deliberately stay protocol-specific.
pub enum ProviderMode {
    CodexAppServer(CodexSession),
    ClaudeStreamJson(ClaudeReducerSession),
    AcpJsonRpc(AcpReducerSession),
    CursorStreamJson(CursorReducerSession),
    OpenCodeStream(OpenCodeReducerSession),
}

impl ProviderMode {
    pub fn codex(config: ProvcoreConfig) -> Self {
        ProviderMode::CodexAppServer(CodexSession::new(config))
    }

    pub fn claude(config: ClaudeReducerConfig) -> Self {
        ProviderMode::ClaudeStreamJson(ClaudeReducerSession::new(config))
    }

    pub fn acp(config: AcpReducerConfig) -> Self {
        ProviderMode::AcpJsonRpc(AcpReducerSession::new(config))
    }

    pub fn cursor(config: CursorReducerConfig) -> Self {
        ProviderMode::CursorStreamJson(CursorReducerSession::new(config))
    }

    pub fn opencode(config: OpenCodeReducerConfig) -> Self {
        ProviderMode::OpenCodeStream(OpenCodeReducerSession::new(config))
    }

    pub fn feed(&mut self, bytes: &[u8], now_ms: f64) -> Vec<Batch> {
        match self {
            ProviderMode::CodexAppServer(session) => session.feed(bytes, now_ms),
            ProviderMode::ClaudeStreamJson(session) => session.feed(bytes, now_ms),
            ProviderMode::AcpJsonRpc(session) => session.feed(bytes, now_ms),
            ProviderMode::CursorStreamJson(session) => session.feed(bytes, now_ms),
            ProviderMode::OpenCodeStream(session) => session.feed(bytes, now_ms),
        }
    }

    pub fn flush_tick(&mut self, now_ms: f64) -> Vec<Batch> {
        match self {
            ProviderMode::CodexAppServer(session) => {
                session.flush_tick(now_ms).into_iter().collect()
            }
            ProviderMode::ClaudeStreamJson(session) => session.flush_tick(now_ms),
            ProviderMode::AcpJsonRpc(session) => session.flush_tick(now_ms),
            ProviderMode::CursorStreamJson(session) => session.flush_tick(now_ms),
            ProviderMode::OpenCodeStream(session) => session.flush_tick(now_ms),
        }
    }

    pub fn eof(&mut self, now_ms: f64) -> Vec<Batch> {
        match self {
            ProviderMode::CodexAppServer(session) => session.eof(now_ms),
            ProviderMode::ClaudeStreamJson(session) => session.eof(now_ms),
            ProviderMode::AcpJsonRpc(session) => session.eof(now_ms),
            ProviderMode::CursorStreamJson(session) => session.eof(now_ms),
            ProviderMode::OpenCodeStream(session) => session.eof(now_ms),
        }
    }

    pub fn close(&mut self) {
        match self {
            ProviderMode::CodexAppServer(session) => session.close(),
            ProviderMode::ClaudeStreamJson(session) => session.close(),
            ProviderMode::AcpJsonRpc(session) => session.close(),
            ProviderMode::CursorStreamJson(session) => session.close(),
            ProviderMode::OpenCodeStream(session) => session.close(),
        }
    }

    pub fn next_flush_deadline(&self) -> Option<f64> {
        match self {
            ProviderMode::CodexAppServer(session) => session.next_flush_deadline(),
            ProviderMode::ClaudeStreamJson(session) => session.next_flush_deadline(),
            ProviderMode::AcpJsonRpc(session) => session.next_flush_deadline(),
            ProviderMode::CursorStreamJson(session) => session.next_flush_deadline(),
            ProviderMode::OpenCodeStream(session) => session.next_flush_deadline(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn framing_is_invariant_at_every_byte_boundary() {
        fn collect(mut mode: ProviderMode, input: &[u8], split: usize) -> Vec<ProvEvent> {
            let mut out = mode.feed(&input[..split], 0.0);
            out.extend(mode.feed(b"", 0.0));
            out.extend(mode.feed(&input[split..], 0.0));
            out.extend(mode.eof(0.0));
            out.into_iter().flat_map(|batch| batch.events).collect()
        }

        let json = "{\"id\":1,\"result\":\"\u{d55c}\"}\r\n{\"id\":2,\"result\":true}\n{\"id\":3,\"result\":0}";
        let mixed = "one\r\ntwo\rthree\n\r\nfour\r";
        let sse = "data: {\"type\":\"ping\"}\r\n\r\n: msg\r\rdata: tail\r";
        for (make, input) in [
            (
                (|| ProviderMode::codex(Default::default())) as fn() -> ProviderMode,
                json,
            ),
            (
                (|| ProviderMode::acp(Default::default())) as fn() -> ProviderMode,
                json,
            ),
            (
                (|| ProviderMode::claude(Default::default())) as fn() -> ProviderMode,
                mixed,
            ),
            (
                (|| ProviderMode::cursor(Default::default())) as fn() -> ProviderMode,
                mixed,
            ),
            (
                (|| ProviderMode::opencode(Default::default())) as fn() -> ProviderMode,
                sse,
            ),
        ] {
            let expected = collect(make(), input.as_bytes(), 0);
            for split in 1..=input.len() {
                assert_eq!(
                    collect(make(), input.as_bytes(), split),
                    expected,
                    "split at {split}"
                );
            }
        }
    }

    #[test]
    fn provider_mode_dispatches_acp_cursor_and_opencode() {
        let mut acp = ProviderMode::acp(AcpReducerConfig::default());
        let acp_in = concat!(
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"a"}}}}"#,
            "\n",
            r#"{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"b"}}}}"#,
            "\n",
        );
        assert!(acp.feed(acp_in.as_bytes(), 0.0).is_empty());
        assert_eq!(acp.next_flush_deadline(), Some(50.0));
        let acp_out = acp.flush_tick(50.0);
        assert!(!acp_out.is_empty());
        assert!(!acp.eof(60.0).is_empty());

        let mut cursor = ProviderMode::cursor(CursorReducerConfig::default());
        let cur_in = concat!(
            r#"{"type":"delta","sendId":1,"update":{"type":"text-delta","text":"x"}}"#,
            "\n",
            r#"{"type":"delta","sendId":1,"update":{"type":"text-delta","text":"y"}}"#,
            "\n",
        );
        assert!(cursor.feed(cur_in.as_bytes(), 0.0).is_empty());
        assert_eq!(cursor.next_flush_deadline(), Some(50.0));
        assert!(!cursor.eof(10.0).is_empty());

        let mut oc = ProviderMode::opencode(OpenCodeReducerConfig::default());
        let oc_in = concat!(
            "data: ",
            r#"{"id":"e1","created":1,"type":"session.text.delta","data":{"sessionID":"s","assistantMessageID":"m","ordinal":0,"delta":"1"}}"#,
            "\n\n",
            "data: ",
            r#"{"id":"e2","created":2,"type":"session.text.delta","data":{"sessionID":"s","assistantMessageID":"m","ordinal":0,"delta":"2"}}"#,
            "\n\n",
        );
        assert!(oc.feed(oc_in.as_bytes(), 0.0).is_empty());
        assert_eq!(oc.next_flush_deadline(), Some(50.0));
        assert!(!oc.eof(10.0).is_empty());
    }
}
