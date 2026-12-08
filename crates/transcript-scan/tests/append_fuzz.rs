use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use transcript_scan::{
    dedupe_within_file, fnv1a_32, read_transcript_records, scan_file_incremental, Provider,
    ResumePosition,
};

fn corpus_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../transcript-corpus")
}

fn test_dir(name: &str) -> PathBuf {
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system time after epoch")
        .as_nanos();
    let directory = std::env::temp_dir().join(format!(
        "stego-transcript-append-fuzz-{name}-{}-{nonce}",
        std::process::id()
    ));
    std::fs::create_dir_all(&directory).expect("create append fuzz directory");
    directory
}

#[derive(Clone, Copy)]
struct SplitRng(u64);

impl SplitRng {
    fn next(&mut self) -> u64 {
        // xorshift64*: deterministic across platforms while exercising pseudo-random byte splits.
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }
}

fn split_plan(len: usize, count: usize, seed: u64) -> Vec<usize> {
    if len < 2 {
        return Vec::new();
    }
    let mut rng = SplitRng(seed.max(1));
    let mut points = Vec::new();
    let mut attempts = 0usize;
    while points.len() < count && attempts < 256 {
        attempts += 1;
        let point = (rng.next() % (len as u64 - 1)) as usize + 1;
        if !points.contains(&point) {
            points.push(point);
        }
    }
    points.sort_unstable();
    points
}

fn append_remaining(path: &Path, bytes: &[u8]) {
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(path)
        .expect("open append fuzz transcript");
    file.write_all(bytes).expect("append fuzz bytes");
}

#[test]
fn random_append_sequences_match_whole_file_scans() {
    let root = corpus_root();
    let directory = test_dir("random");
    let mut fixture_count = 0usize;
    let mut scenario_count = 0usize;
    let mut split_count = 0usize;
    let mut resumed_scans = 0usize;
    let mut fallback_scans = 0usize;
    let mut failures = Vec::new();

    for provider in Provider::ALL {
        let provider_name = provider.as_str();
        let fixture_dir = root.join("fixtures").join(provider_name);
        if !fixture_dir.exists() {
            continue;
        }
        let mut names = std::fs::read_dir(&fixture_dir)
            .expect("fixture directory reads")
            .map(|entry| entry.expect("fixture entry").file_name())
            .collect::<Vec<_>>();
        names.sort();
        for name in names {
            let name = name.to_string_lossy().into_owned();
            if !name.ends_with(".jsonl") {
                continue;
            }
            fixture_count += 1;
            let bytes = std::fs::read(fixture_dir.join(&name)).expect("fixture bytes read");
            for scenario in 0..4usize {
                scenario_count += 1;
                let split_parts = 1 + (scenario % 3);
                let seed = 0x5eed_u64
                    .wrapping_add((fixture_count as u64) << 32)
                    .wrapping_add(scenario as u64);
                let mut splits = split_plan(bytes.len(), split_parts, seed);
                splits.push(bytes.len());
                splits.dedup();
                split_count += splits.len().saturating_sub(1);

                let label = format!("{provider_name}/{name}/scenario-{scenario}");
                let path = directory.join(format!(
                    "fuzz-{}-{provider_name}-{scenario}.jsonl",
                    fixture_count
                ));
                let first_split = splits[0];
                std::fs::write(&path, &bytes[..first_split]).expect("write initial fuzz prefix");
                let Some(initial) = read_transcript_records(&path, provider) else {
                    failures.push(format!("{label}: initial whole scan failed"));
                    continue;
                };
                let mut committed = initial.records.clone();
                let mut position = ResumePosition::from(&initial.position);
                let mut consumed = first_split;
                let mut latest = initial;

                for end in splits.iter().copied().skip(1) {
                    append_remaining(&path, &bytes[consumed..end]);
                    consumed = end;
                    match scan_file_incremental(&path, provider, &position) {
                        Err(error) => {
                            failures.push(format!("{label}: incremental scan error: {error}"));
                            break;
                        }
                        Ok(scan) => {
                            if scan.resumed {
                                resumed_scans += 1;
                                committed.extend(scan.records.iter().cloned());
                            } else {
                                fallback_scans += 1;
                                committed = scan.records.clone();
                            }
                            position = ResumePosition::from(&scan.position);
                            latest = scan;
                        }
                    }
                }

                let Some(whole) = read_transcript_records(&path, provider) else {
                    failures.push(format!("{label}: final whole scan failed"));
                    continue;
                };
                let mut diffs = Vec::new();
                if committed != whole.records {
                    diffs.push("committed records");
                }
                if dedupe_within_file(&committed) != dedupe_within_file(&whole.records) {
                    diffs.push("scan-cache committed records");
                }
                if latest.tail_records != whole.tail_records {
                    diffs.push("tail records");
                }
                if latest.malformed_records != whole.malformed_records {
                    diffs.push("malformed timestamps");
                }
                if latest.position != whole.position {
                    diffs.push("resume position/state");
                }
                if !diffs.is_empty() {
                    failures.push(format!("{label}: mismatch in {}", diffs.join(", ")));
                }
            }
        }
    }

    eprintln!(
        "append fuzz: {fixture_count} fixtures, {scenario_count} scenarios, {split_count} append steps, {resumed_scans} resumed scans, {fallback_scans} whole-scan fallbacks"
    );
    let _ = std::fs::remove_dir_all(directory);
    assert!(
        failures.is_empty(),
        "append fuzz failures:\n{}",
        failures.join("\n")
    );
    assert!(resumed_scans > 0, "fuzz never exercised an accepted resume");
}

