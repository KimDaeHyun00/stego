//! Kernel process plane (M6-S5 P0): daemon-in-front process ownership for
//! provider ingestion, currently serving Claude stream-json reduction.
//!
//! The daemon — not the TypeScript main process — owns spawned provider
//! children. Raw child stdout never crosses the daemon boundary: a per-session
//! stdout reader thread feeds the provcore reducer inside the daemon, and only
//! reduced wire bytes (`provEvents` batches) travel to the client. Control
//! input (stdin bytes, close, kill, terminate) crosses in the opposite
//! direction as kernel commands.
//!
//! ## Concurrency design — per-session actors
//!
//! The M6-S4 prototype ran every session on one sequential actor, so one heavy
//! reducer session could delay control messages of every other session. This
//! plane instead mirrors the kernel's multi-actor design one level down:
//!
//! ```text
//! process actor (control plane, one thread)
//!   ├─ provSpawn:      create child + session threads        (~5-15ms, once/session)
//!   ├─ provStdin:      seq validation O(1) + forward to stdin writer
//!   ├─ provKill:       direct platform kill, no reducer involvement
//!   ├─ provTerminate:  session teardown
//!   └─ session-done:   table cleanup + join
//!
//! per session (owned by one session actor thread each)
//!   ├─ session actor:  the ONLY owner of the reducer; data plane + flush timer
//!   ├─ stdout reader:  64KiB chunks into a bounded data channel (backpressure)
//!   ├─ stderr reader:  16KiB chunks, lossless ordered forwarding
//!   ├─ stdin writer:   FIFO writes + close
//!   └─ waiter:         child exit status
//! ```
//!
//! Reducer work never runs on the process actor, so a hot session cannot block
//! `provStdin`/`provKill`/`provSpawn` routing for any other session — sessions
//! also reduce in parallel across cores. The process actor itself only blocks
//! inside process creation (rare, bounded) and O(1) channel sends.
//!
//! Backpressure: the stdout/stderr data channel is bounded (64 slots), so a
//! reducer slower than the child throttles the child's pipe like a direct
//! consumer would, instead of buffering unboundedly. Control messages travel a
//! separate unbounded channel so teardown never waits behind data. The stdin
//! channel is unbounded: stdin traffic is control-plane-small (the M6-S4
//! workload measured 2 writes / 242 bytes per session) and a blocking send
//! here would stall every session's control routing; credit-based flow control
//! for pathological input floods is P2 TS-proxy work.
//!
//! ## Thread lifecycle
//!
//! The process actor joins session actor threads (natural completion, terminate,
//! and kernel shutdown). Session actors never perform IO — reducer compute plus
//! non-blocking sends only — so the join is prompt and deadlock-free. IO helper
//! threads (readers/writer/waiter) are deliberately detached, NOT joined: when
//! the session actor exits it drops the data channel, which wakes any sender
//! blocked on a full bounded channel with a disconnect error, and killed
//! children EOF their pipes. Joining them instead could hang the kernel in the
//! pathological case of a grandchild inheriting the stdout/stderr pipe and
//! keeping it open (the documented bounded-grace problem); detached helpers
//! hold no shared resources, cannot write to the wire, and die with process
//! exit. In all non-pathological flows they self-terminate within microseconds
//! of session completion.
//!
//! ## Semantics preserved from the validated prototype
//!
//! - reducer EOF drain precedes the exit event: `provExit` is emitted only
//!   after stdout EOF was reduced (final pending increments flushed, terminal
//!   `terminated` event emitted) AND the child exit status was reaped;
//! - kill does not lose pending deltas — kill never closes the reducer, the
//!   dying child's remaining stdout is reduced to EOF before `provExit`;
//! - stdin seq ordering is enforced; a gap is session-fatal, kills the child,
//!   and dead-letters later stdin writes;
//! - stderr forwarding is lossless and ordered per session;
//! - the session outlives `provExit` until stderr EOF so trailing stderr is
//!   not lost (grandchild-inherited stderr can delay this — bounded grace is
//!   documented P2/P3 work, same as Node's close semantics).

use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::kernel::{
    Command, ProvConfigWire, ProvProcessAggregateStatsWire, ProvProcessSessionStatsWire,
    ProvProcessStatsWire, Response, WriteLane, WriteSink, serialize_response,
    write_prov_process_batches,
};
use crate::procctl;

/// stdout observations. This channel is deliberately separate from stderr/exit
/// observations so credit-exhausted output can stop reducer input without
/// stopping process lifecycle or stderr forwarding.
pub(crate) enum StdoutData {
    Chunk(Vec<u8>),
    Eof,
    Error(String),
}

/// Non-stdout session observations: stderr, stdin failure, and child exit.
pub(crate) enum SessionEvent {
    StderrChunk(Vec<u8>),
    StderrEof,
    StderrError(String),
    StdinError(String),
    ChildExit {
        code: Option<i32>,
        signal: Option<String>,
    },
}

/// Control-plane messages into a session actor: never blocked behind data.
pub(crate) enum SessionControl {
    GrantOutputCredit(u64),
    Terminate,
}

pub(crate) enum StdinMsg {
    Bytes(Vec<u8>),
    Close,
}

/// Process-actor-side session record. Reducer state deliberately does NOT live
/// here — it belongs to the session actor thread.
struct SessionHandle {
    pid: u32,
    job: Option<procctl::SessionJob>,
    next_stdin_seq: u64,
    stdin_tx: crossbeam_channel::Sender<StdinMsg>,
    control_tx: crossbeam_channel::Sender<SessionControl>,
    stdin_poisoned: bool,
    join: Option<std::thread::JoinHandle<()>>,
    stats: SharedSessionStats,
}

#[derive(Debug, Default)]
struct SessionStats {
    reducer_input_bytes: u64,
    reducer_output_bytes: u64,
    credit_stall_count: u64,
    credit_stall: Duration,
    credit_stall_started: Option<Instant>,
    closed: bool,
}

type SharedSessionStats = Arc<Mutex<SessionStats>>;

impl SessionStats {
    fn note_input(&mut self, bytes: usize) {
        self.reducer_input_bytes = self.reducer_input_bytes.saturating_add(bytes as u64);
    }

    fn note_output(&mut self, bytes: u64) {
        self.reducer_output_bytes = self.reducer_output_bytes.saturating_add(bytes);
    }

    fn sync_credit_stall(&mut self, blocked: bool, now: Instant) {
        if self.closed {
            return;
        }
        match (blocked, self.credit_stall_started) {
            (true, None) => {
                self.credit_stall_count = self.credit_stall_count.saturating_add(1);
                self.credit_stall_started = Some(now);
            }
            (false, Some(started)) => {
                self.credit_stall = self
                    .credit_stall
                    .saturating_add(now.duration_since(started));
                self.credit_stall_started = None;
            }
            _ => {}
        }
    }

    fn close(&mut self, now: Instant) {
        if let Some(started) = self.credit_stall_started.take() {
            self.credit_stall = self
                .credit_stall
                .saturating_add(now.duration_since(started));
        }
        self.closed = true;
    }

