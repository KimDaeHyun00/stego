//! Test fixture child for the kernel process plane. Not part of the product:
//! a small deterministic CLI exercising stdin echo, stream-json emission, EOF
//! edge cases, stderr output, long-running sleeps, and process-tree spawning
//! for the orphan-cleanup proof. Integration tests drive it through the real
//! stego-poold daemon wire.

use std::io::{BufRead, Read, Write};

fn stdout_lock() -> std::io::StdoutLock<'static> {
    // SAFETY-free convenience: stdout is process-global and the fixture is
    // single-threaded apart from deliberate sleeps.
    Box::leak(Box::new(std::io::stdout())).lock()
}

fn delta_line(index: u64, payload: &str) -> String {
    // Exact positive-match hot delta shape per the provcore reducer contract:
    // root stream_event, no parent_tool_use_id, content_block_delta text_delta.
    serde_json::json!({
        "type": "stream_event",
        "session_id": "fixture",
        "event": {
            "type": "content_block_delta",
            "index": 0,
            "delta": {
                "type": "text_delta",
                "text": format!("{payload}-{index}"),
            }
        }
    })
    .to_string()
}

fn emit_delta_lines(out: &mut impl Write, count: u64, payload: &str) {
    for index in 0..count {
        writeln!(out, "{}", delta_line(index, payload)).expect("write delta");
    }
}

fn codex_notification(method: &str, extra_params: &str) -> String {
    format!(
        "{{\"method\":\"{method}\",\"params\":{{\"threadId\":\"th\",\"turnId\":\"t1\"{extra_params}}}}}"
    )
}

