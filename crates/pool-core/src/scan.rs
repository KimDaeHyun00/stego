//! Production scan service used by the stdio daemon.
//!
//! The conformance document shape in `transcript-scan` carries fixture labels and input hashes
//! needed by the golden corpus. The daemon shape intentionally omits those corpus-specific fields
//! by default while preserving the semantic scan payload: committed records, speculative tail
//! records, malformed-record timestamps, resume position, and resume flag.

use std::time::Instant;

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use transcript_scan::{
    Provider, TranscriptParsePosition, UsageRecord, dedupe_within_file, try_read_transcript_records,
};

pub const SCAN_SCHEMA: &str = "stego-transcript-scan/v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ScanResponseMode {
    /// Include complete committed/tail record arrays. This is the default because correctness of
    /// the production ingestion path matters more than wire size.
    #[default]
    Full,
    /// Include counts and positions but omit record arrays. This is intended for benchmarks and
    /// inexpensive health checks, not for usage ingestion.
    Summary,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct ScanOptions {
    pub response_mode: ScanResponseMode,
    pub include_scan_cache: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanDocument {
    pub schema: &'static str,
    pub provider: Provider,
    pub path: String,
    pub input_bytes: u64,
    pub response_mode: ScanResponseMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub records: Option<Vec<UsageRecord>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail_records: Option<Vec<UsageRecord>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub malformed_records: Option<Vec<i64>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scan_cache_committed_records: Option<Vec<UsageRecord>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub record_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail_record_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub malformed_record_count: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scan_cache_committed_record_count: Option<u64>,
    pub position: TranscriptParsePosition,
    pub resumed: bool,
}

/// Scan one file. Errors are returned without the path so callers can place it in the protocol
/// envelope appropriate for a single-file failure or a batch entry.
pub fn scan_path(
    path: &str,
    provider: Provider,
    options: ScanOptions,
) -> Result<ScanDocument, String> {
    let input_bytes = std::fs::metadata(path)
        .map_err(|error| format!("failed to stat transcript: {error}"))?
        .len();
    let parsed = try_read_transcript_records(path, provider)
        .map_err(|error| format!("failed to read transcript: {error}"))?;

    let scan_cache = options
        .include_scan_cache
        .then(|| dedupe_within_file(&parsed.records));
    let scan_cache_count = scan_cache.as_ref().map_or(0, Vec::len) as u64;
    let record_count = parsed.records.len() as u64;
    let tail_record_count = parsed.tail_records.len() as u64;
    let malformed_record_count = parsed.malformed_records.len() as u64;

    let (
        records,
        tail_records,
        malformed_records,
        scan_cache_committed_records,
        counts,
        scan_cache_committed_record_count,
    ) = match options.response_mode {
        ScanResponseMode::Full => (
            Some(parsed.records),
            Some(parsed.tail_records),
            Some(parsed.malformed_records),
            scan_cache,
            (None, None, None),
            None,
        ),
        ScanResponseMode::Summary => (
            None,
            None,
            None,
            None,
            (
                Some(record_count),
                Some(tail_record_count),
                Some(malformed_record_count),
            ),
            options.include_scan_cache.then_some(scan_cache_count),
        ),
    };
    let (record_count, tail_record_count, malformed_record_count) = counts;

    Ok(ScanDocument {
        schema: SCAN_SCHEMA,
        provider,
        path: path.to_owned(),
        input_bytes,
        response_mode: options.response_mode,
        records,
        tail_records,
        malformed_records,
        scan_cache_committed_records,
        record_count,
        tail_record_count,
        malformed_record_count,
        scan_cache_committed_record_count,
        position: parsed.position,
        resumed: parsed.resumed,
    })
}

#[derive(Debug, Serialize)]
#[serde(
    tag = "status",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ScanBatchEntry {
    Ok { path: String, scan: Box<RawValue> },
    Error { path: String, message: String },
}

#[derive(Debug)]
enum ScanWorkEntry {
    Ok {
        path: String,
        scan: Box<ScanDocument>,
    },
    Error {
        path: String,
        message: String,
    },
}

#[derive(Debug)]
pub struct ScanBatchOutcome {
    pub results: Vec<ScanBatchEntry>,
    pub total_bytes: u64,
    pub wall_ms: f64,
    pub scan_ms: f64,
    pub serialization_ms: f64,
    pub parallelism: usize,
    pub scanned_files: usize,
    pub failed_files: usize,
}

fn encode_scan_work_entry(entry: ScanWorkEntry) -> ScanBatchEntry {
    match entry {
        ScanWorkEntry::Error { path, message } => ScanBatchEntry::Error { path, message },
        ScanWorkEntry::Ok { path, scan } => match serde_json::to_string(&scan) {
            Ok(scan_json) => {
                // SAFETY: serde_json produced `scan_json`, so it is one well-formed JSON object
                // without leading or trailing whitespace. Keeping it raw avoids serializing every
                // scan document a second time when the batch envelope is emitted.
                let scan = unsafe { RawValue::from_string_unchecked(scan_json) };
                ScanBatchEntry::Ok { path, scan }
            }
            Err(error) => ScanBatchEntry::Error {
                path: path.clone(),
                message: format!("{path}: failed to serialize scan result: {error}"),
            },
        },
    }
}

/// Scan files independently in parallel while preserving input order in the returned vector.
///
/// Per-file scan documents are also JSON-encoded inside the worker pool. This matters because full
/// usage records are large: single-threaded envelope serialization otherwise becomes the bottleneck
/// and leaves the scan cores idle. `scan_ms` is the parallel scan/collect phase,
/// `serialization_ms` is the parallel per-file JSON encoding phase, and `wall_ms` additionally
/// includes worker-pool creation. Final envelope assembly and stdio transport are necessarily
/// outside these timings.
pub fn scan_batch(
    paths: &[String],
    provider: Provider,
    requested_parallelism: Option<usize>,
    options: ScanOptions,
) -> Result<ScanBatchOutcome, String> {
    if requested_parallelism == Some(0) {
        return Err("parallelism must be at least 1".to_owned());
    }
    if paths.is_empty() {
        return Ok(ScanBatchOutcome {
            results: Vec::new(),
            total_bytes: 0,
            wall_ms: 0.0,
            scan_ms: 0.0,
            serialization_ms: 0.0,
            parallelism: 0,
            scanned_files: 0,
            failed_files: 0,
        });
    }

    let available = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1);
    let parallelism = requested_parallelism
        .unwrap_or(available)
        .min(available)
        .min(paths.len())
        .max(1);

    let started = Instant::now();
    let thread_pool = rayon::ThreadPoolBuilder::new()
        .num_threads(parallelism)
        .build()
        .map_err(|error| format!("failed to create scan thread pool: {error}"))?;

    let scan_started = Instant::now();
    let work_results: Vec<ScanWorkEntry> = thread_pool.install(|| {
        paths
            .par_iter()
            .map(|path| match scan_path(path, provider, options) {
                Ok(scan) => ScanWorkEntry::Ok {
                    path: path.clone(),
                    scan: Box::new(scan),
                },
                Err(error) => ScanWorkEntry::Error {
                    path: path.clone(),
                    message: format!("{path}: {error}"),
                },
            })
            .collect()
    });
    let scan_ms = scan_started.elapsed().as_secs_f64() * 1000.0;

    let mut total_bytes = 0u64;
    for entry in &work_results {
        if let ScanWorkEntry::Ok { scan, .. } = entry {
            total_bytes = total_bytes.saturating_add(scan.input_bytes);
        }
    }

    let serialization_started = Instant::now();
    let results: Vec<ScanBatchEntry> = thread_pool.install(|| {
        work_results
            .into_par_iter()
            .map(encode_scan_work_entry)
            .collect()
    });
    let serialization_ms = serialization_started.elapsed().as_secs_f64() * 1000.0;
    let wall_ms = started.elapsed().as_secs_f64() * 1000.0;

    let mut scanned_files = 0usize;
    let mut failed_files = 0usize;
    for entry in &results {
        match entry {
            ScanBatchEntry::Ok { .. } => scanned_files += 1,
            ScanBatchEntry::Error { .. } => failed_files += 1,
        }
    }

    Ok(ScanBatchOutcome {
        results,
        total_bytes,
        wall_ms,
        scan_ms,
        serialization_ms,
        parallelism,
        scanned_files,
        failed_files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    const CLAUDE_LINE: &str = r#"{"type":"assistant","timestamp":"2026-08-01T10:00:00.000Z","sessionId":"claude-basic-session","requestId":"req_basic","cwd":"/workspaces/fixture-project","uuid":"uuid-msg_basic","message":{"id":"msg_basic","type":"message","role":"assistant","content":[{"type":"text","text":"fixture response"}],"stop_reason":null,"usage":{"input_tokens":123,"cache_read_input_tokens":456,"cache_creation_input_tokens":78,"output_tokens":42,"cache_creation":{"ephemeral_5m_input_tokens":30,"ephemeral_1h_input_tokens":48}},"model":"claude-sonnet-4-6"},"costUSD":0.0123}"#;

    fn test_dir(name: &str) -> std::path::PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time after epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "stego-pool-scan-test-{name}-{}-{nonce}",
            std::process::id()
        ));
        std::fs::create_dir_all(&directory).expect("create test directory");
        directory
    }

    fn write_claude_file(directory: &std::path::Path, name: &str, session: &str) -> String {
        let path = directory.join(name);
        let line = CLAUDE_LINE.replace("claude-basic-session", session);
        std::fs::write(&path, format!("{line}\n")).expect("write transcript fixture");
        path.to_string_lossy().into_owned()
    }

    #[test]
    fn scan_path_returns_full_production_document() {
        let directory = test_dir("full");
        let path = write_claude_file(&directory, "one.jsonl", "session-one");

        let scan = scan_path(&path, Provider::Claude, ScanOptions::default())
            .expect("scan should succeed");

        assert_eq!(scan.schema, SCAN_SCHEMA);
        assert_eq!(scan.input_bytes, std::fs::metadata(&path).unwrap().len());
        assert_eq!(scan.records.as_ref().map(Vec::len), Some(1));
        assert_eq!(scan.tail_records.as_ref().map(Vec::len), Some(0));
        assert_eq!(scan.record_count, None);
        assert_eq!(
            scan.records.as_ref().expect("full records")[0].session_id,
            "session-one"
        );
        let json = serde_json::to_value(&scan).expect("scan serializes");
        assert_eq!(json["responseMode"], "full");
        assert!(json.get("scanCacheCommittedRecords").is_none());

        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn summary_mode_returns_counts_without_record_arrays() {
        let directory = test_dir("summary");
        let path = write_claude_file(&directory, "one.jsonl", "session-summary");
        let options = ScanOptions {
            response_mode: ScanResponseMode::Summary,
            include_scan_cache: true,
        };

        let scan = scan_path(&path, Provider::Claude, options).expect("scan should succeed");

        assert_eq!(scan.records, None);
        assert_eq!(scan.record_count, Some(1));
        assert_eq!(scan.tail_record_count, Some(0));
        assert_eq!(scan.malformed_record_count, Some(0));
        assert_eq!(scan.scan_cache_committed_record_count, Some(1));
        let json = serde_json::to_value(&scan).expect("scan serializes");
        assert!(json.get("records").is_none());
        assert_eq!(json["recordCount"], 1);

        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn scan_batch_preserves_input_order_and_isolates_file_errors() {
        let directory = test_dir("batch");
        let first = write_claude_file(&directory, "z-first.jsonl", "session-z");
        let second = write_claude_file(&directory, "a-second.jsonl", "session-a");
        let missing = directory
            .join("missing.jsonl")
            .to_string_lossy()
            .into_owned();
        let paths = vec![first.clone(), missing.clone(), second.clone()];

        let outcome = scan_batch(&paths, Provider::Claude, Some(2), ScanOptions::default())
            .expect("batch should not fail as a whole");

        assert_eq!(outcome.results.len(), 3);
        assert_eq!(outcome.scanned_files, 2);
        assert_eq!(outcome.failed_files, 1);
        assert_eq!(outcome.parallelism, 2);
        assert_eq!(
            outcome
                .results
                .iter()
                .map(|entry| match entry {
                    ScanBatchEntry::Ok { path, .. } | ScanBatchEntry::Error { path, .. } => {
                        path.as_str()
                    }
                })
                .collect::<Vec<_>>(),
            paths.iter().map(String::as_str).collect::<Vec<_>>()
        );
        match &outcome.results[1] {
            ScanBatchEntry::Error { message, .. } => {
                assert!(message.contains("failed to stat transcript"));
            }
            other => panic!("expected middle entry to be an error, got {other:?}"),
        }
        assert_eq!(
            outcome.total_bytes,
            std::fs::metadata(&first).unwrap().len() + std::fs::metadata(&second).unwrap().len()
        );

        let _ = std::fs::remove_dir_all(directory);
    }
}