    fn snapshot(&self, now: Instant) -> ProvProcessStatsWire {
        let active_stall = if self.closed {
            Duration::ZERO
        } else {
            self.credit_stall_started
                .map(|started| now.duration_since(started))
                .unwrap_or_default()
        };
        ProvProcessStatsWire {
            reducer_input_bytes: self.reducer_input_bytes,
            reducer_output_bytes: self.reducer_output_bytes,
            credit_stall_count: self.credit_stall_count,
            credit_stall_ms: (self.credit_stall + active_stall).as_secs_f64() * 1_000.0,
            credit_stalled: !self.closed && self.credit_stall_started.is_some(),
        }
    }
}

fn shared_stats_snapshot(stats: &SharedSessionStats, now: Instant) -> ProvProcessStatsWire {
    stats.lock().expect("session stats poisoned").snapshot(now)
}

fn close_shared_stats(stats: &SharedSessionStats, now: Instant) {
    stats.lock().expect("session stats poisoned").close(now);
}

fn json_str(value: &str) -> String {
    serde_json::to_string(value).expect("string serialization")
}

fn fatal_line(session_id: &str, reason: &str) -> String {
    format!(
        "{{\"type\":\"provFatal\",\"sessionId\":{},\"reason\":{}}}",
        json_str(session_id),
        json_str(reason),
    )
}

fn write_fatal(write_tx: &WriteSink, session_id: &str, reason: &str) {
    let _ = write_tx.send(fatal_line(session_id, reason));
}

fn write_fatal_lane(write_tx: &WriteSink, session_id: &str, reason: &str) {
    let _ = write_tx.send_lane(
        WriteLane::ProvStdout,
        session_id,
        fatal_line(session_id, reason),
    );
}

fn write_stderr_chunk(write_tx: &WriteSink, session_id: &str, seq: u64, bytes: &[u8]) {
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    let line = format!(
        "{{\"type\":\"provStderr\",\"sessionId\":{},\"seq\":{seq},\"bytes\":\"{encoded}\"}}",
        json_str(session_id),
    );
    let _ = write_tx.send_lane(WriteLane::ProvStderr, session_id, line);
}

fn write_stderr_eof(write_tx: &WriteSink, session_id: &str) {
    let line = format!(
        "{{\"type\":\"provStderrEof\",\"sessionId\":{}}}",
        json_str(session_id),
    );
    let _ = write_tx.send_lane(WriteLane::ProvStderr, session_id, line);
}

fn write_exit(
    write_tx: &WriteSink,
    session_id: &str,
    code: Option<i32>,
    signal: Option<&str>,
    stats: &ProvProcessStatsWire,
) {
    let code_part = match code {
        Some(code) => format!("{code}"),
        None => "null".to_owned(),
    };
    let signal_part = match signal {
        Some(signal) => json_str(signal),
        None => "null".to_owned(),
    };
    let stats_part = serde_json::to_string(stats).expect("prov session stats serialize");
    let line = format!(
        "{{\"type\":\"provExit\",\"sessionId\":{},\"exitCode\":{code_part},\"signalCode\":{signal_part},\"stats\":{stats_part}}}",
        json_str(session_id),
    );
    let _ = write_tx.send_lane(WriteLane::ProvStdout, session_id, line);
}

fn write_error_frame(write_tx: &WriteSink, message: &str) {
    if let Some(line) = serialize_response(&Response::Error {
        id: 0,
        message: message.to_owned(),
    }) {
        let _ = write_tx.send(line);
    }
}

// ---------------------------------------------------------------------------
// per-session IO threads
// ---------------------------------------------------------------------------

fn spawn_stdin_writer(
    mut stdin: std::process::ChildStdin,
    rx: crossbeam_channel::Receiver<StdinMsg>,
    data_tx: crossbeam_channel::Sender<SessionEvent>,
) -> std::thread::JoinHandle<()> {
    use std::io::Write;
    std::thread::spawn(move || {
        while let Ok(message) = rx.recv() {
            match message {
                StdinMsg::Bytes(bytes) => {
                    let result = stdin.write_all(&bytes).and_then(|()| stdin.flush());
                    if result.is_err() {
                        // Broken pipe means the child closed stdin; the control
                        // plane is dead for this session even though stdout may
                        // still drain. Report once, then stop writing. The send
                        // cannot block forever: the session actor dropping the
                        // receiver wakes blocked senders with a disconnect.
                        let _ = data_tx.send(SessionEvent::StdinError(
                            "child stdin write failed".to_owned(),
                        ));
                        return;
                    }
                }
                StdinMsg::Close => return,
            }
        }
    })
}

fn spawn_stdout_reader(
    mut stdout: std::process::ChildStdout,
    data_tx: crossbeam_channel::Sender<StdoutData>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match stdout.read(&mut buf) {
                Ok(0) => {
                    let _ = data_tx.send(StdoutData::Eof);
                    return;
                }
                Ok(n) => {
                    if data_tx.send(StdoutData::Chunk(buf[..n].to_vec())).is_err() {
                        return;
                    }
                }
                Err(error) => {
                    let _ = data_tx.send(StdoutData::Error(format!(
                        "child stdout read failed: {error}"
                    )));
                    return;
                }
            }
        }
    })
}

fn spawn_stderr_reader(
    mut stderr: std::process::ChildStderr,
    data_tx: crossbeam_channel::Sender<SessionEvent>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            match stderr.read(&mut buf) {
                Ok(0) => {
                    let _ = data_tx.send(SessionEvent::StderrEof);
                    return;
                }
                Ok(n) => {
                    if data_tx
                        .send(SessionEvent::StderrChunk(buf[..n].to_vec()))
                        .is_err()
                    {
                        return;
                    }
                }
                Err(error) => {
                    let _ = data_tx.send(SessionEvent::StderrError(format!(
                        "child stderr read failed: {error}"
                    )));
                    return;
                }
            }
        }
    })
}

fn spawn_waiter(
    mut child: std::process::Child,
    data_tx: crossbeam_channel::Sender<SessionEvent>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let waited = child.wait();
        let (code, signal) = match waited {
            Ok(status) => {
                #[cfg(unix)]
                {
                    use std::os::unix::process::ExitStatusExt;
                    (status.code(), status.signal().map(signal_name))
                }
                #[cfg(not(unix))]
                {
                    (status.code(), None)
                }
            }
            Err(_) => (None, None),
        };
        let _ = data_tx.send(SessionEvent::ChildExit { code, signal });
    })
}

#[cfg(unix)]
fn signal_name(signal: i32) -> String {
    #[allow(clippy::collapsible_else_if)]
    let name = if signal == libc::SIGHUP {
        "SIGHUP"
    } else if signal == libc::SIGINT {
        "SIGINT"
    } else if signal == libc::SIGQUIT {
        "SIGQUIT"
    } else if signal == libc::SIGKILL {
        "SIGKILL"
    } else if signal == libc::SIGTERM {
        "SIGTERM"
    } else if signal == libc::SIGPIPE {
        "SIGPIPE"
    } else if signal == libc::SIGUSR1 {
        "SIGUSR1"
    } else if signal == libc::SIGUSR2 {
        "SIGUSR2"
    } else if signal == libc::SIGSTOP {
        "SIGSTOP"
    } else if signal == libc::SIGCONT {
        "SIGCONT"
    } else {
        return signal.to_string();
    };
    name.to_owned()
}

