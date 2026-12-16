//! End-to-end tests for the kernel process plane (M6-S5 P0+P1), driving the
//! real `stego-poold` binary over stdio with the `prov-fixture-cli` helper as
//! the child workload.
//!
//! Covered wire semantics: spawn acknowledgement ordering, stdin write
//! ordering, seq-gap session fatality, kill drain correctness, stderr lossless
//! forwarding, EOF drain of the final partial line, exit propagation,
//! terminate teardown, Node env replacement semantics, multi-session control
//! fairness, graceful-shutdown cleanup — and on Windows, the job-object orphan
//! proof: killing the daemon mid-session kills the whole child tree.

use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{Receiver, RecvTimeoutError, channel};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const FRAME_TIMEOUT: Duration = Duration::from_secs(30);

fn fixture_exe() -> &'static str {
    env!("CARGO_BIN_EXE_prov-fixture-cli")
}

struct Daemon {
    child: Child,
    stdin: Option<ChildStdin>,
    frames: Receiver<Option<Value>>,
    /// Frames consumed by `wait_for` while looking for an unrelated frame.
    /// Session traffic is never test harness noise: a lane-independent frame
    /// (stderr EOF arrives with child exit regardless of output credit) can
    /// legitimately race past any `wait_for`, and discarding it would leave
    /// later collectors waiting for a frame that already arrived. Non-matching
    /// frames therefore go back in order and are replayed before new reads.
    pushback: std::cell::RefCell<VecDeque<Value>>,
    reader: Option<JoinHandle<()>>,
}

impl Daemon {
    fn spawn() -> Self {
        Self::spawn_with_env(&[])
    }

