//! Lightweight NDJSON CLI driver for Node parity tests of `provcore::ProviderMode`.
//!
//! Reads line-delimited JSON commands from stdin and writes one JSON response per command:
//!   {"op":"open","provider":"acp-jsonrpc"|"cursor-stream-json"|"opencode-stream","flushIntervalMs":50,"batchByteCap":262144,"batchEventCap":256,"maxChunkUtf16Len":65536}
//!   {"op":"feed","bytesBase64":"...","nowMs":0}
//!   {"op":"flushTick","nowMs":60}
//!   {"op":"eof","nowMs":100}
//!   {"op":"close"}

use std::io::{self, BufRead, Write};

use provcore::{
    AcpReducerConfig, Batch, CursorReducerConfig, OpenCodeReducerConfig, ProvEvent, ProviderMode,
    TerminationTag,
};
use serde_json::{Value, json};

fn base64_decode(input: &str) -> Result<Vec<u8>, String> {
    let bytes = input.as_bytes();
    if !bytes.len().is_multiple_of(4) {
        return Err("invalid base64 length".to_owned());
    }
    let mut out = Vec::with_capacity((bytes.len() / 4) * 3);
    for chunk in bytes.chunks_exact(4) {
        let mut vals = [0u8; 4];
        let mut pad = 0usize;
        for (idx, &b) in chunk.iter().enumerate() {
            if b == b'=' {
                pad += 1;
                vals[idx] = 0;
            } else {
                vals[idx] = match b {
                    b'A'..=b'Z' => b - b'A',
                    b'a'..=b'z' => b - b'a' + 26,
                    b'0'..=b'9' => b - b'0' + 52,
                    b'+' => 62,
                    b'/' => 63,
                    _ => return Err(format!("invalid base64 byte: {b}")),
                };
            }
        }
        out.push((vals[0] << 2) | (vals[1] >> 4));
        if pad < 2 {
            out.push((vals[1] << 4) | (vals[2] >> 2));
        }
        if pad < 1 {
            out.push((vals[2] << 6) | vals[3]);
        }
    }
    Ok(out)
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0];
        let b1 = *chunk.get(1).unwrap_or(&0);
        let b2 = *chunk.get(2).unwrap_or(&0);
        out.push(TABLE[(b0 >> 2) as usize] as char);
        out.push(TABLE[(((b0 & 0x03) << 4) | (b1 >> 4)) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 & 0x0f) << 2) | (b2 >> 6)) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn encode_batches(batches: Vec<Batch>) -> Value {
    let encoded: Vec<Value> = batches
        .into_iter()
        .map(|batch| {
            let events: Vec<Value> = batch
                .events
                .into_iter()
                .map(|event| match event {
                    ProvEvent::WireBytes { bytes } => json!({
                        "kind": "wireBytes",
                        "bytesBase64": base64_encode(&bytes),
                    }),
                    ProvEvent::Terminated { error } => json!({
                        "kind": "terminated",
                        "tag": match error.tag {
                            TerminationTag::InputStreamEnded => "inputStreamEnded",
                            TerminationTag::TransportError => "transportError",
                            TerminationTag::ParseError => "parseError",
                        },
                        "message": error.message,
                    }),
                    ProvEvent::Raw { line } => json!({ "kind": "raw", "line": line }),
                    ProvEvent::TextInc {
                        stream,
                        turn_id,
                        item_id,
                        index,
                        text,
                        seq,
                    } => json!({
                        "kind": "textInc",
                        "stream": stream.as_str(),
                        "turnId": turn_id,
                        "itemId": item_id,
                        "index": index,
                        "text": text,
                        "seq": seq,
                    }),
                    ProvEvent::OutInc {
                        turn_id,
                        item_id,
                        text,
                    } => json!({
                        "kind": "outInc",
                        "turnId": turn_id,
                        "itemId": item_id,
                        "text": text,
                    }),
                })
                .collect();
            json!({ "events": events })
        })
        .collect();
    Value::Array(encoded)
}

fn main() {
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut out = io::BufWriter::new(stdout.lock());
    let mut session: Option<ProviderMode> = None;

    for line in stdin.lock().lines() {
        let line = line.expect("read stdin line");
        if line.trim().is_empty() {
            continue;
        }
        let cmd: Value = serde_json::from_str(&line).expect("parse command json");
        let op = cmd["op"].as_str().expect("command op");
        let response = match op {
            "open" => {
                let provider = cmd["provider"].as_str().expect("provider");
                let flush_ms = cmd["flushIntervalMs"].as_f64();
                let byte_cap = cmd["batchByteCap"].as_u64().map(|v| v as usize);
                let event_cap = cmd["batchEventCap"].as_u64().map(|v| v as usize);
                session = Some(match provider {
                    "acp-jsonrpc" => {
                        let mut cfg = AcpReducerConfig::default();
                        if let Some(v) = flush_ms {
                            cfg.flush_interval_ms = v;
                        }
                        if let Some(v) = byte_cap {
                            cfg.batch_byte_cap = v;
                        }
                        if let Some(v) = event_cap {
                            cfg.batch_event_cap = v;
                        }
                        if let Some(v) = cmd["maxChunkUtf16Len"].as_u64() {
                            cfg.max_chunk_utf16_len = v as usize;
                        }
                        ProviderMode::acp(cfg)
                    }
                    "cursor-stream-json" => {
                        let mut cfg = CursorReducerConfig::default();
                        if let Some(v) = flush_ms {
                            cfg.flush_interval_ms = v;
                        }
                        if let Some(v) = byte_cap {
                            cfg.batch_byte_cap = v;
                        }
                        if let Some(v) = event_cap {
                            cfg.batch_event_cap = v;
                        }
                        ProviderMode::cursor(cfg)
                    }
                    "opencode-stream" => {
                        let mut cfg = OpenCodeReducerConfig::default();
                        if let Some(v) = flush_ms {
                            cfg.flush_interval_ms = v;
                        }
                        if let Some(v) = byte_cap {
                            cfg.batch_byte_cap = v;
                        }
                        if let Some(v) = event_cap {
                            cfg.batch_event_cap = v;
                        }
                        ProviderMode::opencode(cfg)
                    }
                    other => panic!("unsupported provider: {other}"),
                });
                json!({ "ok": true })
            }
            "feed" => {
                let s = session.as_mut().expect("session open");
                let bytes = base64_decode(cmd["bytesBase64"].as_str().expect("bytesBase64"))
                    .expect("decode base64");
                let now_ms = cmd["nowMs"].as_f64().unwrap_or(0.0);
                let batches = s.feed(&bytes, now_ms);
                json!({
                    "batches": encode_batches(batches),
                    "nextFlushDeadline": s.next_flush_deadline(),
                })
            }
            "flushTick" => {
                let s = session.as_mut().expect("session open");
                let now_ms = cmd["nowMs"].as_f64().unwrap_or(0.0);
                let batches = s.flush_tick(now_ms);
                json!({
                    "batches": encode_batches(batches),
                    "nextFlushDeadline": s.next_flush_deadline(),
                })
            }
            "eof" => {
                let s = session.as_mut().expect("session open");
                let now_ms = cmd["nowMs"].as_f64().unwrap_or(0.0);
                let batches = s.eof(now_ms);
                json!({
                    "batches": encode_batches(batches),
                    "nextFlushDeadline": s.next_flush_deadline(),
                })
            }
            "close" => {
                if let Some(s) = session.as_mut() {
                    s.close();
                }
                json!({ "ok": true })
            }
            other => panic!("unknown op: {other}"),
        };
        writeln!(out, "{response}").expect("write response");
        out.flush().expect("flush stdout");
    }
}