// ---------------------------------------------------------------------------
// session actor — sole owner of the reducer for one session
// ---------------------------------------------------------------------------

pub(crate) const DEFAULT_INITIAL_OUTPUT_CREDIT_BYTES: u64 = 2 * 1024 * 1024;

/// Consumer-visible payload cost of one batch. Claude's cost is the decoded
/// reduced wire bytes. Codex emits semantic events instead: passthrough frames
/// cost their original line bytes and increments cost their carried text bytes.
/// The exact unit matters less than using the same unit on the client's grant.
fn batch_output_cost(batch: &provcore::Batch) -> u64 {
    batch
        .events
        .iter()
        .map(|event| match event {
            provcore::ProvEvent::WireBytes { bytes } => bytes.len() as u64,
            provcore::ProvEvent::Raw { line } => line.len() as u64,
            provcore::ProvEvent::TextInc { text, .. } => text.len() as u64,
            provcore::ProvEvent::OutInc { text, .. } => text.len() as u64,
            provcore::ProvEvent::Terminated { .. } => 0,
        })
        .sum()
}

/// Byte-credit output gate for one process session. Batches stay atomic and in
/// order: a partially affordable batch waits whole rather than splitting the
/// reducer's batch framing. Zero-byte lifecycle batches can pass only when no
/// byte-carrying batch ahead of them is waiting.
///
/// One codex passthrough frame is indivisible and may exceed the credit
/// window. A strict conservation rule deadlocks such a batch forever: the
/// production consumer replenishes only what it consumed, so available credit
/// never climbs past the window it started with. The exemption is therefore
/// window-gated debt: a batch whose cost exceeds the configured initial
/// window may emit into credit debt — but only while available credit is
/// positive, so at most one oversized frame is ever in flight beyond repaid
/// credit and later grants first repay the debt. Within-window batches never
/// use this escape even when unaffordable: accumulation-friendly consumers
/// can still assemble them, so ordinary backpressure semantics stay strict.
/// A zero initial window disables the exemption entirely: the client drives
/// output entirely by explicit grants and can size them for any frame.
struct OutputCredit {
    available: i128,
    window: u64,
    pending: VecDeque<provcore::Batch>,
}

impl OutputCredit {
    fn new(initial: u64) -> Self {
        Self {
            available: initial as i128,
            window: initial,
            pending: VecDeque::new(),
        }
    }

    fn grant(&mut self, bytes: u64) {
        self.available = self
            .available
            .saturating_add(bytes as i128)
            .min(u64::MAX as i128);
    }

    fn enqueue(&mut self, batches: Vec<provcore::Batch>) {
        self.pending.extend(batches);
    }

    fn blocked(&self) -> bool {
        !self.pending.is_empty()
    }

    /// Emits all affordable queued batches and returns their decoded wire-byte
    /// total. Zero-byte lifecycle batches pass through without consuming credit.
    fn drain(&mut self, session_id: &str, batch_seq: &mut u64, write_tx: &WriteSink) -> u64 {
        let mut emitted_bytes = 0u64;
        while let Some(batch) = self.pending.front() {
            if batch.events.is_empty() {
                self.pending.pop_front();
                continue;
            }
            let output_cost = batch_output_cost(batch);
            let cost = output_cost as i128;
            if cost > self.available {
                let oversized = self.window > 0 && output_cost > self.window;
                if !oversized || self.available <= 0 {
                    break;
                }
                // Window-gated debt exemption: emit the indivisible frame now,
                // repay from later grants. See the type-level comment.
            }
            let batch = self.pending.pop_front().expect("front checked");
            self.available -= cost;
            emitted_bytes = emitted_bytes.saturating_add(output_cost);
            write_prov_process_batches(session_id, batch_seq, vec![batch], write_tx);
        }
        emitted_bytes
    }
}

struct SessionState {
    core: provcore::ProviderMode,
    output: OutputCredit,
    batch_seq: u64,
    stderr_seq: u64,
    stdout_eof: bool,
    stderr_eof: bool,
    child_exit: Option<(Option<i32>, Option<String>)>,
    exit_emitted: bool,
    stats: SharedSessionStats,
}

impl SessionState {
    fn sync_credit_stall(&self) {
        self.stats
            .lock()
            .expect("session stats poisoned")
            .sync_credit_stall(self.output.blocked(), Instant::now());
    }

    fn note_output(&self, bytes: u64) {
        if bytes > 0 {
            self.stats
                .lock()
                .expect("session stats poisoned")
                .note_output(bytes);
        }
    }

    fn note_input(&self, bytes: usize) {
        if bytes > 0 {
            self.stats
                .lock()
                .expect("session stats poisoned")
                .note_input(bytes);
        }
    }

    fn enqueue_output(
        &mut self,
        session_id: &str,
        batches: Vec<provcore::Batch>,
        write_tx: &WriteSink,
    ) {
        self.output.enqueue(batches);
        let emitted = self.output.drain(session_id, &mut self.batch_seq, write_tx);
        self.note_output(emitted);
        self.sync_credit_stall();
    }

    fn drain_output(&mut self, session_id: &str, write_tx: &WriteSink) {
        let emitted = self.output.drain(session_id, &mut self.batch_seq, write_tx);
        self.note_output(emitted);
        self.sync_credit_stall();
    }

    /// Exit is queued only after every reduced stdout batch for EOF has been
    /// credit-admitted into the stdout lane. That keeps reduced bytes before
    /// exit without letting credit reorder or drop either frame.
    fn maybe_finish(&mut self, session_id: &str, write_tx: &WriteSink) -> bool {
        self.sync_credit_stall();
        if !self.exit_emitted
            && self.stdout_eof
            && self.child_exit.is_some()
            && !self.output.blocked()
        {
            let (code, signal) = self.child_exit.clone().expect("checked above");
            self.exit_emitted = true;
            let stats = shared_stats_snapshot(&self.stats, Instant::now());
            write_exit(write_tx, session_id, code, signal.as_deref(), &stats);
        }
        self.exit_emitted && self.stderr_eof
    }
}

