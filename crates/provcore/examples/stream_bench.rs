//! cargo run --release --manifest-path crates/provcore/Cargo.toml --example stream_bench
use provcore::ProviderMode;
use std::{hint::black_box, time::Instant};

fn main() {
    for width in [128, 8192] {
        let line = format!("{{\"id\":1,\"result\":\"{}\"}}\r\n", "x".repeat(width));
        let input = line.repeat(8 * 1024 * 1024 / line.len());
        for name in ["codex", "claude", "cursor", "acp", "opencode"] {
            let mut times = Vec::new();
            for _ in 0..9 {
                let mut session = match name {
                    "codex" => ProviderMode::codex(Default::default()),
                    "claude" => ProviderMode::claude(Default::default()),
                    "cursor" => ProviderMode::cursor(Default::default()),
                    "acp" => ProviderMode::acp(Default::default()),
                    _ => ProviderMode::opencode(Default::default()),
                };
                let mut events = 0;
                let start = Instant::now();
                for chunk in input.as_bytes().chunks(16384) {
                    for batch in black_box(session.feed(black_box(chunk), 0.0)) {
                        events += batch.events.len();
                    }
                }
                black_box(session.eof(1.0));
                times.push(start.elapsed().as_micros());
                assert_eq!(events, input.len() / line.len());
            }
            times.sort_unstable();
            println!("{name} {width} median {} us", times[times.len() / 2]);
        }
    }
}