/// Deterministic codex app-server stream: raw lifecycle frames bracket exactly
/// `count` rounds of agent text deltas plus command output deltas, with one raw
/// token-usage notification every eighth round. Semantic-mode reducers turn the
/// deltas into textInc/outInc increments and forward the rest verbatim.
fn emit_codex_stream(out: &mut impl Write, count: u64) {
    writeln!(
        out,
        "{}",
        codex_notification(
            "turn/started",
            ",\"turn\":{\"id\":\"t1\",\"status\":\"inProgress\"}"
        )
    )
    .expect("write turn/started");
    for index in 0..count {
        let delta = format!("agent-{index:04}-{}", "a".repeat(180));
        writeln!(
            out,
            "{}",
            codex_notification(
                "item/agentMessage/delta",
                &format!(",\"itemId\":\"msg-1\",\"delta\":\"{delta}\""),
            )
        )
        .expect("write agent delta");
        let output = format!("out-{index:04}-{}", "o".repeat(90));
        writeln!(
            out,
            "{}",
            codex_notification(
                "item/commandExecution/outputDelta",
                &format!(",\"itemId\":\"cmd-1\",\"delta\":\"{output}\""),
            )
        )
        .expect("write output delta");
        if index % 8 == 3 {
            writeln!(
                out,
                "{}",
                codex_notification(
                    "thread/tokenUsage/updated",
                    ",\"tokenUsage\":{\"total\":{\"totalTokens\":1}}"
                )
            )
            .expect("write token usage");
        }
    }
    writeln!(
        out,
        "{}",
        codex_notification(
            "turn/completed",
            ",\"turn\":{\"id\":\"t1\",\"status\":\"completed\"}"
        )
    )
    .expect("write turn/completed");
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mode = args.get(1).map(String::as_str).unwrap_or("echo");
    match mode {
        // Echo every stdin line back to stdout verbatim, flushing per line.
        // Exits 0 on stdin EOF.
        "echo" => {
            let stdin = std::io::stdin();
            let mut out = stdout_lock();
            for line in stdin.lock().lines() {
                let Ok(line) = line else { break };
                writeln!(out, "{line}").expect("echo write");
                out.flush().expect("echo flush");
            }
        }
        // Emit `count` reducible text-delta stream-json lines, then exit 0.
        "emit-stream" => {
            let count: u64 = args
                .get(2)
                .map(|v| v.parse().expect("count"))
                .unwrap_or(100);
            let payload = "x".repeat(200);
            let mut out = stdout_lock();
            emit_delta_lines(&mut out, count, &payload);
            out.flush().expect("flush");
        }
        // Emit one boundary frame and several deltas, then end with a FINAL
        // PARTIAL LINE (no trailing newline): exercises the reducer EOF drain.
        "emit-eof-tail" => {
            let mut out = stdout_lock();
            writeln!(
                out,
                "{{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"fixture\"}}"
            )
            .expect("write init");
            let payload = "tail".repeat(40);
            for index in 0..4 {
                writeln!(out, "{}", delta_line(index, &payload)).expect("write delta");
            }
            // Final partial line: a text delta whose reducer increment must be
            // drained at EOF even though no line terminator ever arrives.
            write!(out, "{}", delta_line(5, "alpha-omega")).expect("write tail");
            out.flush().expect("flush");
        }
        // Emit one init line then sleep forever (until killed).
        "sleep" => {
            let mut out = stdout_lock();
            writeln!(
                out,
                "{{\"type\":\"system\",\"subtype\":\"init\",\"session_id\":\"fixture\"}}"
            )
            .expect("write init");
            out.flush().expect("flush");
            loop {
                std::thread::sleep(std::time::Duration::from_secs(3600));
            }
        }
        // Emit `count` reducible deltas, flush, then sleep forever. The deltas
        // accumulate as PENDING reducer increments (no boundary frame flushes
        // them), so a kill must drain them through reducer EOF before exit —
        // the kill-does-not-lose-deltas proof.
        "emit-then-sleep" => {
            let count: u64 = args.get(2).map(|v| v.parse().expect("count")).unwrap_or(5);
            let payload = "pending".repeat(30);
            let mut out = stdout_lock();
            emit_delta_lines(&mut out, count, &payload);
            out.flush().expect("flush");
            // Synchronization marker: the stderr write happens after the stdout
            // flush in program order, so once a test observes this marker the
            // delta bytes are guaranteed to already sit in the stdout pipe.
            eprintln!("emit-done");
            std::io::stderr().flush().expect("stderr flush");
            loop {
                std::thread::sleep(std::time::Duration::from_secs(3600));
            }
        }
        // Print the value of an environment variable to stderr ("<unset>" when
        // absent) then exit 0: proves env replacement/inheritance semantics.
        "printenv" => {
            let key = args.get(2).expect("printenv needs a variable name");
            match std::env::var(key) {
                Ok(value) => eprintln!("{value}"),
                Err(_) => eprintln!("<unset>"),
            }
            std::io::stderr().flush().expect("stderr flush");
        }
        // Exit immediately with the requested code.
        "exit" => {
            let code: i32 = args.get(2).map(|v| v.parse().expect("code")).unwrap_or(0);
            std::process::exit(code);
        }
        // Write argv text to stderr (no stdout), then exit 0.
        "stderr" => {
            let text = args.get(2).map(String::as_str).unwrap_or("fixture-stderr");
            eprint!("{text}");
            std::io::stderr().flush().expect("stderr flush");
        }
        // Continuous streaming: bursts of reducible deltas with small sleeps,
        // keeping reducer work in flight over a wall-clock window. Used by the
        // multi-session fairness proof.
        "stream-loop" => {
            let bursts: u64 = args
                .get(2)
                .map(|v| v.parse().expect("bursts"))
                .unwrap_or(40);
            let per_burst: u64 = args
                .get(3)
                .map(|v| v.parse().expect("per_burst"))
                .unwrap_or(100);
            let delay_ms: u64 = args.get(4).map(|v| v.parse().expect("delay")).unwrap_or(25);
            let payload = "y".repeat(400);
            let mut out = stdout_lock();
            for burst in 0..bursts {
                emit_delta_lines(&mut out, per_burst, &payload);
                out.flush().expect("flush");
                if burst + 1 < bursts {
                    std::thread::sleep(std::time::Duration::from_millis(delay_ms));
                }
            }
        }
        // Process-tree mode: spawn this same binary as a `tree-leaf` grandchild,
        // report "tree <childPid> <grandchildPid>" on stderr once both pids are
        // known, then sleep forever. Orphan-cleanup tests kill the daemon after
        // observing this line and assert both pids are dead.
        "tree" => {
            let exe = std::env::current_exe().expect("current exe");
            let leaf = std::process::Command::new(exe)
                .arg("tree-leaf")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .spawn()
                .expect("spawn tree leaf");
            eprintln!("tree {} {}", std::process::id(), leaf.id());
            std::io::stderr().flush().expect("stderr flush");
            // Keep the leaf handle alive-ish; dropping it does not kill the leaf.
            std::mem::forget(leaf);
            loop {
                std::thread::sleep(std::time::Duration::from_secs(3600));
            }
        }
        "tree-leaf" => loop {
            std::thread::sleep(std::time::Duration::from_secs(3600));
        },
        // Codex semantic-mode stream: one raw passthrough lifecycle frame, then
        // `count` iterations of coalescible text/output deltas (with a raw
        // passthrough notification interleaved every 8th), then the closing
        // lifecycle frame and exit 0. Exact emission shape is deterministic so
        // tests can reconstruct expected increment concatenations verbatim.
        "emit-codex-stream" => {
            let count: u64 = args.get(2).map(|v| v.parse().expect("count")).unwrap_or(30);
            let mut out = stdout_lock();
            emit_codex_stream(&mut out, count);
            out.flush().expect("flush");
        }
        // Same deterministic codex stream, then the stderr synchronization
        // marker and an endless sleep: the credit pause proof knows every
        // stdout byte is inside the daemon once the marker is observed.
        "emit-codex-then-sleep" => {
            let count: u64 = args.get(2).map(|v| v.parse().expect("count")).unwrap_or(5);
            let mut out = stdout_lock();
            emit_codex_stream(&mut out, count);
            out.flush().expect("flush");
            eprintln!("emit-done");
            std::io::stderr().flush().expect("stderr flush");
            loop {
                std::thread::sleep(std::time::Duration::from_secs(3600));
            }
        }
        // Read all of stdin, report the exact byte count and the ordered list
        // of first whitespace-separated tokens on stderr, then exit 3. Used to
        // prove stdin write ordering end to end without reducer passthrough
        // semantics in the loop.
        "verify-stdin-order" => {
            let mut input = Vec::new();
            std::io::stdin()
                .lock()
                .read_to_end(&mut input)
                .expect("read stdin");
            let text = String::from_utf8_lossy(&input);
            let tokens: Vec<&str> = text.split_whitespace().collect();
            eprintln!("stdin-order {}", tokens.join(","));
            std::io::stderr().flush().expect("stderr flush");
            std::process::exit(3);
        }
        other => {
            eprintln!("unknown fixture mode: {other}");
            std::process::exit(2);
        }
    }
}