#[allow(clippy::too_many_arguments)] // channel endpoints are independent planes; grouping would obscure ownership
fn run_session_actor(
    session_id: String,
    core: provcore::ProviderMode,
    initial_output_credit: u64,
    stdout_rx: crossbeam_channel::Receiver<StdoutData>,
    event_rx: crossbeam_channel::Receiver<SessionEvent>,
    control_rx: crossbeam_channel::Receiver<SessionControl>,
    write_tx: WriteSink,
    done_tx: crossbeam_channel::Sender<String>,
    stats: SharedSessionStats,
) {
    let epoch = Instant::now();
    let now_ms = |epoch: Instant| epoch.elapsed().as_secs_f64() * 1000.0;
    let mut state = SessionState {
        core,
        output: OutputCredit::new(initial_output_credit),
        batch_seq: 0,
        stderr_seq: 0,
        stdout_eof: false,
        stderr_eof: false,
        child_exit: None,
        exit_emitted: false,
        stats,
    };

    // Channel disconnect is not a termination signal for the two data planes:
    // every IO thread sends its terminal message before exiting, so once a
    // disconnect is observed all buffered messages — including the terminal
    // one — have already been consumed. The stdout drain in particular may
    // outlive every event-plane thread (large credit-blocked output with a
    // long-exited child), so breaking on disconnect would truncate output.
    let mut stdout_open = true;
    let mut event_open = true;

    'outer: loop {
        let now = now_ms(epoch);
        let timer_rx = match state.core.next_flush_deadline() {
            Some(deadline) if deadline.is_finite() => {
                let wait = (deadline - now).max(0.0);
                crossbeam_channel::after(Duration::from_secs_f64(wait / 1000.0))
            }
            _ => crossbeam_channel::never(),
        };
        // Once even one batch is waiting for credit the reducer must stop
        // consuming stdout. The bounded stdout channel then fills, after which
        // the OS pipe throttles the child; stderr/exit/control remain live.
        let stdout_select_rx = if !stdout_open || state.stdout_eof || state.output.blocked() {
            crossbeam_channel::never()
        } else {
            stdout_rx.clone()
        };
        let event_select_rx = if event_open {
            event_rx.clone()
        } else {
            crossbeam_channel::never()
        };
        crossbeam_channel::select! {
            recv(control_rx) -> control => {
                match control {
                    Ok(SessionControl::GrantOutputCredit(bytes)) => {
                        state.output.grant(bytes);
                        state.drain_output(&session_id, &write_tx);
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                    // Teardown: no further reduction, no further events. A
                    // disconnect means the process actor is gone — same exit.
                    Ok(SessionControl::Terminate) | Err(_) => {
                        state.core.close();
                        break 'outer;
                    }
                }
            }
            recv(stdout_select_rx) -> message => {
                let Ok(message) = message else {
                    stdout_open = false;
                    continue 'outer;
                };
                let now = now_ms(epoch);
                match message {
                    StdoutData::Chunk(bytes) => {
                        state.note_input(bytes.len());
                        let batches = state.core.feed(&bytes, now);
                        state.enqueue_output(&session_id, batches, &write_tx);
                    }
                    StdoutData::Eof => {
                        // EOF drain: trailing partial line + pending increments
                        // are flushed and the terminal event emitted before any
                        // exit event can follow.
                        let batches = state.core.eof(now);
                        state.enqueue_output(&session_id, batches, &write_tx);
                        state.stdout_eof = true;
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                    StdoutData::Error(message) => {
                        state.core.close();
                        state.stdout_eof = true;
                        write_fatal_lane(&write_tx, &session_id, &message);
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                }
            }
            recv(event_select_rx) -> message => {
                let Ok(message) = message else {
                    event_open = false;
                    continue 'outer;
                };
                match message {
                    SessionEvent::StderrChunk(bytes) => {
                        state.stderr_seq += 1;
                        write_stderr_chunk(&write_tx, &session_id, state.stderr_seq, &bytes);
                    }
                    SessionEvent::StderrEof => {
                        state.stderr_eof = true;
                        write_stderr_eof(&write_tx, &session_id);
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                    SessionEvent::StderrError(message) => {
                        state.stderr_eof = true;
                        write_fatal_lane(&write_tx, &session_id, &message);
                        write_stderr_eof(&write_tx, &session_id);
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                    SessionEvent::StdinError(message) => {
                        write_fatal_lane(&write_tx, &session_id, &message);
                    }
                    SessionEvent::ChildExit { code, signal } => {
                        state.child_exit = Some((code, signal));
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                }
            }
            recv(timer_rx) -> _ => {
                let now = now_ms(epoch);
                if state
                    .core
                    .next_flush_deadline()
                    .is_some_and(|deadline| deadline <= now)
                {
                    let batches = state.core.flush_tick(now);
                    state.enqueue_output(&session_id, batches, &write_tx);
                    if state.maybe_finish(&session_id, &write_tx) {
                        break 'outer;
                    }
                }
            }
        }
    }

    // Dropping the receivers disconnects the data channels: any IO thread blocked
    // on a full bounded channel wakes with a send error and exits. Completion
    // then goes to the process actor, which joins this thread.
    drop(stdout_rx);
    drop(event_rx);
    close_shared_stats(&state.stats, Instant::now());
    let _ = done_tx.send(session_id);
}

// ---------------------------------------------------------------------------
// spawn — two phases so the acknowledgement is ordered before any event
// ---------------------------------------------------------------------------

pub(crate) struct SpawnSpec {
    pub provider: Option<String>,
    pub mode: Option<String>,
    pub shell: bool,
    pub argv: Vec<String>,
    pub env: Option<Vec<(String, String)>>,
    pub cwd: Option<String>,
    pub config: ProvConfigWire,
}

/// Everything needed to start a session, created before the spawn
/// acknowledgement goes on the wire. No threads run yet: child output produced
/// in this window waits in the pipe buffers, so nothing is lost or reordered.
struct PreparedSession {
    pid: u32,
    job: Option<procctl::SessionJob>,
    job_protected: bool,
    child: std::process::Child,
    stdin: std::process::ChildStdin,
    stdout: std::process::ChildStdout,
    stderr: std::process::ChildStderr,
    core: provcore::ProviderMode,
    stdin_tx: crossbeam_channel::Sender<StdinMsg>,
    stdin_rx: crossbeam_channel::Receiver<StdinMsg>,
    control_tx: crossbeam_channel::Sender<SessionControl>,
    control_rx: crossbeam_channel::Receiver<SessionControl>,
    stdout_tx: crossbeam_channel::Sender<StdoutData>,
    stdout_rx: crossbeam_channel::Receiver<StdoutData>,
    event_tx: crossbeam_channel::Sender<SessionEvent>,
    event_rx: crossbeam_channel::Receiver<SessionEvent>,
    stats: SharedSessionStats,
}

pub(crate) fn build_reducer(
    config: &ProvConfigWire,
    provider: Option<&str>,
    mode: Option<&str>,
) -> Result<provcore::ProviderMode, String> {
    // Backward compatibility: M6 clients had no provider field and used either
    // an absent mode or "reducer" for Claude. New codex clients must name the
    // provider explicitly so an older daemon cannot silently apply the wrong reducer.
    let provider = provider.unwrap_or("claude-stream-json");
    match (provider, mode) {
        ("claude-stream-json", None | Some("reducer")) => {
            let mut reducer_config = provcore::ClaudeReducerConfig::default();
            if let Some(ms) = config.flush_interval_ms {
                reducer_config.flush_interval_ms = ms;
            }
            if let Some(cap) = config.batch_byte_cap {
                reducer_config.batch_byte_cap = cap;
            }
            if let Some(cap) = config.batch_event_cap {
                reducer_config.batch_event_cap = cap;
            }
            // maxMessageBytes is deliberately not applied, matching provOpen: the
            // Claude SDK has no line cap and malformed/oversized lines pass through.
            Ok(provcore::ProviderMode::claude(reducer_config))
        }
        ("codex-app-server", None | Some("semantic")) => {
            let mut core_config = provcore::ProvcoreConfig::default();
            if let Some(ms) = config.flush_interval_ms {
                core_config.flush_interval_ms = ms;
            }
            if let Some(max) = config.max_message_bytes {
                core_config.max_message_bytes = max;
            }
            if let Some(cap) = config.batch_byte_cap {
                core_config.batch_byte_cap = cap;
            }
            if let Some(cap) = config.batch_event_cap {
                core_config.batch_event_cap = cap;
            }
            Ok(provcore::ProviderMode::codex(core_config))
        }
        ("acp-jsonrpc" | "cursor-stream-json" | "opencode-stream", None | Some("reducer")) => {
            macro_rules! reducer {
                ($kind:ident, $config:ident) => {{
                    let mut options = provcore::$config::default();
                    if let Some(ms) = config.flush_interval_ms {
                        options.flush_interval_ms = ms;
                    }
                    if let Some(cap) = config.batch_byte_cap {
                        options.batch_byte_cap = cap;
                    }
                    if let Some(cap) = config.batch_event_cap {
                        options.batch_event_cap = cap;
                    }
                    Ok(provcore::ProviderMode::$kind(options))
                }};
            }
            match provider {
                "acp-jsonrpc" => reducer!(acp, AcpReducerConfig),
                "cursor-stream-json" => reducer!(cursor, CursorReducerConfig),
                _ => reducer!(opencode, OpenCodeReducerConfig),
            }
        }
        (
            "claude-stream-json" | "codex-app-server" | "acp-jsonrpc" | "cursor-stream-json"
            | "opencode-stream",
            Some(mode),
        ) => Err(format!("unsupported provSpawn mode: {mode}")),
        _ => Err(format!("unsupported provSpawn provider: {provider}")),
    }
}

/// Windows/libuv spawn parity for custom environments (Node on Windows is
/// libuv). libuv's `make_program_env` copies a fixed set of system variables
/// from the parent environment into every custom environment block unless the
/// caller already defines them (case-insensitive): winsock fails to initialize
/// without SYSTEMROOT, several APIs need TEMP, and Cygwin-derived runtimes
/// need the rest. Node-spawned children therefore always see these variables;
/// a Rust `env_clear` replacement block does not — node.exe aborts inside
/// `InitializeOncePerProcess` at startup, which is invisible to callers unless
/// stderr is captured. The values come from the daemon's own environment,
/// exactly like libuv copies them from the immediate parent.
#[cfg(windows)]
fn inject_libuv_required_env_vars(
    command: &mut std::process::Command,
    user_env: &[(String, String)],
) {
    // Keep sorted, mirroring libuv's required_vars table.
    const REQUIRED: [&str; 11] = [
        "HOMEDRIVE",
        "HOMEPATH",
        "LOGONSERVER",
        "PATH",
        "SYSTEMDRIVE",
        "SYSTEMROOT",
        "TEMP",
        "USERDOMAIN",
        "USERNAME",
        "USERPROFILE",
        "WINDIR",
    ];
    for name in REQUIRED {
        let present = user_env
            .iter()
            .any(|(key, _)| key.eq_ignore_ascii_case(name));
        if present {
            continue;
        }
        if let Ok(value) = std::env::var(name) {
            command.env(name, value);
        }
    }
}

/// Construct the platform shell invocation used by Node's `shell: true`. The
/// input is one already-composed command line; quoting individual arguments is
/// intentionally the TypeScript resolver's job, exactly as it is for Node.
fn shell_spawn_command(program: &str) -> std::process::Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let shell = std::env::var("ComSpec").unwrap_or_else(|_| "cmd.exe".to_owned());
        let mut command = std::process::Command::new(shell);
        command.args(["/d", "/s", "/c"]);
        // Node/libuv wraps the composed command line in one pair of quotes and
        // disables its normal argv requoting for it. raw_arg is the exact std
        // equivalent; without it cmd.exe's first/last-quote rule can split the line.
        command.raw_arg(format!("\"{program}\""));
        command
    }
    #[cfg(not(windows))]
    {
        let mut command = std::process::Command::new("/bin/sh");
        command.arg("-c").arg(program);
        command
    }
}

fn prepare_session(spec: &SpawnSpec) -> Result<PreparedSession, String> {
    // Arm the platform tree-protection layer before the first child can exist.
    // OnceLock makes repeat calls free; ordering within this actor guarantees
    // the daemon is inside its job before any spawn reaches CreateProcess.
    procctl::initialize();
    let program = spec
        .argv
        .first()
        .ok_or_else(|| "provSpawn argv must not be empty".to_owned())?;
    if spec.shell && spec.argv.len() != 1 {
        return Err("provSpawn shell:true requires one composed command line".to_owned());
    }
    let mut command = if spec.shell {
        shell_spawn_command(program)
    } else {
        let mut command = std::process::Command::new(program);
        command.args(&spec.argv[1..]);
        command
    };
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(cwd) = &spec.cwd {
        command.current_dir(cwd);
    }
    if let Some(env) = &spec.env {
        // Node spawn parity: a supplied environment REPLACES the inherited one
        // rather than overlaying it. Absent env inherits the daemon environment.
        command.env_clear();
        for (key, value) in env {
            command.env(key, value);
        }
        #[cfg(windows)]
        inject_libuv_required_env_vars(&mut command, env);
    }
    procctl::prepare_command(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("spawn {program:?} failed: {error}"))?;
    let pid = child.id();
    let job_protected = procctl::protect_child(pid);
    let job = procctl::session_job(pid);
    let stdin = child.stdin.take().ok_or("child stdin unavailable")?;
    let stdout = child.stdout.take().ok_or("child stdout unavailable")?;
    let stderr = child.stderr.take().ok_or("child stderr unavailable")?;

    // Bounded stdout plane: credit-exhausted output stops the reducer input,
    // this channel fills, and pipe flow control throttles the child instead of
    // growing daemon memory. stderr/exit use a separate bounded channel so a
    // stalled consumer never silences lifecycle or stderr frames.
    let (stdout_tx, stdout_rx) = crossbeam_channel::bounded::<StdoutData>(64);
    let (event_tx, event_rx) = crossbeam_channel::bounded::<SessionEvent>(64);
    let (control_tx, control_rx) = crossbeam_channel::unbounded::<SessionControl>();
    let (stdin_tx, stdin_rx) = crossbeam_channel::unbounded::<StdinMsg>();
    let stats = Arc::new(Mutex::new(SessionStats::default()));

    Ok(PreparedSession {
        pid,
        job,
        job_protected,
        child,
        stdin,
        stdout,
        stderr,
        core: build_reducer(&spec.config, spec.provider.as_deref(), spec.mode.as_deref())?,
        stdin_tx,
        stdin_rx,
        control_tx,
        control_rx,
        stdout_tx,
        stdout_rx,
        event_tx,
        event_rx,
        stats,
    })
}

/// Start all session threads. Called only AFTER the spawn acknowledgement was
/// queued on the wire, so events can never precede it.
fn start_session(
    prepared: PreparedSession,
    write_tx: &WriteSink,
    done_tx: &crossbeam_channel::Sender<String>,
    session_id: &str,
    initial_output_credit: u64,
) -> SessionHandle {
    let stdin_writer =
        spawn_stdin_writer(prepared.stdin, prepared.stdin_rx, prepared.event_tx.clone());
    let stdout_reader = spawn_stdout_reader(prepared.stdout, prepared.stdout_tx.clone());
    let stderr_reader = spawn_stderr_reader(prepared.stderr, prepared.event_tx.clone());
    let waiter = spawn_waiter(prepared.child, prepared.event_tx.clone());
    drop(prepared.stdout_tx);
    drop(prepared.event_tx);
    // IO helper threads are detached by design (module comment): their join
    // handles are intentionally dropped. They self-terminate on pipe EOF or
    // data-channel disconnect and hold no shared resources.
    drop(stdin_writer);
    drop(stdout_reader);
    drop(stderr_reader);
    drop(waiter);

    let session_id_owned = session_id.to_owned();
    let session_write_tx = write_tx.clone();
    let session_done_tx = done_tx.clone();
    let actor_stats = prepared.stats.clone();
    let handle_stats = prepared.stats.clone();
    let join = std::thread::spawn(move || {
        run_session_actor(
            session_id_owned,
            prepared.core,
            initial_output_credit,
            prepared.stdout_rx,
            prepared.event_rx,
            prepared.control_rx,
            session_write_tx,
            session_done_tx,
            actor_stats,
        );
    });

    SessionHandle {
        pid: prepared.pid,
        job: prepared.job,
        next_stdin_seq: 0,
        stdin_tx: prepared.stdin_tx,
        control_tx: prepared.control_tx,
        stdin_poisoned: false,
        join: Some(join),
        stats: handle_stats,
    }
}

// ---------------------------------------------------------------------------
// process actor — control plane
// ---------------------------------------------------------------------------

/// Daemon-lifetime totals for sessions that already left the active map. Active
/// session counters are folded into query responses at read time.
#[derive(Debug, Default, Clone, Copy)]
struct ProcessPlaneTotals {
    sessions_spawned: u64,
    sessions_spawn_failed: u64,
    sessions_completed: u64,
    sessions_terminated: u64,
    sessions_kill_requested: u64,
    reducer_input_bytes: u64,
    reducer_output_bytes: u64,
    credit_stall_count: u64,
    credit_stall_ms: f64,
}

impl ProcessPlaneTotals {
    fn add_final_stats(&mut self, stats: ProvProcessStatsWire) {
        self.reducer_input_bytes = self
            .reducer_input_bytes
            .saturating_add(stats.reducer_input_bytes);
        self.reducer_output_bytes = self
            .reducer_output_bytes
            .saturating_add(stats.reducer_output_bytes);
        self.credit_stall_count = self
            .credit_stall_count
            .saturating_add(stats.credit_stall_count);
        self.credit_stall_ms += stats.credit_stall_ms;
    }
}

fn poison_stdin(
    sessions: &mut HashMap<String, SessionHandle>,
    session_id: &str,
    write_tx: &WriteSink,
    reason: String,
) {
    // Control-plane corruption is session-fatal: kill the child so the SDK
    // cannot continue with a silently corrupt prompt stream, and dead-letter
    // later stdin writes. Reduction of remaining stdout still drains to EOF
    // before the exit event — no pending deltas are lost.
    if let Some(handle) = sessions.get_mut(session_id) {
        handle.stdin_poisoned = true;
        let _ = procctl::kill_session_child(handle.pid, handle.job.as_ref(), "SIGKILL");
    }
    write_fatal(write_tx, session_id, &reason);
}

fn teardown_session(mut handle: SessionHandle) -> ProvProcessStatsWire {
    let _ = procctl::kill_session_child(handle.pid, handle.job.as_ref(), "SIGKILL");
    let _ = handle.control_tx.send(SessionControl::Terminate);
    // Dropping the stdin sender unblocks the writer thread; the session actor
    // exits on Terminate without further events.
    drop(handle.stdin_tx);
    if let Some(join) = handle.join.take() {
        // The session actor never performs IO — reducer compute plus
        // non-blocking sends only — so this join is prompt and deadlock-free.
        let _ = join.join();
    }
    shared_stats_snapshot(&handle.stats, Instant::now())
}

fn handle_command(
    command: Command,
    sessions: &mut HashMap<String, SessionHandle>,
    totals: &mut ProcessPlaneTotals,
    write_tx: &WriteSink,
    done_tx: &crossbeam_channel::Sender<String>,
) {
    match command {
        Command::ProvSpawn {
            id,
            session_id,
            provider,
            mode,
            shell,
            argv,
            env,
            cwd,
            config,
            initial_output_credit_bytes,
        } => {
            // Provider/mode compatibility is validated by build_reducer during
            // preparation so legacy modeless Claude spawns keep their exact behavior.
            if sessions.contains_key(&session_id) {
                if let Some(line) = serialize_response(&Response::Error {
                    id,
                    message: format!("prov process session already open: {session_id}"),
                }) {
                    let _ = write_tx.send(line);
                }
                return;
            }
            let initial_output_credit =
                initial_output_credit_bytes.unwrap_or(DEFAULT_INITIAL_OUTPUT_CREDIT_BYTES);
            let spec = SpawnSpec {
                provider,
                mode,
                shell: shell.unwrap_or(false),
                argv,
                env: env.map(|env| env.into_iter().collect()),
                cwd,
                config,
            };
            match prepare_session(&spec) {
                Err(message) => {
                    totals.sessions_spawn_failed = totals.sessions_spawn_failed.saturating_add(1);
                    if let Some(line) = serialize_response(&Response::Error { id, message }) {
                        let _ = write_tx.send(line);
                    }
                }
                Ok(prepared) => {
                    totals.sessions_spawned = totals.sessions_spawned.saturating_add(1);
                    let pid = prepared.pid;
                    let job_protected = prepared.job_protected;
                    // Ordering contract: the acknowledgement MUST be queued
                    // before any session event. Threads start only after this
                    // send, so nothing the child already produced can overtake it.
                    if let Some(line) = serialize_response(&Response::ProvSpawned {
                        id,
                        session_id: session_id.clone(),
                        pid,
                        job_protected,
                    }) {
                        let _ = write_tx.send(line);
                    }
                    let handle = start_session(
                        prepared,
                        write_tx,
                        done_tx,
                        &session_id,
                        initial_output_credit,
                    );
                    sessions.insert(session_id, handle);
                }
            }
        }
        Command::ProvStdin {
            session_id,
            seq,
            bytes,
        } => {
            // Stdin races a failed spawn or an exit, which the client hears about
            // on their own frames. An error here has no session to belong to, and
            // the client would fail every live session over it.
            let Some(handle) = sessions.get_mut(&session_id) else {
                return;
            };
            if handle.stdin_poisoned {
                return;
            }
            if seq != handle.next_stdin_seq {
                let reason = format!(
                    "provStdin seq gap on {session_id}: expected {}, got {seq}",
                    handle.next_stdin_seq
                );
                totals.sessions_kill_requested = totals.sessions_kill_requested.saturating_add(1);
                poison_stdin(sessions, &session_id, write_tx, reason);
                return;
            }
            handle.next_stdin_seq += 1;
            use base64::Engine;
            let decoded = match base64::engine::general_purpose::STANDARD.decode(&bytes) {
                Ok(decoded) => decoded,
                Err(error) => {
                    write_error_frame(write_tx, &format!("invalid base64: {error}"));
                    return;
                }
            };
            if handle.stdin_tx.send(StdinMsg::Bytes(decoded)).is_err() {
                handle.stdin_poisoned = true;
                write_fatal(write_tx, &session_id, "child stdin writer is closed");
            }
        }
        Command::ProvStdinClose { session_id } => {
            if let Some(handle) = sessions.get(&session_id) {
                let _ = handle.stdin_tx.send(StdinMsg::Close);
            }
        }
        Command::ProvKill { session_id, signal } => {
            if let Some(handle) = sessions.get(&session_id) {
                totals.sessions_kill_requested = totals.sessions_kill_requested.saturating_add(1);
                let signal = signal.as_deref().unwrap_or("SIGTERM");
                // Best effort: the exit event is the source of truth. A failure
                // here usually means the child is already gone, which is the
                // state the caller wanted; genuine anomalies surface as fatal.
                if let Err(error) =
                    procctl::kill_session_child(handle.pid, handle.job.as_ref(), signal)
                {
                    write_fatal(write_tx, &session_id, &format!("kill failed: {error}"));
                }
            }
        }
        Command::ProvCredit { session_id, bytes } => {
            // Fire-and-forget: credits for a removed session are dropped because
            // teardown legitimately races the consumer's drain loop.
            if let Some(handle) = sessions.get(&session_id) {
                let _ = handle
                    .control_tx
                    .send(SessionControl::GrantOutputCredit(bytes));
            }
        }
        Command::ProvTerminate { session_id, id } => {
            // Session-scoped teardown: kill the child, stop the reducer, drop
            // the stdin control channel. Idempotent — tearing down an absent
            // session is success because the end state is identical.
            let mut final_stats = None;
            if let Some(handle) = sessions.remove(&session_id) {
                let stats = teardown_session(handle);
                totals.sessions_terminated = totals.sessions_terminated.saturating_add(1);
                totals.add_final_stats(stats);
                final_stats = Some(stats);
            }
            if let Some(id) = id
                && let Some(line) = serialize_response(&Response::ProvTerminated {
                    id,
                    session_id: session_id.clone(),
                    stats: final_stats,
                })
            {
                let _ = write_tx.send(line);
            }
        }
        Command::ProvStats { id, session_id } => {
            let now = Instant::now();
            let mut rows = Vec::new();
            let mut aggregate = ProvProcessAggregateStatsWire {
                sessions_spawned: totals.sessions_spawned,
                sessions_spawn_failed: totals.sessions_spawn_failed,
                sessions_completed: totals.sessions_completed,
                sessions_terminated: totals.sessions_terminated,
                sessions_kill_requested: totals.sessions_kill_requested,
                sessions_active: sessions.len() as u64,
                reducer_input_bytes: totals.reducer_input_bytes,
                reducer_output_bytes: totals.reducer_output_bytes,
                credit_stall_count: totals.credit_stall_count,
                credit_stall_ms: totals.credit_stall_ms,
            };
            for (active_session_id, handle) in sessions.iter() {
                let stats = shared_stats_snapshot(&handle.stats, now);
                aggregate.reducer_input_bytes = aggregate
                    .reducer_input_bytes
                    .saturating_add(stats.reducer_input_bytes);
                aggregate.reducer_output_bytes = aggregate
                    .reducer_output_bytes
                    .saturating_add(stats.reducer_output_bytes);
                aggregate.credit_stall_count = aggregate
                    .credit_stall_count
                    .saturating_add(stats.credit_stall_count);
                aggregate.credit_stall_ms += stats.credit_stall_ms;
                if session_id
                    .as_ref()
                    .is_none_or(|wanted| wanted == active_session_id)
                {
                    rows.push(ProvProcessSessionStatsWire {
                        session_id: active_session_id.clone(),
                        pid: handle.pid,
                        stats,
                    });
                }
            }
            rows.sort_by(|left, right| left.session_id.cmp(&right.session_id));
            if let Some(line) = serialize_response(&Response::ProvStats {
                id,
                aggregate,
                sessions: rows,
            }) {
                let _ = write_tx.send(line);
            }
        }
        other => {
            let _ = other;
            write_error_frame(write_tx, "command is not a prov-process command");
        }
    }
}

/// Run the process-plane actor until the command channel closes (kernel EOF),
/// then kill every surviving child tree and join session threads.
pub(crate) fn run_prov_process_actor(
    prov_rx: crossbeam_channel::Receiver<Command>,
    write_tx: WriteSink,
) {
    // Job/process-group arming is deliberately lazy (first provSpawn, inside
    // prepare_session): an in-memory kernel that never uses the process plane
    // must not self-assign its host process into a job object as a side effect.
    let (done_tx, done_rx) = crossbeam_channel::unbounded::<String>();
    let mut sessions: HashMap<String, SessionHandle> = HashMap::new();
    let mut totals = ProcessPlaneTotals::default();
    loop {
        crossbeam_channel::select! {
            recv(prov_rx) -> command => {
                let Ok(command) = command else { break };
                handle_command(command, &mut sessions, &mut totals, &write_tx, &done_tx);
            }
            recv(done_rx) -> done => {
                let Ok(session_id) = done else { continue };
                // Natural completion: the session actor already emitted exit and
                // is exiting now. Drop the stdin sender first — the writer
                // thread unblocks on disconnect — then join the actor.
                if let Some(mut handle) = sessions.remove(&session_id) {
                    drop(handle.stdin_tx);
                    if let Some(join) = handle.join.take() {
                        let _ = join.join();
                    }
                    let stats = shared_stats_snapshot(&handle.stats, Instant::now());
                    totals.sessions_completed = totals.sessions_completed.saturating_add(1);
                    totals.add_final_stats(stats);
                }
            }
        }
    }

    // Kernel EOF shutdown: every session is torn down. The platform layer
    // (job object / process groups) is the crash backstop; this is the
    // graceful path — kill children so their pipes close, then terminate the
    // session actors and join everything before returning to the kernel.
    for (_, handle) in sessions.drain() {
        teardown_session(handle);
    }
}

// ---------------------------------------------------------------------------
// credit-gate unit tests — deterministic pause/resume/ordering proofs
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::WriteMessage;

    fn wire_batch(bytes: usize) -> provcore::Batch {
        provcore::Batch {
            events: vec![provcore::ProvEvent::WireBytes {
                bytes: vec![b'x'; bytes],
            }],
        }
    }

    fn zero_byte_batch() -> provcore::Batch {
        provcore::Batch {
            events: vec![provcore::ProvEvent::WireBytes { bytes: Vec::new() }],
        }
    }

    fn sink() -> (WriteSink, crossbeam_channel::Receiver<WriteMessage>) {
        let (tx, rx) = crossbeam_channel::unbounded();
        (WriteSink::new(tx), rx)
    }

    fn emitted_batch_seqs(rx: &crossbeam_channel::Receiver<WriteMessage>) -> Vec<u64> {
        let mut seqs = Vec::new();
        while let Ok(message) = rx.try_recv() {
            let WriteMessage::Session { line, .. } = message else {
                panic!("credit-gated output must use the session lane");
            };
            let value: serde_json::Value = serde_json::from_str(&line).expect("frame json");
            seqs.push(value["batchSeq"].as_u64().expect("batchSeq"));
        }
        seqs
    }

    #[test]
    fn zero_credit_blocks_every_byte_carrying_batch() {
        let (write_tx, rx) = sink();
        let mut credit = OutputCredit::new(0);
        let mut seq = 0u64;
        credit.enqueue(vec![wire_batch(100), wire_batch(50)]);
        credit.drain("s", &mut seq, &write_tx);
        assert!(credit.blocked());
        assert!(emitted_batch_seqs(&rx).is_empty(), "no credit, no output");
    }

    #[test]
    fn partial_credit_releases_only_fully_affordable_batches_in_order() {
        let (write_tx, rx) = sink();
        let mut credit = OutputCredit::new(0);
        let mut seq = 0u64;
        credit.enqueue(vec![wire_batch(100), wire_batch(50), wire_batch(10)]);
        credit.grant(100);
        credit.drain("s", &mut seq, &write_tx);
        // Batch atomicity: the second batch (50) does not partially emit, and
        // the third may not overtake it even though 10 <= remaining credit(0)
        // is irrelevant — ordering is never sacrificed for utilization.
        assert_eq!(emitted_batch_seqs(&rx), vec![1]);
        assert!(credit.blocked());
        credit.grant(50);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![2]);
        credit.grant(10);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![3]);
        assert!(!credit.blocked());
    }

    #[test]
    fn batch_never_splits_even_when_larger_than_total_credit() {
        let (write_tx, rx) = sink();
        let mut credit = OutputCredit::new(0);
        let mut seq = 0u64;
        credit.enqueue(vec![wire_batch(1000)]);
        credit.grant(999);
        credit.drain("s", &mut seq, &write_tx);
        assert!(emitted_batch_seqs(&rx).is_empty());
        credit.grant(1);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![1]);
    }

    #[test]
    fn zero_byte_lifecycle_batches_pass_without_credit() {
        let (write_tx, rx) = sink();
        let mut credit = OutputCredit::new(0);
        let mut seq = 0u64;
        credit.enqueue(vec![zero_byte_batch()]);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![1]);
        assert!(!credit.blocked());
    }

    #[test]
    fn byte_batches_do_not_overtake_a_blocked_batch_even_zero_byte_ones() {
        let (write_tx, rx) = sink();
        let mut credit = OutputCredit::new(0);
        let mut seq = 0u64;
        credit.enqueue(vec![wire_batch(100), zero_byte_batch()]);
        credit.drain("s", &mut seq, &write_tx);
        assert!(
            emitted_batch_seqs(&rx).is_empty(),
            "nothing may overtake the blocked head batch"
        );
        credit.grant(100);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![1, 2]);
    }

    #[test]
    fn credit_grants_accumulate_and_saturate() {
        let mut credit = OutputCredit::new(10);
        credit.grant(u64::MAX);
        assert_eq!(credit.available, u64::MAX as i128);
    }

    #[test]
    fn oversized_batch_emits_into_bounded_debt_and_repays() {
        let (write_tx, rx) = sink();
        let mut credit = OutputCredit::new(100);
        let mut seq = 0u64;
        // One indivisible 250-byte batch in a 100-byte window: strict credit
        // could never emit it, but the exemption must — exactly once.
        credit.enqueue(vec![wire_batch(250), wire_batch(10)]);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![1]);
        assert_eq!(credit.available, -150, "oversized emission carries debt");
        // The trailing within-window batch waits behind the debt even though
        // 10 bytes is small: ordering is never sacrificed.
        assert!(credit.blocked());
        // Partial repayment does not release the small batch.
        credit.grant(100);
        credit.drain("s", &mut seq, &write_tx);
        assert!(emitted_batch_seqs(&rx).is_empty());
        assert!(credit.blocked());
        // Full repayment plus the small batch's cost releases it.
        credit.grant(60);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![2]);
        assert!(!credit.blocked());
        assert_eq!(credit.available, 0);
    }

    #[test]
    fn second_oversized_batch_waits_for_debt_repayment() {
        let (write_tx, rx) = sink();
        let mut credit = OutputCredit::new(100);
        let mut seq = 0u64;
        credit.enqueue(vec![wire_batch(250), wire_batch(300)]);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![1]);
        assert!(
            credit.blocked(),
            "in-debt: second oversized batch must wait"
        );
        // Repaying almost all of the 150 debt still blocks: the exemption
        // requires positive available credit, not just shrinking debt.
        credit.grant(149);
        credit.drain("s", &mut seq, &write_tx);
        assert!(emitted_batch_seqs(&rx).is_empty());
        // Once repayment crosses into positive credit the next oversized frame
        // may go out: the consumer demonstrably drained the previous one.
        credit.grant(2);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![2]);
    }

    #[test]
    fn within_window_batches_never_use_the_debt_escape() {
        let (write_tx, rx) = sink();
        let mut credit = OutputCredit::new(100);
        let mut seq = 0u64;
        // 90 <= window(100): strict atomicity applies even though only 10 is available.
        credit.enqueue(vec![wire_batch(90)]);
        credit.grant(0);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![1], "initial window covers it");
        credit.enqueue(vec![wire_batch(90)]);
        credit.drain("s", &mut seq, &write_tx);
        assert!(
            emitted_batch_seqs(&rx).is_empty(),
            "within-window batch must not emit into debt at available 10"
        );
        assert_eq!(credit.available, 10);
    }

    #[test]
    fn zero_window_disables_the_exemption() {
        let (write_tx, rx) = sink();
        let mut credit = OutputCredit::new(0);
        let mut seq = 0u64;
        credit.enqueue(vec![wire_batch(1000)]);
        credit.grant(999);
        credit.drain("s", &mut seq, &write_tx);
        assert!(
            emitted_batch_seqs(&rx).is_empty(),
            "zero window stays strict: explicit grants drive everything"
        );
        credit.grant(1);
        credit.drain("s", &mut seq, &write_tx);
        assert_eq!(emitted_batch_seqs(&rx), vec![1]);
    }
}
