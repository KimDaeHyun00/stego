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

use std::collections::HashMap;
use std::io::Read;
use std::process::Stdio;
use std::time::{Duration, Instant};

use crate::kernel::{Command, ProvConfigWire, Response, serialize_response, write_prov_batches};
use crate::procctl;

/// Messages on the session data plane: IO-thread observations, bounded channel.
pub(crate) enum SessionData {
    StdoutChunk(Vec<u8>),
    StdoutEof,
    StdoutError(String),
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
    next_stdin_seq: u64,
    stdin_tx: crossbeam_channel::Sender<StdinMsg>,
    control_tx: crossbeam_channel::Sender<SessionControl>,
    stdin_poisoned: bool,
    join: Option<std::thread::JoinHandle<()>>,
}

fn json_str(value: &str) -> String {
    serde_json::to_string(value).expect("string serialization")
}

fn write_fatal(write_tx: &crossbeam_channel::Sender<String>, session_id: &str, reason: &str) {
    let line = format!(
        "{{\"type\":\"provFatal\",\"sessionId\":{},\"reason\":{}}}",
        json_str(session_id),
        json_str(reason),
    );
    let _ = write_tx.send(line);
}

fn write_stderr_chunk(
    write_tx: &crossbeam_channel::Sender<String>,
    session_id: &str,
    seq: u64,
    bytes: &[u8],
) {
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(bytes);
    let line = format!(
        "{{\"type\":\"provStderr\",\"sessionId\":{},\"seq\":{seq},\"bytes\":\"{encoded}\"}}",
        json_str(session_id),
    );
    let _ = write_tx.send(line);
}

fn write_stderr_eof(write_tx: &crossbeam_channel::Sender<String>, session_id: &str) {
    let line = format!(
        "{{\"type\":\"provStderrEof\",\"sessionId\":{}}}",
        json_str(session_id),
    );
    let _ = write_tx.send(line);
}

fn write_exit(
    write_tx: &crossbeam_channel::Sender<String>,
    session_id: &str,
    code: Option<i32>,
    signal: Option<&str>,
) {
    let code_part = match code {
        Some(code) => format!("{code}"),
        None => "null".to_owned(),
    };
    let signal_part = match signal {
        Some(signal) => json_str(signal),
        None => "null".to_owned(),
    };
    let line = format!(
        "{{\"type\":\"provExit\",\"sessionId\":{},\"exitCode\":{code_part},\"signalCode\":{signal_part}}}",
        json_str(session_id),
    );
    let _ = write_tx.send(line);
}