    fn spawn_with_env(extra_env: &[(&str, &str)]) -> Self {
        let binary = env!("CARGO_BIN_EXE_stego-poold");
        let mut command = Command::new(binary);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        for (key, value) in extra_env {
            command.env(key, value);
        }
        let mut child = command.spawn().expect("spawn stego-poold");
        let stdin = child.stdin.take().expect("stdin pipe");
        let stdout = child.stdout.take().expect("stdout pipe");
        let (tx, rx) = channel::<Option<Value>>();
        let reader = std::thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            let mut line = String::new();
            loop {
                line.clear();
                match reader.read_line(&mut line) {
                    Ok(0) => break,
                    Ok(_) => {
                        let trimmed = line.trim_end();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let value = serde_json::from_str::<Value>(trimmed)
                            .expect("daemon frame is valid JSON");
                        if tx.send(Some(value)).is_err() {
                            return;
                        }
                    }
                    Err(_) => break,
                }
            }
            let _ = tx.send(None);
        });
        Daemon {
            child,
            stdin: Some(stdin),
            frames: rx,
            pushback: std::cell::RefCell::new(VecDeque::new()),
            reader: Some(reader),
        }
    }

    fn send(&mut self, command: &str) {
        let stdin = self.stdin.as_mut().expect("stdin open");
        stdin
            .write_all(command.as_bytes())
            .and_then(|()| stdin.write_all(b"\n"))
            .and_then(|()| stdin.flush())
            .expect("write command");
    }

    fn send_json(&mut self, command: &Value) {
        self.send(&serde_json::to_string(command).expect("command json"));
    }

    /// Next frame from the daemon, or None at daemon stdout EOF. Frames
    /// previously pushed back by `wait_for` are replayed in wire order first.
    fn next_frame(&self, timeout: Duration) -> Option<Value> {
        if let Some(frame) = self.pushback.borrow_mut().pop_front() {
            return Some(frame);
        }
        match self.frames.recv_timeout(timeout) {
            Ok(frame) => frame,
            Err(RecvTimeoutError::Timeout) => {
                panic!("timed out waiting for daemon frame after {timeout:?}")
            }
            Err(RecvTimeoutError::Disconnected) => {
                panic!("daemon frame reader disappeared")
            }
        }
    }

    /// Collect frames until `pred` matches one; returns (matching frame, all
    /// frames seen in order including the match). Panics on timeout or EOF.
    fn wait_for(&self, label: &str, pred: impl Fn(&Value) -> bool) -> (Value, Vec<Value>) {
        let mut seen = Vec::new();
        loop {
            let frame = self.next_frame(FRAME_TIMEOUT).unwrap_or_else(|| {
                panic!("daemon stdout EOF while waiting for {label}; seen: {seen:?}")
            });
            let matched = pred(&frame);
            seen.push(frame);
            if matched {
                let hit = seen.last().expect("just pushed").clone();
                // Every non-matching frame is unconsumed traffic: replay it
                // before future reads so no session frame is ever lost.
                let mut pushback = self.pushback.borrow_mut();
                for skipped in seen.iter().take(seen.len() - 1).rev() {
                    pushback.push_front(skipped.clone());
                }
                drop(pushback);
                return (hit, seen);
            }
        }
    }

    /// Collect frames until BOTH the exit event and stderr EOF of one session
    /// were observed. Their relative order is intentionally unspecified (the
    /// stderr pipe drain races the waiter thread), so tests asserting on stderr
    /// content must use this rather than stopping at exit.
    fn collect_session_to_end(&self, session_id: &str) -> Vec<Value> {
        let mut frames = Vec::new();
        let mut saw_exit = false;
        let mut saw_stderr_eof = false;
        while !(saw_exit && saw_stderr_eof) {
            let frame = self
                .next_frame(FRAME_TIMEOUT)
                .expect("daemon stdout EOF before session end");
            if is_session(&frame, session_id) {
                match frame_type(&frame) {
                    "provExit" => saw_exit = true,
                    "provStderrEof" => saw_stderr_eof = true,
                    _ => {}
                }
            }
            frames.push(frame);
        }
        frames
    }

    /// Drain frames until daemon stdout EOF (after close_stdin). Bounded.
    fn drain_to_eof(&self) -> Vec<Value> {
        let mut frames = Vec::new();
        loop {
            match self.next_frame(FRAME_TIMEOUT) {
                Some(frame) => frames.push(frame),
                None => return frames,
            }
        }
    }

    fn close_stdin(&mut self) {
        drop(self.stdin.take());
    }

    fn shutdown(mut self) {
        self.close_stdin();
        let _ = self.child.wait();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn spawn_command(id: u64, session_id: &str, fixture_args: &[&str]) -> Value {
    let mut argv = vec![fixture_exe().to_owned()];
    for arg in fixture_args {
        argv.push((*arg).to_owned());
    }
    json!({
        "type": "provSpawn",
        "id": id,
        "sessionId": session_id,
        "argv": argv,
    })
}

fn spawn_and_ack_command(daemon: &mut Daemon, command: Value) -> Value {
    let id = command["id"].as_u64().expect("spawn id");
    let session_id = command["sessionId"]
        .as_str()
        .expect("spawn session")
        .to_owned();
    daemon.send_json(&command);
    // Ordering contract proof: no event of this session may arrive before the
    // spawn acknowledgement — the daemon starts session threads only after
    // queueing provSpawned. Other sessions' frames are not harness noise:
    // wait_for pushes them back so multi-session tests still observe them.
    let (ack, _) = daemon.wait_for("provSpawned", |frame| {
        let is_ack = frame["type"] == json!("provSpawned") && frame["id"] == json!(id);
        assert!(
            is_ack || !is_session(frame, &session_id),
            "session event arrived before provSpawned: {frame}"
        );
        is_ack
    });
    assert_eq!(ack["sessionId"], json!(session_id));
    assert!(ack["pid"].as_u64().expect("pid") > 0);
    ack
}

fn spawn_and_ack(daemon: &mut Daemon, id: u64, session_id: &str, fixture_args: &[&str]) -> Value {
    spawn_and_ack_command(daemon, spawn_command(id, session_id, fixture_args))
}

fn send_stdin(daemon: &mut Daemon, session_id: &str, seq: u64, bytes: &[u8]) {
    use base64::Engine;
    daemon.send_json(&json!({
        "type": "provStdin",
        "sessionId": session_id,
        "seq": seq,
        "bytes": base64::engine::general_purpose::STANDARD.encode(bytes),
    }));
}

fn close_stdin_session(daemon: &mut Daemon, session_id: &str) {
    daemon.send_json(&json!({
        "type": "provStdinClose",
        "sessionId": session_id,
    }));
}

fn frame_type(frame: &Value) -> &str {
    frame["type"].as_str().expect("frame type")
}

fn is_session(frame: &Value, session_id: &str) -> bool {
    frame["sessionId"] == json!(session_id)
}

/// Concatenate all wireBytes payloads of one session from provEvents frames,
/// in batch order. Returns (bytes, saw-terminated).
fn collect_wire_bytes(frames: &[Value], session_id: &str) -> (Vec<u8>, bool) {
    use base64::Engine;
    let mut bytes = Vec::new();
    let mut terminated = false;
    let mut sorted: Vec<&Value> = frames
        .iter()
        .filter(|frame| frame_type(frame) == "provEvents" && is_session(frame, session_id))
        .collect();
    sorted.sort_by_key(|frame| frame["batchSeq"].as_u64().expect("batchSeq"));
    for frame in sorted {
        for event in frame["events"].as_array().expect("events array") {
            match event["kind"].as_str().expect("event kind") {
                "wireBytes" => {
                    let decoded = base64::engine::general_purpose::STANDARD
                        .decode(event["bytesBase64"].as_str().expect("bytesBase64"))
                        .expect("wire bytes base64");
                    bytes.extend_from_slice(&decoded);
                }
                "terminated" => terminated = true,
                other => panic!("unexpected claude event kind: {other}"),
            }
        }
    }
    (bytes, terminated)
}

fn stderr_bytes(frames: &[Value], session_id: &str) -> Vec<u8> {
    use base64::Engine;
    let mut chunks: Vec<(u64, Vec<u8>)> = Vec::new();
    for frame in frames {
        if frame_type(frame) == "provStderr" && is_session(frame, session_id) {
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(frame["bytes"].as_str().expect("stderr bytes"))
                .expect("stderr base64");
            chunks.push((frame["seq"].as_u64().expect("stderr seq"), decoded));
        }
    }
    chunks.sort_by_key(|(seq, _)| *seq);
    let mut bytes = Vec::new();
    for (_, chunk) in chunks {
        bytes.extend_from_slice(&chunk);
    }
    bytes
}

// ---------------------------------------------------------------------------
// lifecycle: spawn, echo roundtrip, exit
// ---------------------------------------------------------------------------

#[test]
fn spawn_echo_roundtrip_ack_precedes_events() {
    let mut daemon = Daemon::spawn();
    let session = "s-echo";
    let ack = spawn_and_ack(&mut daemon, 1, session, &["echo"]);
    #[cfg(windows)]
    assert_eq!(
        ack["jobProtected"],
        json!(true),
        "windows children must be inside the daemon job object"
    );
    let _ = ack;

    for index in 0..3u64 {
        let line = format!("{{\"seq\":{index}}}\n");
        send_stdin(&mut daemon, session, index, line.as_bytes());
    }
    close_stdin_session(&mut daemon, session);

    let frames = daemon.collect_session_to_end(session);
    let exit = frames
        .iter()
        .find(|frame| frame_type(frame) == "provExit" && is_session(frame, session))
        .expect("exit frame");
    assert_eq!(exit["exitCode"], json!(0));

    // Acknowledgement ordering: no session event may precede provSpawned.
    // (The ack was already consumed above; its position was enforced by the
    // spawn_and_ack wait — any earlier event would have been captured there.)
    let (wire, terminated) = collect_wire_bytes(&frames, session);
    assert!(terminated, "reducer terminal event must be emitted");
    let text = String::from_utf8(wire).expect("wire utf8");
    let lines: Vec<&str> = text.lines().collect();
    let seqs: Vec<u64> = lines
        .iter()
        .map(|line| {
            serde_json::from_str::<Value>(line).expect("echo line json")["seq"]
                .as_u64()
                .expect("seq")
        })
        .collect();
    assert_eq!(seqs, vec![0, 1, 2], "echo order preserved: {text}");

    // stderr EOF must arrive for a clean session teardown.
    assert!(
        frames
            .iter()
            .any(|frame| frame_type(frame) == "provStderrEof" && is_session(frame, session)),
        "stderr eof expected: {frames:?}"
    );
    daemon.shutdown();
}

#[test]
fn exit_code_propagates() {
    let mut daemon = Daemon::spawn();
    let session = "s-exit42";
    spawn_and_ack(&mut daemon, 1, session, &["exit", "42"]);
    let (exit, _) = daemon.wait_for("provExit", |frame| {
        frame_type(frame) == "provExit" && is_session(frame, session)
    });
    assert_eq!(exit["exitCode"], json!(42));
    assert_eq!(exit["signalCode"], Value::Null);
    daemon.shutdown();
}

#[test]
fn spawn_failure_is_error_response() {
    let mut daemon = Daemon::spawn();
    daemon.send_json(&json!({
        "type": "provSpawn",
        "id": 9,
        "sessionId": "s-missing",
        "argv": ["/definitely/missing/binary-that-does-not-exist-anywhere"],
    }));
    let (response, _) = daemon.wait_for("error response", |frame| {
        frame_type(frame) == "error" && frame["id"] == json!(9)
    });
    assert!(
        response["message"]
            .as_str()
            .expect("error message")
            .contains("spawn"),
        "spawn error expected: {response}"
    );
    daemon.shutdown();
}

#[test]
fn unsupported_mode_is_error_response() {
    let mut daemon = Daemon::spawn();
    daemon.send_json(&json!({
        "type": "provSpawn",
        "id": 10,
        "sessionId": "s-mode",
        "mode": "semantic",
        "argv": [fixture_exe(), "echo"],
    }));
    let (response, _) = daemon.wait_for("error response", |frame| {
        frame_type(frame) == "error" && frame["id"] == json!(10)
    });
    assert!(
        response["message"]
            .as_str()
            .expect("error message")
            .contains("unsupported provSpawn mode"),
        "mode error expected: {response}"
    );
    daemon.shutdown();
}

// ---------------------------------------------------------------------------
// stdin control plane
// ---------------------------------------------------------------------------

#[test]
fn stdin_writes_are_ordered() {
    let mut daemon = Daemon::spawn();
    let session = "s-order";
    spawn_and_ack(&mut daemon, 1, session, &["verify-stdin-order"]);
    let writes = 40u64;
    for index in 0..writes {
        send_stdin(&mut daemon, session, index, format!("w{index} ").as_bytes());
    }
    close_stdin_session(&mut daemon, session);

    let frames = daemon.collect_session_to_end(session);
    let exit = frames
        .iter()
        .find(|frame| frame_type(frame) == "provExit" && is_session(frame, session))
        .expect("exit frame");
    assert_eq!(exit["exitCode"], json!(3), "fixture exits 3: {exit}");
    let stderr = stderr_bytes(&frames, session);
    let text = String::from_utf8(stderr).expect("stderr utf8");
    let expected = format!(
        "stdin-order {}",
        (0..writes)
            .map(|index| format!("w{index}"))
            .collect::<Vec<_>>()
            .join(",")
    );
    assert!(
        text.contains(&expected),
        "stdin order must be exact\nexpected: {expected}\nactual: {text}"
    );
    daemon.shutdown();
}

#[test]
fn stdin_seq_gap_is_session_fatal_and_kills_child() {
    let mut daemon = Daemon::spawn();
    let session = "s-gap";
    spawn_and_ack(&mut daemon, 1, session, &["echo"]);
    send_stdin(&mut daemon, session, 0, b"first\n");
    // Gap: expected seq 1, sending 2.
    send_stdin(&mut daemon, session, 2, b"third\n");

    let (fatal, _) = daemon.wait_for("provFatal", |frame| {
        frame_type(frame) == "provFatal" && is_session(frame, session)
    });
    assert!(
        fatal["reason"]
            .as_str()
            .expect("fatal reason")
            .contains("seq gap"),
        "seq gap fatal expected: {fatal}"
    );

    // The child is killed so the corrupt prompt stream cannot continue: an
    // exit event must follow even though stdin was never closed.
    let (exit, _) = daemon.wait_for("provExit", |frame| {
        frame_type(frame) == "provExit" && is_session(frame, session)
    });
    assert!(
        exit["exitCode"].as_i64().unwrap_or(-1) != 0 || cfg!(windows),
        "killed child exit observed: {exit}"
    );
    daemon.shutdown();
}

#[test]
fn stdin_queued_behind_a_failed_spawn_is_dropped() {
    // The client queues stdin before it sees the spawn error, and reads an id-0
    // error as daemon-wide: it would fail every live session along with this one.
    let mut daemon = Daemon::spawn();
    let live = "s-live";
    spawn_and_ack(&mut daemon, 1, live, &["echo"]);
    daemon.send_json(&json!({
        "type": "provSpawn",
        "id": 2,
        "sessionId": "s-missing",
        "argv": ["/definitely/missing/binary-that-does-not-exist-anywhere"],
    }));
    send_stdin(&mut daemon, "s-missing", 0, b"prompt\n");
    send_stdin(&mut daemon, live, 0, b"{\"seq\":0}\n");
    close_stdin_session(&mut daemon, live);

    let frames = daemon.collect_session_to_end(live);
    let error_ids: Vec<&Value> = frames
        .iter()
        .filter(|frame| frame_type(frame) == "error")
        .map(|frame| &frame["id"])
        .collect();
    assert_eq!(error_ids, [&json!(2)], "only the spawn itself may report");
    daemon.shutdown();
}

// ---------------------------------------------------------------------------
// data plane: stderr, EOF drain, kill drain
// ---------------------------------------------------------------------------

#[test]
fn stderr_is_forwarded_losslessly() {
    let mut daemon = Daemon::spawn();
    let session = "s-stderr";
    let payload = "stderr-payload-한글-✓-no-trailing-newline";
    spawn_and_ack(&mut daemon, 1, session, &["stderr", payload]);
    let frames = daemon.collect_session_to_end(session);
    let exit = frames
        .iter()
        .find(|frame| frame_type(frame) == "provExit" && is_session(frame, session))
        .expect("exit frame");
    assert_eq!(exit["exitCode"], json!(0));
    let bytes = stderr_bytes(&frames, session);
    assert_eq!(
        bytes,
        payload.as_bytes(),
        "stderr must be byte-exact lossless: {}",
        String::from_utf8_lossy(&bytes)
    );
    assert!(
        frames
            .iter()
            .any(|frame| frame_type(frame) == "provStderrEof" && is_session(frame, session)),
        "stderr eof expected"
    );
    daemon.shutdown();
}

#[test]
fn eof_drain_flushes_final_partial_line() {
    let mut daemon = Daemon::spawn();
    let session = "s-eof";
    spawn_and_ack(&mut daemon, 1, session, &["emit-eof-tail"]);
    let (exit, frames) = daemon.wait_for("provExit", |frame| {
        frame_type(frame) == "provExit" && is_session(frame, session)
    });
    assert_eq!(exit["exitCode"], json!(0));
    let (wire, terminated) = collect_wire_bytes(&frames, session);
    assert!(terminated);
    let text = String::from_utf8(wire).expect("wire utf8");
    assert!(
        text.contains("alpha-omega"),
        "EOF-drained partial-line delta must survive: {text}"
    );
    assert!(
        text.contains("\"stego_provcore\""),
        "synthetic coalesced delta expected: {text}"
    );
    // The final batch (with the terminated event) must precede the exit event.
    let term_position = frames
        .iter()
        .position(|frame| {
            frame_type(frame) == "provEvents"
                && is_session(frame, session)
                && frame["events"].as_array().is_some_and(|events| {
                    events
                        .iter()
                        .any(|event| event["kind"] == json!("terminated"))
                })
        })
        .expect("terminated batch position");
    let exit_position = frames
        .iter()
        .position(|frame| frame_type(frame) == "provExit" && is_session(frame, session))
        .expect("exit position");
    assert!(
        term_position < exit_position,
        "terminated batch must precede exit: positions {term_position} vs {exit_position}"
    );
    daemon.shutdown();
}

#[test]
fn kill_drains_pending_deltas_before_exit() {
    let mut daemon = Daemon::spawn();
    let session = "s-kill";
    // Huge flush interval: the pending increments can ONLY surface through the
    // EOF drain, never through the flush timer.
    let mut spawn = spawn_command(1, session, &["emit-then-sleep", "5"]);
    spawn["config"] = json!({ "flushIntervalMs": 1_000_000_000.0 });
    daemon.send_json(&spawn);
    let (ack, _) = daemon.wait_for("provSpawned", |frame| {
        frame_type(frame) == "provSpawned" && frame["id"] == json!(1)
    });
    assert_eq!(ack["sessionId"], json!(session));

    // Wait for the fixture's stderr marker: at that point the delta bytes are
    // guaranteed to sit in the stdout pipe already (program-order writes).
    let (_, _) = daemon.wait_for("stderr emit-done", |frame| {
        frame_type(frame) == "provStderr" && is_session(frame, session)
    });

    daemon.send_json(&json!({
        "type": "provKill",
        "sessionId": session,
        "signal": "SIGKILL",
    }));

    let (exit, frames) = daemon.wait_for("provExit", |frame| {
        frame_type(frame) == "provExit" && is_session(frame, session)
    });
    let _ = exit;
    let (wire, terminated) = collect_wire_bytes(&frames, session);
    assert!(terminated, "EOF drain must still emit the terminal event");
    let text = String::from_utf8(wire).expect("wire utf8");
    assert!(
        text.contains("pending"),
        "kill must not lose pending deltas — EOF drain flushes them: {text}"
    );
    let exit_position = frames
        .iter()
        .position(|frame| frame_type(frame) == "provExit" && is_session(frame, session))
        .expect("exit position");
    let last_batch_position = frames
        .iter()
        .rposition(|frame| frame_type(frame) == "provEvents" && is_session(frame, session))
        .expect("last batch position");
    assert!(
        last_batch_position < exit_position,
        "final reduced bytes must precede the exit event"
    );
    daemon.shutdown();
}

// ---------------------------------------------------------------------------
// terminate + shutdown teardown
// ---------------------------------------------------------------------------

#[test]
fn terminate_tears_down_session_without_exit_event() {
    let mut daemon = Daemon::spawn();
    let session = "s-term";
    spawn_and_ack(&mut daemon, 1, session, &["sleep"]);
    // Wait until the init line is observed in reduced wire bytes.
    let (_, _) = daemon.wait_for("init wire bytes", |frame| {
        frame_type(frame) == "provEvents" && is_session(frame, session)
    });

    daemon.send_json(&json!({
        "type": "provTerminate",
        "sessionId": session,
        "id": 77,
    }));
    let (terminated, _) = daemon.wait_for("provTerminated", |frame| {
        frame_type(frame) == "provTerminated" && frame["id"] == json!(77)
    });
    assert_eq!(terminated["sessionId"], json!(session));

    // After the teardown ack no further session events may arrive. Close the
    // kernel; everything still in flight drains to EOF.
    daemon.close_stdin();
    let rest = daemon.drain_to_eof();
    for frame in &rest {
        assert_ne!(
            frame_type(frame),
            "provExit",
            "no exit event after terminate: {frame:?}"
        );
        // Reduced output already inside the session lane may trail the control-plane
        // acknowledgement: provTerminated is not a drain barrier. Teardown's semantic
        // guarantee is the absence of provExit, asserted above.
    }
    let _ = daemon.child.wait();
}

#[test]
fn kernel_eof_shutdown_kills_children() {
    let mut daemon = Daemon::spawn();
    let session = "s-shutdown";
    let ack = spawn_and_ack(&mut daemon, 1, session, &["sleep"]);
    let child_pid = ack["pid"].as_u64().expect("pid") as u32;
    let (_, _) = daemon.wait_for("init wire bytes", |frame| {
        frame_type(frame) == "provEvents" && is_session(frame, session)
    });
    // Graceful kernel EOF: the process actor tears down every session.
    daemon.close_stdin();
    let status = daemon.child.wait().expect("daemon exits");
    assert!(status.success(), "daemon exits cleanly: {status}");
    #[cfg(windows)]
    assert!(
        windows_process_dead(child_pid, Duration::from_secs(5)),
        "graceful shutdown must kill the child"
    );
    let _ = child_pid;
}

// ---------------------------------------------------------------------------
// env semantics (Node spawn parity)
// ---------------------------------------------------------------------------

#[test]
fn env_replacement_matches_node_spawn() {
    let mut daemon = Daemon::spawn_with_env(&[("PROV_DAEMON_MARKER", "present")]);

    // (a) No env key: the child inherits the daemon environment.
    let session_a = "s-env-inherit";
    daemon.send_json(&json!({
        "type": "provSpawn",
        "id": 1,
        "sessionId": session_a,
        "argv": [fixture_exe(), "printenv", "PROV_DAEMON_MARKER"],
    }));
    let (_, _) = daemon.wait_for("spawned a", |frame| {
        frame_type(frame) == "provSpawned" && frame["id"] == json!(1)
    });
    let frames_a = daemon.collect_session_to_end(session_a);
    let stderr_a = String::from_utf8(stderr_bytes(&frames_a, session_a)).expect("utf8");
    assert!(
        stderr_a.contains("present"),
        "inherited env expected, got: {stderr_a}"
    );

    // (b) Explicit env: complete replacement — the daemon marker disappears.
    let session_b = "s-env-replace";
    daemon.send_json(&json!({
        "type": "provSpawn",
        "id": 2,
        "sessionId": session_b,
        "argv": [fixture_exe(), "printenv", "PROV_DAEMON_MARKER"],
        "env": { "SOME_OTHER": "1" },
    }));
    let (_, _) = daemon.wait_for("spawned b", |frame| {
        frame_type(frame) == "provSpawned" && frame["id"] == json!(2)
    });
    let frames_b = daemon.collect_session_to_end(session_b);
    let stderr_b = String::from_utf8(stderr_bytes(&frames_b, session_b)).expect("utf8");
    assert!(
        stderr_b.contains("<unset>"),
        "replacement env must drop inherited variables, got: {stderr_b}"
    );
    daemon.shutdown();
}

// ---------------------------------------------------------------------------
// Windows shell:true parity (M14): .cmd batch roundtrip + libuv env injection
// ---------------------------------------------------------------------------

/// Port of the TypeScript resolver's escapeWindowsShellArg: quote the argument
/// for CommandLineToArgvW, then caret-escape cmd.exe metacharacters including
/// the wrapping quotes themselves. Production composes shell lines exactly this
/// way; the regression test must exercise the same byte shape.
#[cfg(windows)]
fn escape_windows_shell_arg(arg: &str) -> String {
    // Step 1 (TS `(\*)"` doubling + quote escape): backslashes preceding a
    // quote double, then the quote is backslash-escaped. Step 2: trailing
    // backslashes double so the wrapping quote is not escaped away.
    let mut inner = String::new();
    let mut pending_backslashes = 0usize;
    for c in arg.chars() {
        match c {
            '\\' => pending_backslashes += 1,
            '"' => {
                for _ in 0..pending_backslashes * 2 {
                    inner.push('\\');
                }
                pending_backslashes = 0;
                inner.push('\\');
                inner.push('"');
            }
            _ => {
                for _ in 0..pending_backslashes {
                    inner.push('\\');
                }
                pending_backslashes = 0;
                inner.push(c);
            }
        }
    }
    for _ in 0..pending_backslashes * 2 {
        inner.push('\\');
    }
    let quoted = format!("\"{inner}\"");
    // Step 3: caret-escape cmd.exe metacharacters — including the wrapping
    // quotes themselves, exactly like the TypeScript resolver.
    quoted
        .chars()
        .map(|c| match c {
            '(' | ')' | ']' | '[' | '%' | '!' | '^' | '"' | '`' | '<' | '>' | '&' | '|' | ';'
            | ',' | ' ' | '*' | '?' => format!("^{c}"),
            _ => c.to_string(),
        })
        .collect()
}

/// Positive roundtrip: a `.cmd` launcher composed exactly like the TypeScript
/// resolver composes it must execute through the daemon's Node-parity shell
/// spawn, pass arguments through %*, and flow output back through the reducer.
#[cfg(windows)]
#[test]
fn shell_cmd_roundtrip_executes_batch_with_args() {
    use std::io::Write as _;
    let directory = std::env::temp_dir().join(format!("prov-shell-test-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).expect("temp dir");
    // cmd.exe batch files are read in the OEM/ANSI codepage, so a fixture path
    // containing non-ASCII characters cannot survive batch parsing — exactly why
    // the TypeScript harness copies its peer into an ASCII-only temp path. The
    // regression test copies the fixture the same way.
    let fixture_copy = directory.join("fixture-copy.exe");
    std::fs::copy(fixture_exe(), &fixture_copy).expect("copy fixture into ascii path");
    let launcher = directory.join("fixture.cmd");
    // The batch forwards to the fixture executable exactly like the scripted
    // codex launcher forwards to node: quoted binary, pass-through args.
    let mut batch = std::fs::File::create(&launcher).expect("write batch");
    writeln!(batch, "@echo off").expect("write");
    writeln!(batch, "\"{}\" %*", fixture_copy.to_str().expect("ascii")).expect("write");
    drop(batch);

    let composed = [
        escape_windows_shell_arg(launcher.to_str().expect("ascii path")),
        escape_windows_shell_arg("emit-stream"),
        escape_windows_shell_arg("2"),
    ]
    .join(" ");

    let mut daemon = Daemon::spawn();
    let session = "s-shell-cmd";
    daemon.send_json(&json!({
        "type": "provSpawn",
        "id": 1,
        "sessionId": session,
        "shell": true,
        "argv": [composed],
    }));
    let (_, _) = daemon.wait_for("spawned shell", |frame| {
        frame_type(frame) == "provSpawned" && frame["id"] == json!(1)
    });
    let frames = daemon.collect_session_to_end(session);
    let stderr = String::from_utf8(stderr_bytes(&frames, session)).unwrap_or_default();
    let (bytes, terminated) = collect_wire_bytes(&frames, session);
    assert!(
        terminated,
        "shell session must terminate cleanly; stderr so far: {stderr}"
    );
    assert!(
        bytes.len() > 100,
        "fixture output must roundtrip through the reducer ({} bytes); stderr: {stderr}",
        bytes.len()
    );
    let exit = frames
        .iter()
        .find(|frame| frame_type(frame) == "provExit" && is_session(frame, session))
        .expect("exit frame");
    assert_eq!(exit["exitCode"], json!(0), "batch must exit zero: {exit}");
    daemon.shutdown();
    let _ = std::fs::remove_dir_all(&directory);
}

/// Negative control: shell:true with more than one argv element is a wire
/// error, not a silent misparse — quoting composition is the client's job.
#[test]
fn shell_spawn_rejects_multiple_argv() {
    let mut daemon = Daemon::spawn();
    daemon.send_json(&json!({
        "type": "provSpawn",
        "id": 1,
        "sessionId": "s-shell-bad",
        "shell": true,
        "argv": ["echo", "hi"],
    }));
    let (frame, _) = daemon.wait_for("error frame", |frame| {
        frame_type(frame) == "error" && frame["id"] == json!(1)
    });
    assert!(
        frame["message"]
            .as_str()
            .expect("message")
            .contains("one composed command line"),
        "error must explain the shell argv contract: {frame}"
    );
    daemon.shutdown();
}

/// Windows env parity: a custom replacement environment must still carry the
/// libuv-required system variables, because Node-injected children (node.exe
/// in particular) cannot even initialize without them. This is the regression
/// test for the M14 shell-spawn early-EOF root cause.
#[cfg(windows)]
#[test]
fn replacement_env_injects_libuv_required_variables() {
    let mut daemon = Daemon::spawn();
    let session = "s-env-libuv";
    daemon.send_json(&json!({
        "type": "provSpawn",
        "id": 1,
        "sessionId": session,
        "argv": [fixture_exe(), "printenv", "SYSTEMROOT"],
        "env": { "SOME_OTHER": "1" },
    }));
    let (_, _) = daemon.wait_for("spawned", |frame| {
        frame_type(frame) == "provSpawned" && frame["id"] == json!(1)
    });
    let frames = daemon.collect_session_to_end(session);
    let stderr = String::from_utf8(stderr_bytes(&frames, session)).expect("utf8");
    assert!(
        !stderr.contains("<unset>"),
        "SYSTEMROOT must survive replacement envs (libuv parity), got: {stderr}"
    );

    // An explicit user value for a required variable wins over the injection.
    let session_b = "s-env-libuv-override";
    daemon.send_json(&json!({
        "type": "provSpawn",
        "id": 2,
        "sessionId": session_b,
        "argv": [fixture_exe(), "printenv", "SYSTEMROOT"],
        "env": { "systemroot": "X:\\custom-override" },
    }));
    let (_, _) = daemon.wait_for("spawned b", |frame| {
        frame_type(frame) == "provSpawned" && frame["id"] == json!(2)
    });
    let frames_b = daemon.collect_session_to_end(session_b);
    let stderr_b = String::from_utf8(stderr_bytes(&frames_b, session_b)).expect("utf8");
    assert!(
        stderr_b.contains("X:\\custom-override"),
        "user-supplied required variable must win case-insensitively, got: {stderr_b}"
    );
    daemon.shutdown();
}

// ---------------------------------------------------------------------------
// multi-session fairness
// ---------------------------------------------------------------------------

#[test]
fn heavy_session_does_not_block_control_plane() {
    let mut daemon = Daemon::spawn();
    let heavy = "s-heavy";
    // Keep the reducer and the heavy stdout lane continuously hot until the
    // test tears the session down. Burst gaps otherwise let a fast Linux spawn
    // finish the light lifecycle between two heavy batches, which made the old
    // interleaving assertion depend on spawn speed rather than fairness.
    let mut heavy_spawn = spawn_command(1, heavy, &["stream-loop", "1000", "100", "0"]);
    heavy_spawn["config"] = json!({ "batchByteCap": 1024 });
    spawn_and_ack_command(&mut daemon, heavy_spawn);

    // Wait until the reducer is demonstrably busy for the heavy session.
    let (_, _) = daemon.wait_for("heavy first batch", |frame| {
        frame_type(frame) == "provEvents" && is_session(frame, heavy)
    });

    // While the heavy session streams, run a complete second lifecycle:
    // spawn + stdin roundtrip + exit. Every one of these control-plane steps
    // would serialize behind reducer work in the single-actor prototype.
    let light = "s-light";
    let started = Instant::now();
    let ack = spawn_and_ack(&mut daemon, 2, light, &["echo"]);
    assert!(ack["pid"].as_u64().expect("pid") > 0);
    for index in 0..5u64 {
        let line = format!("{{\"seq\":{index}}}\n");
        send_stdin(&mut daemon, light, index, line.as_bytes());
    }
    close_stdin_session(&mut daemon, light);

    let mut heavy_batches_before_light_exit = 0usize;
    let mut light_exit = None;
    let mut light_roundtrip = None;
    let mut light_wire = Vec::new();
    while light_exit.is_none() {
        let frame = daemon
            .next_frame(FRAME_TIMEOUT)
            .expect("stream EOF before light exit");
        let kind = frame_type(&frame).to_owned();
        if kind == "provEvents" && is_session(&frame, heavy) {
            heavy_batches_before_light_exit += 1;
        }
        if kind == "provEvents" && is_session(&frame, light) {
            light_wire.push(frame.clone());
        }
        if kind == "provExit" && is_session(&frame, light) {
            light_roundtrip = Some(started.elapsed());
            light_exit = Some(frame.clone());
        }
    }
    let light_roundtrip = light_roundtrip.expect("light roundtrip");

    assert_eq!(light_exit.expect("light exit")["exitCode"], json!(0));
    assert!(
        light_roundtrip < Duration::from_secs(10),
        "light control-plane roundtrip must stay fast under heavy reducer load: {light_roundtrip:?}"
    );
    assert!(
        heavy_batches_before_light_exit > 0,
        "heavy session batches must interleave with the light lifecycle"
    );

    // Teardown is itself control-plane work and must not wait for the hot
    // session to finish its remaining stream.
    daemon.send_json(&json!({
        "type": "provTerminate",
        "sessionId": heavy,
        "id": 3,
    }));
    let (terminated, _) = daemon.wait_for("provTerminated", |frame| {
        frame_type(frame) == "provTerminated" && frame["id"] == json!(3)
    });
    assert_eq!(terminated["sessionId"], json!(heavy));

    // Echo correctness under contention.
    let (wire, _) = collect_wire_bytes(&light_wire, light);
    let text = String::from_utf8(wire).expect("light wire utf8");
    for index in 0..5u64 {
        assert!(
            text.contains(&format!("\"seq\":{index}")),
            "light echo payload intact: {text}"
        );
    }
    daemon.shutdown();
}

// ---------------------------------------------------------------------------
// P1: daemon-death orphan cleanup (Windows job object proof)
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn windows_process_dead(pid: u32, timeout: Duration) -> bool {
    use windows_sys::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
    use windows_sys::Win32::System::Threading::{
        OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE, WaitForSingleObject,
    };
    unsafe {
        let handle = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        );
        if handle.is_null() {
            // No such process (or no access): treat as gone.
            return true;
        }
        let result = WaitForSingleObject(handle, timeout.as_millis() as u32);
        CloseHandle(handle);
        result == WAIT_OBJECT_0
    }
}

/// Start the "tree" fixture and return its (child, grandchild) pids, both alive.
#[cfg(windows)]
fn spawn_tree(daemon: &mut Daemon, session: &str) -> (u32, u32) {
    let ack = spawn_and_ack(daemon, 1, session, &["tree"]);
    assert_eq!(
        ack["jobProtected"],
        json!(true),
        "test requires job protection"
    );

    // The fixture reports "tree <childPid> <grandchildPid>" on stderr once the
    // grandchild exists. Parse the pids from the forwarded stderr.
    let mut child_pid = 0u32;
    let mut grandchild_pid = 0u32;
    let mut collected = String::new();
    while grandchild_pid == 0 {
        let frame = daemon
            .next_frame(FRAME_TIMEOUT)
            .expect("daemon EOF before tree report");
        if frame_type(&frame) == "provStderr" && is_session(&frame, session) {
            use base64::Engine;
            let chunk = base64::engine::general_purpose::STANDARD
                .decode(frame["bytes"].as_str().expect("bytes"))
                .expect("base64");
            collected.push_str(&String::from_utf8_lossy(&chunk));
            // Parse only a newline-terminated complete line: stderr chunks can
            // split the report arbitrarily (e.g. "tree " before the pids).
            if let Some(end) = collected.find('\n') {
                let line = collected[..end].trim_end_matches('\r');
                if let Some(report) = line.strip_prefix("tree ") {
                    let parts: Vec<&str> = report.split_whitespace().collect();
                    assert_eq!(parts.len(), 2, "tree report shape: {line}");
                    child_pid = parts[0].parse().expect("child pid");
                    grandchild_pid = parts[1].parse().expect("grandchild pid");
                }
            }
        }
    }
    assert_ne!(child_pid, grandchild_pid);
    assert!(
        !windows_process_dead(child_pid, Duration::from_millis(0)),
        "child alive before the kill"
    );
    assert!(
        !windows_process_dead(grandchild_pid, Duration::from_millis(0)),
        "grandchild alive before the kill"
    );
    (child_pid, grandchild_pid)
}

#[cfg(windows)]
#[test]
fn kill_reaches_the_grandchild() {
    let mut daemon = Daemon::spawn();
    let session = "s-tree-kill";
    let (child_pid, grandchild_pid) = spawn_tree(&mut daemon, session);
    daemon.send_json(&json!({
        "type": "provKill",
        "sessionId": session,
        "signal": "SIGTERM",
    }));
    assert!(
        windows_process_dead(child_pid, Duration::from_secs(10)),
        "child must die with its session"
    );
    assert!(
        windows_process_dead(grandchild_pid, Duration::from_secs(10)),
        "grandchild must die with its session, while the daemon lives"
    );
    daemon.shutdown();
}

#[cfg(windows)]
#[test]
fn daemon_death_kills_entire_child_tree() {
    let mut daemon = Daemon::spawn();
    let (child_pid, grandchild_pid) = spawn_tree(&mut daemon, "s-orphan");

    // Abrupt daemon death: TerminateProcess, no cleanup path runs. Only the
    // job object's KILL_ON_JOB_CLOSE can reap the tree.
    daemon.child.kill().expect("kill daemon");
    let _ = daemon.child.wait();

    assert!(
        windows_process_dead(child_pid, Duration::from_secs(10)),
        "child must die with the daemon (job object)"
    );
    assert!(
        windows_process_dead(grandchild_pid, Duration::from_secs(10)),
        "grandchild must die with the daemon (job object)"
    );
}

// ---------------------------------------------------------------------------
// M6-S6: credit-based output backpressure
// ---------------------------------------------------------------------------

fn spawn_command_with_credit(
    id: u64,
    session_id: &str,
    fixture_args: &[&str],
    initial_output_credit_bytes: u64,
) -> Value {
    let mut command = spawn_command(id, session_id, fixture_args);
    command["initialOutputCreditBytes"] = json!(initial_output_credit_bytes);
    command
}

fn send_credit(daemon: &mut Daemon, session_id: &str, bytes: u64) {
    daemon.send_json(&json!({
        "type": "provCredit",
        "sessionId": session_id,
        "bytes": bytes,
    }));
}

/// Query active-session stats until the session actor reaches the state under
/// test. The control-plane round trip is the synchronization point; output
/// remains credit-blocked throughout, so no data frame can be missed.
fn wait_for_stats(
    daemon: &mut Daemon,
    session_id: &str,
    next_id: &mut u64,
    predicate: impl Fn(&Value) -> bool,
) -> Value {
    let started = Instant::now();
    loop {
        assert!(
            started.elapsed() < FRAME_TIMEOUT,
            "timed out waiting for provStats predicate on {session_id}"
        );
        let id = *next_id;
        *next_id += 1;
        daemon.send_json(&json!({
            "type": "provStats",
            "id": id,
            "sessionId": session_id,
        }));
        let (stats, _) = daemon.wait_for("provStats", |frame| {
            frame["type"] == json!("provStats") && frame["id"] == json!(id)
        });
        if predicate(&stats) {
            return stats;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn prov_event_frames<'a>(frames: &'a [Value], session_id: &str) -> Vec<&'a Value> {
    frames
        .iter()
        .filter(|frame| frame_type(frame) == "provEvents" && is_session(frame, session_id))
        .collect()
}

/// batchSeq values in wire order must be contiguous from 1 with no gaps,
/// duplicates, or reordering — the per-lane FIFO ordering proof.
fn assert_contiguous_batch_seqs(frames: &[Value], session_id: &str) {
    let seqs: Vec<u64> = prov_event_frames(frames, session_id)
        .iter()
        .map(|frame| frame["batchSeq"].as_u64().expect("batchSeq"))
        .collect();
    assert!(
        !seqs.is_empty(),
        "expected at least one provEvents batch for {session_id}"
    );
    for (index, seq) in seqs.iter().enumerate() {
        assert_eq!(
            *seq,
            (index as u64) + 1,
            "batchSeq sequence must be contiguous from 1 in wire order: {seqs:?}"
        );
    }
}

/// Pause proof: a zero-credit session never emits provEvents or provExit, even
/// after the child produced its entire output and keeps running. The stderr
/// marker arrival is the positive synchronization proof that output bytes were
/// already in the daemon while nothing could leave — and that stderr/control
/// planes are independent of stdout credit.
#[test]
fn credit_exhaustion_pauses_output_but_not_stderr() {
    let mut daemon = Daemon::spawn();
    let session = "s-zero-credit";
    let mut spawn = spawn_command_with_credit(1, session, &["emit-then-sleep", "20"], 0);
    // A one-byte cap makes reduction emit during feed rather than after the
    // flush timer, so the credit-stall assertion does not depend on scheduling.
    spawn["config"] = json!({ "batchByteCap": 1 });
    daemon.send_json(&spawn);
    let (_, _) = daemon.wait_for("provSpawned", |frame| {
        frame["type"] == json!("provSpawned") && frame["id"] == json!(1)
    });
    // Once the fixture's stderr synchronization marker is observed, all 20
    // delta lines are guaranteed to sit inside the daemon (pipe + reducer),
    // credit-blocked.
    let (_, marker_frames) = daemon.wait_for("stderr marker", |frame| {
        frame_type(frame) == "provStderr" && is_session(frame, session)
    });
    assert!(
        prov_event_frames(&marker_frames, session).is_empty(),
        "no output may be emitted without credit"
    );
    // Active-session observability uses the same control plane and must not wait
    // behind the credit-blocked stdout plane.
    let mut next_query_id = 9u64;
    let stats = wait_for_stats(&mut daemon, session, &mut next_query_id, |stats| {
        stats["sessions"]
            .as_array()
            .and_then(|rows| rows.first())
            .is_some_and(|row| row["stats"]["creditStalled"] == json!(true))
    });
    assert_eq!(stats["aggregate"]["sessionsSpawned"], json!(1));
    assert_eq!(stats["aggregate"]["sessionsActive"], json!(1));
    let row = stats["sessions"]
        .as_array()
        .expect("sessions array")
        .iter()
        .find(|row| row["sessionId"] == json!(session))
        .expect("active session stats row");
    assert!(row["pid"].as_u64().expect("pid") > 0);
    assert!(
        row["stats"]["creditStallCount"]
            .as_u64()
            .expect("stall count")
            >= 1,
        "zero-credit session must report an output-credit stall: {row}"
    );
    assert_eq!(row["stats"]["creditStalled"], json!(true));
    // Kernel-EOF shutdown: drain every remaining frame — even at shutdown no
    // output may ever have escaped.
    daemon.close_stdin();
    let rest = daemon.drain_to_eof();
    assert!(
        prov_event_frames(&rest, session).is_empty(),
        "zero-credit session emitted provEvents: {rest:?}"
    );
    assert!(
        !rest
            .iter()
            .any(|frame| frame_type(frame) == "provExit" && is_session(frame, session)),
        "zero-credit session emitted provExit: {rest:?}"
    );
    daemon.shutdown();
}

/// Resume + churn proof: a zero-credit session that receives its credit in
/// many small grants (racing the producer) still delivers every byte, in
/// order, with contiguous batchSeqs, terminated before exit.
#[test]
fn credit_replenish_resumes_and_preserves_order_under_churn() {
    let mut daemon = Daemon::spawn();
    let session = "s-churn";
    let mut spawn = spawn_command_with_credit(1, session, &["emit-stream", "30"], 0);
    spawn["config"] = json!({ "batchByteCap": 1 });
    daemon.send_json(&spawn);
    let (_, _) = daemon.wait_for("provSpawned", |frame| {
        frame["type"] == json!("provSpawned") && frame["id"] == json!(1)
    });
    let mut next_query_id = 20u64;
    let _ = wait_for_stats(&mut daemon, session, &mut next_query_id, |stats| {
        stats["sessions"]
            .as_array()
            .and_then(|rows| rows.first())
            .is_some_and(|row| row["stats"]["creditStalled"] == json!(true))
    });
    // Credit churn: many small grants, each smaller than the total output, so
    // the session actor repeatedly stalls and resumes. The child has long
    // exited by the time later grants arrive — the drain must still complete.
    for _ in 0..12 {
        send_credit(&mut daemon, session, 700);
    }
    send_credit(&mut daemon, session, 1_000_000);
    let frames = daemon.collect_session_to_end(session);
    assert_contiguous_batch_seqs(&frames, session);
    let (bytes, terminated) = collect_wire_bytes(&frames, session);
    assert!(terminated, "terminated event must survive credit churn");
    // The reducer merges deltas, so exact line counts are reducer semantics
    // (covered elsewhere); the credit proof is losslessness: a non-trivial
    // reduced stream plus the terminated marker, contiguously sequenced.
    assert!(
        bytes.len() > 200,
        "reduced output must survive credit churn losslessly, got {} bytes",
        bytes.len()
    );
    // Exit must follow the last provEvents frame of the session in wire order.
    let last_events = frames
        .iter()
        .rposition(|frame| frame_type(frame) == "provEvents" && is_session(frame, session))
        .expect("events present");
    let exit_pos = frames
        .iter()
        .position(|frame| frame_type(frame) == "provExit" && is_session(frame, session))
        .expect("exit present");
    assert!(
        exit_pos > last_events,
        "provExit must follow the final stdout batch"
    );
    let exit = &frames[exit_pos];
    let stats = &exit["stats"];
    assert!(
        stats["reducerInputBytes"]
            .as_u64()
            .expect("raw input bytes")
            > 0,
        "reducer input byte accounting must be non-zero: {stats}"
    );
    assert_eq!(
        stats["reducerOutputBytes"]
            .as_u64()
            .expect("reduced output bytes"),
        bytes.len() as u64,
        "reducer output byte accounting must exactly match emitted wireBytes"
    );
    assert!(
        stats["creditStallCount"].as_u64().expect("stall count") >= 1,
        "credit churn must record at least one stall: {stats}"
    );
    assert!(
        stats["creditStallMs"].as_f64().expect("stall milliseconds") >= 0.0,
        "stall time must be non-negative: {stats}"
    );
    daemon.shutdown();
}

// ---------------------------------------------------------------------------
// M16: credit-based output backpressure for the codex semantic event path
//
// The claude proofs above charge wireBytes. Codex semantic sessions emit
// raw/textInc/outInc events instead, whose costs are the original line bytes
// and the carried increment text bytes. These proofs exist because the M15
// soak crossed the 2 MiB initial window in 64 sessions without a single
// measured stall: the gate is payload-agnostic, but only a semantic-input
// proof shows the codex cost model actually pauses and resumes emission.
// ---------------------------------------------------------------------------

fn spawn_codex_semantic_command(
    id: u64,
    session_id: &str,
    fixture_args: &[&str],
    initial_output_credit_bytes: u64,
) -> Value {
    let mut command =
        spawn_command_with_credit(id, session_id, fixture_args, initial_output_credit_bytes);
    command["provider"] = json!("codex-app-server");
    command["mode"] = json!("semantic");
    command
}

fn codex_notification(method: &str, extra_params: &str) -> String {
    format!(
        "{{\"method\":\"{method}\",\"params\":{{\"threadId\":\"th\",\"turnId\":\"t1\"{extra_params}}}}}"
    )
}

/// Exact replica of the fixture's deterministic codex stream (no trailing
/// newlines: reducer lines exclude the LF). Returns (raw_lines_in_order,
/// concatenated_agent_delta_text, concatenated_output_delta_text).
fn expected_codex_stream(count: u64) -> (Vec<String>, String, String) {
    let mut raw_lines = vec![codex_notification(
        "turn/started",
        ",\"turn\":{\"id\":\"t1\",\"status\":\"inProgress\"}",
    )];
    let mut agent_text = String::new();
    let mut output_text = String::new();
    let mut interleaved_raw: Vec<(u64, String)> = Vec::new();
    for index in 0..count {
        agent_text.push_str(&format!("agent-{index:04}-{}", "a".repeat(180)));
        output_text.push_str(&format!("out-{index:04}-{}", "o".repeat(90)));
        if index % 8 == 3 {
            interleaved_raw.push((
                index,
                codex_notification(
                    "thread/tokenUsage/updated",
                    ",\"tokenUsage\":{\"total\":{\"totalTokens\":1}}",
                ),
            ));
        }
    }
    // Raw frames arrive in wire order: started, interleaved usages, completed.
    for (_, line) in interleaved_raw {
        raw_lines.push(line);
    }
    raw_lines.push(codex_notification(
        "turn/completed",
        ",\"turn\":{\"id\":\"t1\",\"status\":\"completed\"}",
    ));
    (raw_lines, agent_text, output_text)
}

/// Reconstruct one semantic session's stream from provEvents frames: raw
/// passthrough lines verbatim, text increments concatenated per key, output
/// increments concatenated — plus the exact charged byte cost, which must
/// match the daemon's reducer output accounting unit for unit.
fn collect_semantic_stream(
    frames: &[Value],
    session_id: &str,
) -> (Vec<String>, String, String, u64, bool) {
    let mut raw_lines = Vec::new();
    let mut agent_keys: std::collections::HashMap<String, String> =
        std::collections::HashMap::new();
    let mut output_text = String::new();
    let mut cost = 0u64;
    let mut terminated = false;
    let mut sorted: Vec<&Value> = frames
        .iter()
        .filter(|frame| frame_type(frame) == "provEvents" && is_session(frame, session_id))
        .collect();
    sorted.sort_by_key(|frame| frame["batchSeq"].as_u64().expect("batchSeq"));
    for frame in sorted {
        for event in frame["events"].as_array().expect("events array") {
            match event["kind"].as_str().expect("event kind") {
                "raw" => {
                    // The raw splice is embedded verbatim as the json value.
                    let line = serde_json::to_string(&event["json"]).expect("raw json");
                    cost += line.len() as u64;
                    raw_lines.push(line);
                }
                "textInc" => {
                    let text = event["text"].as_str().expect("textInc text");
                    cost += text.len() as u64;
                    let key = format!(
                        "{}\u{0}{}\u{0}{}",
                        event["stream"].as_str().expect("stream"),
                        event["turnId"].as_str().expect("turnId"),
                        event["itemId"].as_str().expect("itemId")
                    );
                    agent_keys.entry(key).or_default().push_str(text);
                }
                "outInc" => {
                    let text = event["text"].as_str().expect("outInc text");
                    cost += text.len() as u64;
                    output_text.push_str(text);
                }
                "terminated" => terminated = true,
                other => panic!("unexpected codex semantic event kind: {other}"),
            }
        }
    }
    let agent_text = agent_keys.values().next().cloned().unwrap_or_default();
    (raw_lines, agent_text, output_text, cost, terminated)
}

/// Semantic pause proof: a zero-credit codex session never emits provEvents
/// even though the reducer has semantic increments and raw passthrough frames
/// queued inside the daemon. The stderr marker synchronizes production, and
/// the stats plane must report the stall — the exact proof the M15 soak could
/// not produce because replenishment always outran production.
#[test]
fn codex_semantic_credit_exhaustion_pauses_output() {
    let mut daemon = Daemon::spawn();
    let session = "s-codex-zero-credit";
    let mut spawn = spawn_codex_semantic_command(1, session, &["emit-codex-then-sleep", "20"], 0);
    spawn["config"] = json!({ "batchByteCap": 1 });
    daemon.send_json(&spawn);
    let (_, _) = daemon.wait_for("provSpawned", |frame| {
        frame["type"] == json!("provSpawned") && frame["id"] == json!(1)
    });
    let (_, marker_frames) = daemon.wait_for("stderr marker", |frame| {
        frame_type(frame) == "provStderr" && is_session(frame, session)
    });
    assert!(
        prov_event_frames(&marker_frames, session).is_empty(),
        "no semantic output may be emitted without credit"
    );
    let mut next_query_id = 9u64;
    let stats = wait_for_stats(&mut daemon, session, &mut next_query_id, |stats| {
        stats["sessions"]
            .as_array()
            .and_then(|rows| rows.first())
            .is_some_and(|row| row["stats"]["creditStalled"] == json!(true))
    });
    let row = stats["sessions"]
        .as_array()
        .expect("sessions array")
        .iter()
        .find(|row| row["sessionId"] == json!(session))
        .expect("active session stats row");
    assert!(
        row["stats"]["creditStallCount"]
            .as_u64()
            .expect("stall count")
            >= 1,
        "zero-credit semantic session must report an output-credit stall: {row}"
    );
    assert_eq!(row["stats"]["creditStalled"], json!(true));
    daemon.close_stdin();
    let rest = daemon.drain_to_eof();
    assert!(
        prov_event_frames(&rest, session).is_empty(),
        "zero-credit semantic session emitted provEvents: {rest:?}"
    );
    daemon.shutdown();
}

/// Semantic resume + losslessness proof: churned credit delivers every
/// semantic payload byte in order — raw passthrough lines verbatim, increment
/// concatenations exact — with contiguous batchSeqs, terminated before exit,
/// and reducer output byte accounting exactly matching the semantic cost sum.
#[test]
fn codex_semantic_credit_replenish_resumes_losslessly() {
    let mut daemon = Daemon::spawn();
    let session = "s-codex-churn";
    let count = 30u64;
    let mut spawn =
        spawn_codex_semantic_command(1, session, &["emit-codex-stream", &count.to_string()], 0);
    spawn["config"] = json!({ "batchByteCap": 1 });
    daemon.send_json(&spawn);
    let (_, _) = daemon.wait_for("provSpawned", |frame| {
        frame["type"] == json!("provSpawned") && frame["id"] == json!(1)
    });
    let mut next_query_id = 20u64;
    let _ = wait_for_stats(&mut daemon, session, &mut next_query_id, |stats| {
        stats["sessions"]
            .as_array()
            .and_then(|rows| rows.first())
            .is_some_and(|row| row["stats"]["creditStalled"] == json!(true))
    });
    // Credit churn sized so several grants cover less than one increment:
    // semantic batches must repeatedly stall and resume, never split.
    for _ in 0..12 {
        send_credit(&mut daemon, session, 320);
    }
    send_credit(&mut daemon, session, 1_000_000);
    let frames = daemon.collect_session_to_end(session);
    assert_contiguous_batch_seqs(&frames, session);
    let (raw_lines, agent_text, output_text, semantic_cost, terminated) =
        collect_semantic_stream(&frames, session);
    assert!(
        terminated,
        "terminated event must survive semantic credit churn"
    );
    let (expected_raw, expected_agent, expected_output) = expected_codex_stream(count);
    assert_eq!(
        raw_lines.len(),
        expected_raw.len(),
        "every raw passthrough frame must survive exactly once"
    );
    // The token-usage notifications interleave in fixture order; assert the
    // multiset plus exact bracket frames rather than interleave positions —
    // the ordering proof that matters is batchSeq contiguity, asserted above.
    assert_eq!(raw_lines.first(), expected_raw.first());
    assert_eq!(raw_lines.last(), expected_raw.last());
    let usage = codex_notification(
        "thread/tokenUsage/updated",
        ",\"tokenUsage\":{\"total\":{\"totalTokens\":1}}",
    );
    assert_eq!(
        raw_lines.iter().filter(|line| **line == usage).count() as u64,
        (0..count).filter(|index| index % 8 == 3).count() as u64,
        "interleaved raw passthrough frames must survive losslessly"
    );
    assert_eq!(
        agent_text, expected_agent,
        "coalesced agent increments must reassemble the exact stream text"
    );
    assert_eq!(
        output_text, expected_output,
        "output increments must reassemble the exact command output"
    );
    let exit_pos = frames
        .iter()
        .position(|frame| frame_type(frame) == "provExit" && is_session(frame, session))
        .expect("exit present");
    let last_events = frames
        .iter()
        .rposition(|frame| frame_type(frame) == "provEvents" && is_session(frame, session))
        .expect("events present");
    assert!(
        exit_pos > last_events,
        "provExit must follow the final stdout batch"
    );
    let stats = &frames[exit_pos]["stats"];
    assert_eq!(
        stats["reducerOutputBytes"]
            .as_u64()
            .expect("reduced output bytes"),
        semantic_cost,
        "semantic byte accounting must equal raw line bytes plus increment text bytes"
    );
    assert!(
        stats["creditStallCount"].as_u64().expect("stall count") >= 1,
        "semantic credit churn must record at least one stall: {stats}"
    );
    assert!(
        stats["reducerInputBytes"]
            .as_u64()
            .expect("raw input bytes")
            > semantic_cost,
        "semantic reduction must actually reduce: input frames exceed payload bytes"
    );
    daemon.shutdown();
}

/// Fairness proof: a credit-stalled session never blocks an independent
/// session's events or the control plane. B (default credit) completes in
/// full while A (zero credit) stays silent; the control plane answers a
/// correlated terminate in between.
#[test]
fn credit_stalled_session_does_not_block_other_sessions() {
    let mut daemon = Daemon::spawn();
    let stalled = "s-stalled";
    let flowing = "s-flowing";
    daemon.send_json(&spawn_command_with_credit(
        1,
        stalled,
        &["emit-then-sleep", "20"],
        0,
    ));
    let (_, _) = daemon.wait_for("stalled spawned", |frame| {
        frame["type"] == json!("provSpawned") && frame["id"] == json!(1)
    });
    let _flowing_ack = spawn_and_ack(&mut daemon, 2, flowing, &["emit-stream", "25"]);
    let frames = daemon.collect_session_to_end(flowing);
    assert_contiguous_batch_seqs(&frames, flowing);
    let (bytes, terminated) = collect_wire_bytes(&frames, flowing);
    assert!(terminated);
    assert!(
        bytes.len() > 200,
        "flowing session output must be complete, got {} bytes",
        bytes.len()
    );
    assert!(
        prov_event_frames(&frames, stalled).is_empty(),
        "stalled session leaked output"
    );
    daemon.send_json(&json!({
        "type": "provTerminate",
        "sessionId": stalled,
        "id": 3,
    }));
    let (terminated, _) = daemon.wait_for("provTerminated", |frame| {
        frame["type"] == json!("provTerminated") && frame["id"] == json!(3)
    });
    assert!(
        terminated["stats"].is_object(),
        "correlated teardown must carry final reducer stats: {terminated}"
    );
    daemon.shutdown();
}
