//! provcore — the Rust ingestion core for provider protocol data planes (M5-S1).
//!
//! Byte-exact replication of the TypeScript codex app-server ingestion pipeline:
//! framing/termination (`protocol.ts`), routing classification, opportunistic
//! hot-path validation, and `ProviderTextDeltaCoalescer` accumulation semantics,
//! fused into batched wire events per `crates-scratch/m5-design/SPEC.md`.
//!
//! Pure state machine: no IO, no threads, no wall clock. The daemon kernel drives
//! it with real time; the parity harness drives it with logical time.

mod core;
mod json;

pub use core::{
    Batch, DEFAULT_BATCH_BYTE_CAP, DEFAULT_BATCH_EVENT_CAP, DEFAULT_FLUSH_INTERVAL_MS,
    DEFAULT_MAX_MESSAGE_BYTES, ProvEvent, ProvcoreConfig, ProvcoreSession, TerminationError,
    TerminationTag, TextStream,
};
pub use json::{Json, JsonStr, js_trim_empty, parse as parse_json};
