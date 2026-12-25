//! provcore — the Rust ingestion core for provider protocol data planes (M5-S1).
//!
//! Byte-exact replication of the TypeScript codex app-server ingestion pipeline:
//! framing/termination (`protocol.ts`), routing classification, opportunistic
//! hot-path validation, and `ProviderTextDeltaCoalescer` accumulation semantics,
//! fused into batched wire events per `crates-scratch/m5-design/SPEC.md`.
//!
//! Pure state machine: no IO, no threads, no wall clock. The daemon kernel drives
//! it with real time; the parity harness drives it with logical time.

mod claude;
mod core;
mod json;

pub use claude::{CLAUDE_MARKER_KEY, ClaudeReducerConfig, ClaudeReducerSession};
pub use core::{
    Batch, CodexSession, DEFAULT_BATCH_BYTE_CAP, DEFAULT_BATCH_EVENT_CAP,
    DEFAULT_FLUSH_INTERVAL_MS, DEFAULT_MAX_MESSAGE_BYTES, ProvEvent, ProvcoreConfig,
    TerminationError, TerminationTag, TextStream,
};
pub use json::{Json, JsonStr, js_trim_empty, parse as parse_json};

/// M5 compatibility name for the codex app-server session type.
pub type ProvcoreSession = CodexSession;

/// Provider-specific ingestion state machines behind one daemon wire surface.
/// Codex emits semantic increment events; Claude emits ordered reduced wire bytes.
/// Termination semantics deliberately stay protocol-specific.
pub enum ProviderMode {
    CodexAppServer(CodexSession),
    ClaudeStreamJson(ClaudeReducerSession),
}

impl ProviderMode {
    pub fn codex(config: ProvcoreConfig) -> Self {
        ProviderMode::CodexAppServer(CodexSession::new(config))
    }

    pub fn claude(config: ClaudeReducerConfig) -> Self {
        ProviderMode::ClaudeStreamJson(ClaudeReducerSession::new(config))
    }

    pub fn feed(&mut self, bytes: &[u8], now_ms: f64) -> Vec<Batch> {
        match self {
            ProviderMode::CodexAppServer(session) => session.feed(bytes, now_ms),
            ProviderMode::ClaudeStreamJson(session) => session.feed(bytes, now_ms),
        }
    }

    pub fn flush_tick(&mut self, now_ms: f64) -> Vec<Batch> {
        match self {
            ProviderMode::CodexAppServer(session) => {
                session.flush_tick(now_ms).into_iter().collect()
            }
            ProviderMode::ClaudeStreamJson(session) => session.flush_tick(now_ms),
        }
    }

    pub fn eof(&mut self, now_ms: f64) -> Vec<Batch> {
        match self {
            ProviderMode::CodexAppServer(session) => session.eof(now_ms),
            ProviderMode::ClaudeStreamJson(session) => session.eof(now_ms),
        }
    }

    pub fn close(&mut self) {
        match self {
            ProviderMode::CodexAppServer(session) => session.close(),
            ProviderMode::ClaudeStreamJson(session) => session.close(),
        }
    }

    pub fn next_flush_deadline(&self) -> Option<f64> {
        match self {
            ProviderMode::CodexAppServer(session) => session.next_flush_deadline(),
            ProviderMode::ClaudeStreamJson(session) => session.next_flush_deadline(),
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
        type Case = (fn() -> ProviderMode, &'static str);
        let cases: [Case; 2] = [
            (|| ProviderMode::codex(Default::default()), json),
            (|| ProviderMode::claude(Default::default()), mixed),
        ];
        for (make, input) in cases {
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
}