#[test]
fn guard_rewrite_truncate_invalid_state_and_compressed_inputs_do_not_resume() {
    let directory = test_dir("targeted");
    let claude_line = br#"{"type":"assistant","timestamp":"2026-08-01T10:00:00.000Z","sessionId":"s","requestId":"r","message":{"id":"m","model":"claude-test","usage":{"input_tokens":1,"output_tokens":1}}}"#;
    let path = directory.join("target.jsonl");
    std::fs::write(&path, [claude_line.as_slice(), b"\n"].concat()).expect("write base");
    let initial = read_transcript_records(&path, Provider::Claude).expect("initial scan");
    let position = ResumePosition::from(&initial.position);

    // A rewrite that changes bytes before the guard window fails the FNV guard and reparses whole.
    let mut rewritten = claude_line.to_vec();
    let rewrite_index = rewritten.len() - 2;
    rewritten[rewrite_index] = b'x';
    std::fs::write(&path, [rewritten.as_slice(), b"\n"].concat()).expect("rewrite file");
    let scan = scan_file_incremental(&path, Provider::Claude, &position).expect("rewrite scan");
    assert!(!scan.resumed, "guard mismatch must fall back to whole scan");

    // Truncation below the saved committed offset also disqualifies the position.
    std::fs::write(&path, b"{}\n").expect("truncate file");
    let scan = scan_file_incremental(&path, Provider::Claude, &position).expect("truncate scan");
    assert!(!scan.resumed, "truncated file must fall back to whole scan");

    // Stateful formats require their serialized state to decode through the provider schema.
    let pi_line = br#"{"type":"session","id":"pi-state"}"#;
    std::fs::write(&path, [pi_line.as_slice(), b"\n"].concat()).expect("write pi base");
    let pi_initial = read_transcript_records(&path, Provider::Pi).expect("pi initial");
    let mut pi_position = ResumePosition::from(&pi_initial.position);
    append_remaining(
        &path,
        br#"{"type":"usage","id":"u","timestamp":"2026-08-01T00:00:00Z","provider":"p","model":"m","usage":{"output":1}}"#,
    );
    pi_position.state = serde_json::json!({"sessionId": 42});
    let scan = scan_file_incremental(&path, Provider::Pi, &pi_position).expect("pi invalid state");
    assert!(
        !scan.resumed,
        "invalid pi state must fall back to whole scan"
    );

    // Compressed input always parses whole and remains zero/non-resumable even with a position.
    let compressed_path = directory.join("compressed.jsonl.zst");
    let plain = [claude_line.as_slice(), b"\n"].concat();
    let compressed = zstd::stream::encode_all(std::io::Cursor::new(&plain), 0).expect("compress");
    std::fs::write(&compressed_path, compressed).expect("write compressed");
    let scan = scan_file_incremental(&compressed_path, Provider::Claude, &position)
        .expect("compressed scan");
    assert!(!scan.resumed);
    assert_eq!(scan.position.resume_offset, 0);
    assert_eq!(scan.position.guard_length, 0);
    assert_eq!(scan.position.guard_hash, 0);
    assert_eq!(scan.records.len(), 1);

    let _ = std::fs::remove_dir_all(directory);
}

#[test]
fn fnv1a_uses_xor_then_wrapping_multiply_in_typescript_order() {
    assert_eq!(fnv1a_32(b"abc"), 440_920_331);
    assert_eq!(fnv1a_32(b""), 2_166_136_261);
}
