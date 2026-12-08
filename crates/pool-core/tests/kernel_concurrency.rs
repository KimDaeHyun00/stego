//! End-to-end kernel concurrency tests driving the real `stego-poold` binary over stdio.
//!
//! The headline proof: a long-running scan command no longer blocks pool commands — the scan
//! scheduler, pool actor, usage actor, and stdout writer are separate threads.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::time::{SystemTime, UNIX_EPOCH};

use serde_json::{Value, json};

fn test_dir(name: &str) -> PathBuf {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time after epoch")
        .as_nanos();
    let directory = std::env::temp_dir().join(format!(
        "stego-kernel-test-{name}-{}-{nonce}",
        std::process::id()
    ));
    std::fs::create_dir_all(&directory).expect("create test directory");
    directory
}

struct Daemon {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
}

impl Daemon {
    fn spawn() -> Self {
        let binary = env!("CARGO_BIN_EXE_stego-poold");
        let mut child = Command::new(binary)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .expect("spawn stego-poold");
        let stdin = child.stdin.take().expect("stdin pipe");
        let stdout = BufReader::new(child.stdout.take().expect("stdout pipe"));
        Daemon {
            child,
            stdin: Some(stdin),
            stdout,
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

    fn read_response(&mut self) -> Value {
        let mut line = String::new();
        let bytes = self.stdout.read_line(&mut line).expect("read response");
        assert!(bytes > 0, "daemon stdout closed unexpectedly");
        serde_json::from_str(&line).expect("response is valid JSON")
    }

    fn shutdown(mut self) {
        drop(self.stdin.take());
        let _ = self.child.wait();
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

const CLAUDE_LINE: &str = r#"{"type":"assistant","timestamp":"2026-08-01T10:00:00.000Z","sessionId":"kernel-test-session","requestId":"req","cwd":"/work","uuid":"u","message":{"id":"msg","type":"message","role":"assistant","content":[],"stop_reason":null,"usage":{"input_tokens":100,"cache_read_input_tokens":50,"cache_creation_input_tokens":25,"output_tokens":10},"model":"claude-sonnet-4-6"}}"#;

/// Write `count` transcript files each holding `rows` usage lines, large enough that scanning
/// them with parallelism 1 takes well over a hundred milliseconds even on fast hardware.
fn write_scan_workload(directory: &Path, count: usize, rows: usize) -> Vec<String> {
    let mut paths = Vec::new();
    let mut body = String::new();
    for _ in 0..rows {
        body.push_str(CLAUDE_LINE);
        body.push('\n');
    }
    for index in 0..count {
        let path = directory.join(format!("scan-{index}.jsonl"));
        std::fs::write(&path, &body).expect("write transcript");
        paths.push(path.to_string_lossy().into_owned());
    }
    paths
}

#[test]
fn hello_advertises_usage_capability() {
    let mut daemon = Daemon::spawn();
    daemon.send(r#"{"type":"hello","id":1}"#);
    let response = daemon.read_response();
    assert_eq!(response["type"], json!("hello"));
    assert_eq!(response["protocolVersion"], json!(1));
    let capabilities: Vec<&str> = response["capabilities"]
        .as_array()
        .expect("capabilities array")
        .iter()
        .map(|value| value.as_str().expect("capability string"))
        .collect();
    for expected in ["pool", "scan", "scan-cache", "usage"] {
        assert!(
            capabilities.contains(&expected),
            "capabilities must contain {expected}: {capabilities:?}"
        );
    }
    daemon.shutdown();
}

#[test]
fn pool_commands_are_answered_while_long_scan_is_in_progress() {
    let directory = test_dir("interleave");
    // Roughly 25k rows of ~350 bytes each per file across 4 files: tens of millions of bytes of
    // parse work on one scan worker thread — far longer than the pool commands need.
    let paths = write_scan_workload(&directory, 4, 6_000);
    let mut daemon = Daemon::spawn();

    daemon.send(
        r#"{"type":"configure","id":1,"pools":[{"id":"pool-a","provider":"claude","accounts":["acc-1"]}],"accounts":[{"id":"acc-1","provider":"claude"}]}"#,
    );
    // The scan batch is sent BEFORE the selects: in the retired sequential kernel every select
    // would have to wait for it. parallelism:1 keeps timing machine-independent.
    let batch = json!({
        "type": "scanBatch",
        "id": 2,
        "paths": paths,
        "provider": "claude",
        "parallelism": 1,
        "responseMode": "summary"
    });
    daemon.send(&serde_json::to_string(&batch).expect("batch json"));
    let select_count = 30;
    for index in 0..select_count {
        let select = format!(
            r#"{{"type":"select","id":{},"poolId":"pool-a","threadId":"thread-{index}"}}"#,
            100 + index
        );
        daemon.send(&select);
    }

    // Read responses until the scanBatchResult arrives; collect ordering evidence.
    let mut order: Vec<(u64, String)> = Vec::new();
    let mut scan_position = None;
    while scan_position.is_none() {
        let response = daemon.read_response();
        let id = response["id"].as_u64().expect("response id");
        let response_type = response["type"].as_str().expect("response type").to_owned();
        order.push((id, response_type.clone()));
        if response_type == "scanBatchResult" {
            scan_position = Some(order.len() - 1);
        }
        assert!(
            order.len() <= select_count + 3,
            "scan must finish eventually"
        );
    }
    let scan_position = scan_position.expect("scan position");
    let selects_before_scan = order[..scan_position]
        .iter()
        .filter(|(id, kind)| *id >= 100 && kind == "selected")
        .count();
    assert!(
        selects_before_scan > 0,
        "at least one pool select must be answered before the long scan finished; order: {order:?}"
    );
    // The configure response (id 1) must also land before the scan result.
    assert!(
        order[..scan_position].iter().any(|(id, _)| *id == 1),
        "pool configure must not be blocked behind the scan; order: {order:?}"
    );
    eprintln!(
        "interleaving evidence: {selects_before_scan} selects answered before scanBatchResult (stream position {scan_position}); first 6 frames: {:?}",
        &order[..order.len().min(6)]
    );

    daemon.shutdown();
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn usage_open_flush_and_import_flow_over_wire() {
    let directory = test_dir("usageflow");
    // Write a minimal but real legacy v18 cache: one claude file entry, sources, coverage.
    let legacy = json!({
        "files": {
            "/transcripts/z-first.jsonl": {
                "s": 200, "m": 1730000000000i64, "p": "claude",
                "r": [[1730000000000i64, 0, 0, 10, 20, 5, 30, 0, "msg:req", 0.5, 0, null]],
                "t": [], "mr": 0, "o": 200, "gl": 64, "gh": 777, "cs": null
            },
            "/transcripts/a-second.jsonl": {
                "s": 150, "m": 1730000001000i64, "p": "claude",
                "r": [[1730000001000i64, 0, 0, 1, 2, 3, 4, 0, null, null, 1, 0, "turn-1", 48]],
                "t": [], "mr": 1, "mt": [1730000000500i64], "o": 150, "gl": 64, "gh": 555, "cs": null
            }
        },
        "sources": { "claude\0/transcripts": { "dir": "/transcripts", "volumeId": "vol" } },
        "coveredSince": { "claude\0/transcripts": 1000 },
        "version": 18,
        "models": ["claude-sonnet-4-6"],
        "sessions": ["session-1"]
    });
    std::fs::write(
        directory.join("usage-scan-cache-v18.json"),
        serde_json::to_string(&legacy).expect("legacy json"),
    )
    .expect("write legacy cache");

    let mut daemon = Daemon::spawn();
    let open = json!({
        "type": "usageOpen",
        "id": 1,
        "stateDir": directory.to_string_lossy(),
        "legacyCacheDir": directory.to_string_lossy()
    });
    daemon.send(&serde_json::to_string(&open).expect("open json"));
    let response = daemon.read_response();
    assert_eq!(
        response["type"],
        json!("usageOpened"),
        "open response: {response}"
    );
    assert_eq!(response["storeVersion"], json!(1));
    assert_eq!(response["importedLegacyCache"], json!(true));
    assert_eq!(
        response["scanGeneration"], response["persistedScanGeneration"],
        "import leaves memory and persisted generations in sync: {response}"
    );

    daemon.send(r#"{"type":"usageFlush","id":2}"#);
    let response = daemon.read_response();
    assert_eq!(
        response["type"],
        json!("usageFlushed"),
        "flush response: {response}"
    );
    assert_eq!(
        response["scanGeneration"], response["persistedScanGeneration"],
        "flush reports a durable generation: {response}"
    );

    // Verify store content through the oracle binary (the read path the TS fallback will use).
    let oracle = env!("CARGO_BIN_EXE_usage_cache_oracle");
    let dump = Command::new(oracle)
        .arg("dump")
        .arg(&directory)
        .output()
        .expect("run oracle dump");
    assert!(
        dump.status.success(),
        "oracle dump failed: {}",
        String::from_utf8_lossy(&dump.stderr)
    );
    let document: Value = serde_json::from_slice(&dump.stdout).expect("dump json");
    let files = document["files"].as_array().expect("files array");
    assert_eq!(files.len(), 2);
    assert_eq!(
        files[0]["path"],
        json!("/transcripts/z-first.jsonl"),
        "insertion order preserved over the wire import"
    );
    assert_eq!(files[1]["path"], json!("/transcripts/a-second.jsonl"));
    let second_records = files[1]["records"].as_array().expect("records");
    assert_eq!(second_records.len(), 1);
    // Legacy optional tail [rateModel, unresolvedTurnId, cacheCreation1h] transcoded correctly.
    assert_eq!(second_records[0]["rateModel"], json!("claude-sonnet-4-6"));
    assert_eq!(
        second_records[0]["unresolvedServiceTierTurnId"],
        json!("turn-1")
    );
    assert_eq!(second_records[0]["cacheCreation1hTokens"], json!(48));
    assert_eq!(second_records[0]["speed"], json!("fast"));
    assert_eq!(
        document["coveredSince"]["claude\0/transcripts"],
        json!(1000),
        "complete current cache restores coverage"
    );

    daemon.shutdown();
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn corrupt_legacy_json_does_not_crash_and_imports_fallback() {
    let directory = test_dir("corruptlegacy");
    std::fs::write(
        directory.join("usage-scan-cache-v18.json"),
        "{not json at all",
    )
    .expect("write corrupt");
    // A parseable v17 legacy file takes over per the fallback priority.
    let legacy = json!({
        "files": {}, "sources": {}, "version": 17, "models": [], "sessions": []
    });
    std::fs::write(
        directory.join("usage-scan-cache-v17.json"),
        serde_json::to_string(&legacy).expect("legacy json"),
    )
    .expect("write v17");

    let mut daemon = Daemon::spawn();
    let open = json!({
        "type": "usageOpen",
        "id": 1,
        "stateDir": directory.to_string_lossy(),
    });
    daemon.send(&serde_json::to_string(&open).expect("open json"));
    let response = daemon.read_response();
    assert_eq!(
        response["type"],
        json!("usageOpened"),
        "corrupt v18 must fall through to v17, not fail: {response}"
    );
    assert_eq!(response["importedLegacyCache"], json!(true));

    daemon.shutdown();
    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn scan_file_still_works_after_kernel_rearchitecture() {
    let directory = test_dir("scanwire");
    let path = directory.join("one.jsonl");
    std::fs::write(&path, format!("{CLAUDE_LINE}\n")).expect("write transcript");
    let mut daemon = Daemon::spawn();
    let command = json!({
        "type": "scanFile",
        "id": 5,
        "path": path.to_string_lossy(),
        "provider": "claude"
    });
    daemon.send(&serde_json::to_string(&command).expect("scan json"));
    let response = daemon.read_response();
    assert_eq!(
        response["type"],
        json!("scanFileResult"),
        "scan response: {response}"
    );
    assert_eq!(response["scan"]["recordCount"], Value::Null,);
    let records = response["scan"]["records"]
        .as_array()
        .expect("records array");
    assert_eq!(records.len(), 1);
    daemon.shutdown();
    let _ = std::fs::remove_dir_all(directory);
}