fn write_error_frame(write_tx: &crossbeam_channel::Sender<String>, message: &str) {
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
    data_tx: crossbeam_channel::Sender<SessionData>,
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
                        let _ = data_tx.send(SessionData::StdinError(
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
    data_tx: crossbeam_channel::Sender<SessionData>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            match stdout.read(&mut buf) {
                Ok(0) => {
                    let _ = data_tx.send(SessionData::StdoutEof);
                    return;
                }
                Ok(n) => {
                    if data_tx
                        .send(SessionData::StdoutChunk(buf[..n].to_vec()))
                        .is_err()
                    {
                        return;
                    }
                }
                Err(error) => {
                    let _ = data_tx.send(SessionData::StdoutError(format!(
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
    data_tx: crossbeam_channel::Sender<SessionData>,
) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut buf = vec![0u8; 16 * 1024];
        loop {
            match stderr.read(&mut buf) {
                Ok(0) => {
                    let _ = data_tx.send(SessionData::StderrEof);
                    return;
                }
                Ok(n) => {
                    if data_tx
                        .send(SessionData::StderrChunk(buf[..n].to_vec()))
                        .is_err()
                    {
                        return;
                    }
                }
                Err(error) => {
                    let _ = data_tx.send(SessionData::StderrError(format!(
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
    data_tx: crossbeam_channel::Sender<SessionData>,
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
        let _ = data_tx.send(SessionData::ChildExit { code, signal });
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

struct SessionState {
    core: provcore::ProviderMode,
    batch_seq: u64,
    stderr_seq: u64,
    stdout_eof: bool,
    stderr_eof: bool,
    child_exit: Option<(Option<i32>, Option<String>)>,
    exit_emitted: bool,
}

impl SessionState {
    /// Emit exit once the reducer drained stdout EOF AND the wait status
    /// arrived; report full completion (exit emitted + stderr EOF seen) so the
    /// actor loop can end. Teardown waits for stderr EOF so trailing stderr is
    /// forwarded losslessly.
    fn maybe_finish(
        &mut self,
        session_id: &str,
        write_tx: &crossbeam_channel::Sender<String>,
    ) -> bool {
        if !self.exit_emitted && self.stdout_eof && self.child_exit.is_some() {
            let (code, signal) = self.child_exit.clone().expect("checked above");
            self.exit_emitted = true;
            write_exit(write_tx, session_id, code, signal.as_deref());
        }
        self.exit_emitted && self.stderr_eof
    }
}

fn run_session_actor(
    session_id: String,
    core: provcore::ProviderMode,
    data_rx: crossbeam_channel::Receiver<SessionData>,
    control_rx: crossbeam_channel::Receiver<SessionControl>,
    write_tx: crossbeam_channel::Sender<String>,
    done_tx: crossbeam_channel::Sender<String>,
) {
    let epoch = Instant::now();
    let now_ms = |epoch: Instant| epoch.elapsed().as_secs_f64() * 1000.0;
    let mut state = SessionState {
        core,
        batch_seq: 0,
        stderr_seq: 0,
        stdout_eof: false,
        stderr_eof: false,
        child_exit: None,
        exit_emitted: false,
    };

    'outer: loop {
        let now = now_ms(epoch);
        let timer_rx = match state.core.next_flush_deadline() {
            Some(deadline) if deadline.is_finite() => {
                let wait = (deadline - now).max(0.0);
                crossbeam_channel::after(Duration::from_secs_f64(wait / 1000.0))
            }
            _ => crossbeam_channel::never(),
        };
        crossbeam_channel::select! {
            recv(control_rx) -> control => {
                match control {
                    // Teardown: no further reduction, no further events. A
                    // disconnect means the process actor is gone — same exit.
                    Ok(SessionControl::Terminate) | Err(_) => {
                        state.core.close();
                        break 'outer;
                    }
                }
            }
            recv(data_rx) -> message => {
                let Ok(message) = message else { break 'outer };
                let now = now_ms(epoch);
                match message {
                    SessionData::StdoutChunk(bytes) => {
                        let batches = state.core.feed(&bytes, now);
                        write_prov_batches(&session_id, &mut state.batch_seq, batches, &write_tx);
                    }
                    SessionData::StdoutEof => {
                        // EOF drain: trailing partial line + pending increments
                        // are flushed and the terminal event emitted before any
                        // exit event can follow.
                        let batches = state.core.eof(now);
                        write_prov_batches(&session_id, &mut state.batch_seq, batches, &write_tx);
                        state.stdout_eof = true;
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                    SessionData::StdoutError(message) => {
                        state.core.close();
                        state.stdout_eof = true;
                        write_fatal(&write_tx, &session_id, &message);
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                    SessionData::StderrChunk(bytes) => {
                        state.stderr_seq += 1;
                        write_stderr_chunk(&write_tx, &session_id, state.stderr_seq, &bytes);
                    }
                    SessionData::StderrEof => {
                        state.stderr_eof = true;
                        write_stderr_eof(&write_tx, &session_id);
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                    SessionData::StderrError(message) => {
                        state.stderr_eof = true;
                        write_fatal(&write_tx, &session_id, &message);
                        write_stderr_eof(&write_tx, &session_id);
                        if state.maybe_finish(&session_id, &write_tx) {
                            break 'outer;
                        }
                    }
                    SessionData::StdinError(message) => {
                        write_fatal(&write_tx, &session_id, &message);
                    }
                    SessionData::ChildExit { code, signal } => {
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
                    write_prov_batches(&session_id, &mut state.batch_seq, batches, &write_tx);
                }
            }
        }
    }

    // Dropping the receiver disconnects the data channel: any IO thread blocked
    // on a full bounded channel wakes with a send error and exits. Completion
    // then goes to the process actor, which joins this thread.
    drop(data_rx);
    let _ = done_tx.send(session_id);
}

// ---------------------------------------------------------------------------
// spawn — two phases so the acknowledgement is ordered before any event
// ---------------------------------------------------------------------------

pub(crate) struct SpawnSpec {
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
    data_tx: crossbeam_channel::Sender<SessionData>,
    data_rx: crossbeam_channel::Receiver<SessionData>,
}

fn build_reducer(config: &ProvConfigWire) -> provcore::ProviderMode {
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
    provcore::ProviderMode::claude(reducer_config)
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
    let mut command = std::process::Command::new(program);
    command
        .args(&spec.argv[1..])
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
    }
    procctl::prepare_command(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("spawn {program:?} failed: {error}"))?;
    let pid = child.id();
    let job_protected = procctl::protect_child(pid);
    let stdin = child.stdin.take().ok_or("child stdin unavailable")?;
    let stdout = child.stdout.take().ok_or("child stdout unavailable")?;
    let stderr = child.stderr.take().ok_or("child stderr unavailable")?;

    // Bounded data plane: reducer backpressure reaches the child through pipe
    // flow control instead of daemon memory growth.
    let (data_tx, data_rx) = crossbeam_channel::bounded::<SessionData>(64);
    let (control_tx, control_rx) = crossbeam_channel::unbounded::<SessionControl>();
    let (stdin_tx, stdin_rx) = crossbeam_channel::unbounded::<StdinMsg>();

    Ok(PreparedSession {
        pid,
        job_protected,
        child,
        stdin,
        stdout,
        stderr,
        core: build_reducer(&spec.config),
        stdin_tx,
        stdin_rx,
        control_tx,
        control_rx,
        data_tx,
        data_rx,
    })
}

/// Start all session threads. Called only AFTER the spawn acknowledgement was
/// queued on the wire, so events can never precede it.
fn start_session(
    prepared: PreparedSession,
    write_tx: &crossbeam_channel::Sender<String>,
    done_tx: &crossbeam_channel::Sender<String>,
    session_id: &str,
) -> SessionHandle {
    let stdin_writer =
        spawn_stdin_writer(prepared.stdin, prepared.stdin_rx, prepared.data_tx.clone());
    let stdout_reader = spawn_stdout_reader(prepared.stdout, prepared.data_tx.clone());
    let stderr_reader = spawn_stderr_reader(prepared.stderr, prepared.data_tx.clone());
    let waiter = spawn_waiter(prepared.child, prepared.data_tx.clone());
    drop(prepared.data_tx);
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
    let join = std::thread::spawn(move || {
        run_session_actor(
            session_id_owned,
            prepared.core,
            prepared.data_rx,
            prepared.control_rx,
            session_write_tx,
            session_done_tx,
        );
    });

    SessionHandle {
        pid: prepared.pid,
        next_stdin_seq: 0,
        stdin_tx: prepared.stdin_tx,
        control_tx: prepared.control_tx,
        stdin_poisoned: false,
        join: Some(join),
    }
}

// ---------------------------------------------------------------------------
// process actor — control plane
// ---------------------------------------------------------------------------

fn poison_stdin(
    sessions: &mut HashMap<String, SessionHandle>,
    session_id: &str,
    write_tx: &crossbeam_channel::Sender<String>,
    reason: String,
) {
    // Control-plane corruption is session-fatal: kill the child so the SDK
    // cannot continue with a silently corrupt prompt stream, and dead-letter
    // later stdin writes. Reduction of remaining stdout still drains to EOF
    // before the exit event — no pending deltas are lost.
    if let Some(handle) = sessions.get_mut(session_id) {
        handle.stdin_poisoned = true;
        let pid = handle.pid;
        let _ = procctl::kill_session_child(pid, "SIGKILL");
    }
    write_fatal(write_tx, session_id, &reason);
}

fn teardown_session(mut handle: SessionHandle) {
    let _ = procctl::kill_session_child(handle.pid, "SIGKILL");
    let _ = handle.control_tx.send(SessionControl::Terminate);
    // Dropping the stdin sender unblocks the writer thread; the session actor
    // exits on Terminate without further events.
    drop(handle.stdin_tx);
    if let Some(join) = handle.join.take() {
        // The session actor never performs IO — reducer compute plus
        // non-blocking sends only — so this join is prompt and deadlock-free.
        let _ = join.join();
    }
}

fn handle_command(
    command: Command,
    sessions: &mut HashMap<String, SessionHandle>,
    write_tx: &crossbeam_channel::Sender<String>,
    done_tx: &crossbeam_channel::Sender<String>,
) {
    match command {
        Command::ProvSpawn {
            id,
            session_id,
            mode,
            argv,
            env,
            cwd,
            config,
        } => {
            if let Some(mode) = mode.as_deref()
                && mode != "reducer"
            {
                if let Some(line) = serialize_response(&Response::Error {
                    id,
                    message: format!("unsupported provSpawn mode: {mode}"),
                }) {
                    let _ = write_tx.send(line);
                }
                return;
            }
            if sessions.contains_key(&session_id) {
                if let Some(line) = serialize_response(&Response::Error {
                    id,
                    message: format!("prov process session already open: {session_id}"),
                }) {
                    let _ = write_tx.send(line);
                }
                return;
            }
            let spec = SpawnSpec {
                argv,
                env: env.map(|env| env.into_iter().collect()),
                cwd,
                config,
            };
            match prepare_session(&spec) {
                Err(message) => {
                    if let Some(line) = serialize_response(&Response::Error { id, message }) {
                        let _ = write_tx.send(line);
                    }
                }
                Ok(prepared) => {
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
                    let handle = start_session(prepared, write_tx, done_tx, &session_id);
                    sessions.insert(session_id, handle);
                }
            }
        }
        Command::ProvStdin {
            session_id,
            seq,
            bytes,
        } => {
            let Some(handle) = sessions.get_mut(&session_id) else {
                write_error_frame(
                    write_tx,
                    &format!("unknown prov process session: {session_id}"),
                );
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
                let signal = signal.as_deref().unwrap_or("SIGTERM");
                // Best effort: the exit event is the source of truth. A failure
                // here usually means the child is already gone, which is the
                // state the caller wanted; genuine anomalies surface as fatal.
                if let Err(error) = procctl::kill_session_child(handle.pid, signal) {
                    write_fatal(write_tx, &session_id, &format!("kill failed: {error}"));
                }
            }
        }
        Command::ProvTerminate { session_id, id } => {
            // Session-scoped teardown: kill the child, stop the reducer, drop
            // the stdin control channel. Idempotent — tearing down an absent
            // session is success because the end state is identical.
            if let Some(handle) = sessions.remove(&session_id) {
                teardown_session(handle);
            }
            if let Some(id) = id
                && let Some(line) = serialize_response(&Response::ProvTerminated {
                    id,
                    session_id: session_id.clone(),
                })
            {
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
    write_tx: crossbeam_channel::Sender<String>,
) {
    // Job/process-group arming is deliberately lazy (first provSpawn, inside
    // prepare_session): an in-memory kernel that never uses the process plane
    // must not self-assign its host process into a job object as a side effect.
    let (done_tx, done_rx) = crossbeam_channel::unbounded::<String>();
    let mut sessions: HashMap<String, SessionHandle> = HashMap::new();
    loop {
        crossbeam_channel::select! {
            recv(prov_rx) -> command => {
                let Ok(command) = command else { break };
                handle_command(command, &mut sessions, &write_tx, &done_tx);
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
