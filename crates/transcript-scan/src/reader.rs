use std::fs::File;
use std::path::Path;
use std::sync::OnceLock;

use aho_corasick::AhoCorasick;
use memmap2::MmapOptions;
use sha2::{Digest, Sha256};

use crate::claude::parse_claude_line;
use crate::codex::{parse_codex_line, CodexScanState};
use crate::dedupe::dedupe_within_file;
use crate::types::{
    ConformanceDocument, Provider, TranscriptParsePosition, TranscriptParseResult, UsageRecord,
};

pub const GUARD_LENGTH: u64 = 64;

// The Codex state is intentionally inline: it is cloned once per file for speculative tail parsing,
// and avoiding a permanent extra allocation matters more than the unused bytes in Claude scans.
#[allow(clippy::large_enum_variant)]
#[derive(Clone)]
enum ScannerState {
    Claude,
    Codex(CodexScanState),
}

impl ScannerState {
    fn new(provider: Provider) -> Self {
        match provider {
            Provider::Claude => Self::Claude,
            Provider::Codex => Self::Codex(CodexScanState::initial()),
        }
    }

    fn encoded(&self) -> serde_json::Value {
        match self {
            Self::Claude => serde_json::Value::Null,
            Self::Codex(state) => serde_json::to_value(state).unwrap_or(serde_json::Value::Null),
        }
    }

    fn malformed_records(&self) -> Vec<i64> {
        match self {
            Self::Claude => Vec::new(),
            Self::Codex(state) => state.malformed_timestamps(),
        }
    }
}

fn marker_matcher(provider: Provider) -> &'static AhoCorasick {
    static CLAUDE_MARKERS: OnceLock<AhoCorasick> = OnceLock::new();
    static CODEX_MARKERS: OnceLock<AhoCorasick> = OnceLock::new();
    match provider {
        Provider::Claude => CLAUDE_MARKERS.get_or_init(|| {
            AhoCorasick::new([b"\"usage\"".as_slice()]).expect("valid marker automaton")
        }),
        Provider::Codex => CODEX_MARKERS.get_or_init(|| {
            AhoCorasick::new([
                b"\"token_count\"".as_slice(),
                b"\"token_usage_record\"".as_slice(),
                b"\"turn_context\"".as_slice(),
                b"\"thread_settings_applied\"".as_slice(),
                b"\"session_meta\"".as_slice(),
            ])
            .expect("valid marker automaton")
        }),
    }
}

fn decode_line(line: &[u8]) -> std::borrow::Cow<'_, str> {
    let without_cr = if line.last() == Some(&0x0d) {
        &line[..line.len() - 1]
    } else {
        line
    };
    match std::str::from_utf8(without_cr) {
        Ok(text) => std::borrow::Cow::Borrowed(text),
        // Node's Buffer.toString('utf8') replaces malformed sequences rather than failing.
        Err(_) => String::from_utf8_lossy(without_cr),
    }
}

/// Parse a line already known to contain a usage marker. Global scanning supplies that knowledge;
/// repeating the automaton for every selected line would be a second full-line scan.
fn parse_marked_line_bytes(
    provider: Provider,
    line: &[u8],
    state: &mut ScannerState,
    out: &mut Vec<UsageRecord>,
) {
    let text = decode_line(line);
    match (provider, state) {
        (Provider::Claude, ScannerState::Claude) => out.extend(parse_claude_line(&text)),
        (Provider::Codex, ScannerState::Codex(codex_state)) => {
            out.extend(parse_codex_line(&text, codex_state));
        }
        _ => unreachable!("scanner state does not match provider"),
    }
}

fn parse_line_bytes(
    provider: Provider,
    line: &[u8],
    state: &mut ScannerState,
    out: &mut Vec<UsageRecord>,
) {
    if marker_matcher(provider).is_match(line) {
        parse_marked_line_bytes(provider, line, state, out);
    }
}

fn fnv1a(bytes: &[u8]) -> u32 {
    let mut hash = 0x811c9dc5u32;
    for byte in bytes {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x01000193);
    }
    hash
}

/// Scan a complete byte slice. Line splitting still follows only byte 0x0A. Instead of visiting
/// every physical line, one Aho-Corasick pass over the committed prefix finds every line that can
/// affect usage; line boundaries are then recovered with local reverse/forward newline searches.
/// This preserves the TypeScript byte-marker gate while avoiding several full-input scans.
fn scan_bytes(data: &[u8], provider: Provider) -> TranscriptParseResult {
    let matcher = marker_matcher(provider);
    let mut state = ScannerState::new(provider);
    let mut records = Vec::new();

    // resumeOffset is immediately after the final committed LF, or zero when no LF exists.
    let resume_offset = memchr::memrchr(0x0a, data)
        .map(|index| index as u64 + 1)
        .unwrap_or(0);
    let committed_len = resume_offset as usize;
    let committed = &data[..committed_len];

    let mut active_line_end = 0usize;
    for marker in matcher.find_iter(committed) {
        if marker.start() < active_line_end {
            // Several markers can occur in one physical row (notably payload/type plus nested
            // usage text); the row is still parsed exactly once.
            continue;
        }
        let line_start = memchr::memrchr(0x0a, &committed[..marker.start()])
            .map(|index| index + 1)
            .unwrap_or(0);
        let Some(relative_end) = memchr::memchr(0x0a, &committed[marker.start()..]) else {
            // Cannot happen for a match inside the committed prefix, but skip defensively rather
            // than treating unterminated bytes as committed input.
            continue;
        };
        let line_end = marker.start() + relative_end;
        active_line_end = line_end + 1;
        parse_marked_line_bytes(
            provider,
            &committed[line_start..line_end],
            &mut state,
            &mut records,
        );
    }

    // Parse unfinished tails against copied state so the next scan can replay from resumeOffset.
    let encoded_state = state.encoded();
    let mut tail_state = state.clone();
    let mut tail_records = Vec::new();
    let tail = &data[committed_len..];
    if !tail.is_empty() {
        parse_line_bytes(provider, tail, &mut tail_state, &mut tail_records);
    }
    let malformed_records = tail_state.malformed_records();

    let guard_length = GUARD_LENGTH.min(resume_offset);
    let guard_hash = if guard_length > 0 {
        let start = (resume_offset - guard_length) as usize;
        fnv1a(&data[start..committed_len])
    } else {
        0
    };

    TranscriptParseResult {
        records,
        tail_records,
        malformed_records,
        position: TranscriptParsePosition {
            resume_offset,
            guard_length,
            guard_hash,
            state: encoded_state,
        },
        resumed: false,
    }
}

/// Read one uncompressed JSONL transcript with the committed-line/tail semantics of
/// readTranscriptRecords. No resume position is supplied, matching the corpus oracle entry point.
///
/// The fast path memory-maps the file read-only. That keeps the scan zero-copy and lazily paged
/// (unlike materializing the transcript), while the JSON projector itself streams byte-by-byte and
/// does not retain ignored payload strings.
pub fn try_read_transcript_records(
    file_path: impl AsRef<Path>,
    provider: Provider,
) -> std::io::Result<TranscriptParseResult> {
    let path = file_path.as_ref();
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    if file_name.ends_with(".jsonl.zst") {
        // TS streams Node's zstd decoder, but decoded offsets cannot be used to resume compressed
        // input: its returned position is always zero-length. Decode the snapshot, apply the same
        // line/tail semantics, then clear resumability exactly as readTranscriptRecords does.
        let compressed_file = File::open(path)?;
        let mut decoder = zstd::stream::read::Decoder::new(compressed_file)?;
        let mut decoded = Vec::new();
        std::io::Read::read_to_end(&mut decoder, &mut decoded)?;
        let mut result = scan_bytes(&decoded, provider);
        result.position.resume_offset = 0;
        result.position.guard_length = 0;
        result.position.guard_hash = 0;
        return Ok(result);
    }
    let file = File::open(path)?;
    let length = file.metadata()?.len();
    if length == 0 {
        return Ok(scan_bytes(&[], provider));
    }

    // SAFETY: the mapping is read-only and is dropped before this function returns. Transcript
    // files can be appended concurrently, but read-only mapping of an append-only log is the same
    // operational assumption made by the incremental TS scanner. If mapping fails, fall back to an
    // owned read so correctness does not depend on platform mmap behavior.
    if let Ok(map) = unsafe { MmapOptions::new().map(&file) } {
        return Ok(scan_bytes(&map, provider));
    }
    let bytes = std::fs::read(path)?;
    Ok(scan_bytes(&bytes, provider))
}

pub fn read_transcript_records(
    file_path: impl AsRef<Path>,
    provider: Provider,
) -> Option<TranscriptParseResult> {
    try_read_transcript_records(file_path, provider).ok()
}

/// Build the exact machine-readable corpus document shape. `fixture_label` is caller-controlled so
/// tests can use the corpus-relative paths without making this library aware of the corpus layout.
pub fn scan_conformance_file(
    file_path: impl AsRef<Path>,
    provider: Provider,
    fixture_label: impl Into<String>,
) -> Option<ConformanceDocument> {
    let path = file_path.as_ref();
    let bytes = std::fs::read(path).ok()?;
    let parsed = read_transcript_records(path, provider)?;
    Some(ConformanceDocument {
        schema: "t3-transcript-usage-conformance/v1".to_owned(),
        provider,
        fixture: fixture_label.into(),
        input_bytes: bytes.len() as u64,
        input_sha256: hex_sha256(&bytes),
        scan_cache_committed_records: dedupe_within_file(&parsed.records),
        records: parsed.records,
        tail_records: parsed.tail_records,
        malformed_records: parsed.malformed_records,
        position: parsed.position,
        resumed: parsed.resumed,
    })
}

pub fn hex_sha256(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut output = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write;
        write!(&mut output, "{byte:02x}").expect("writing to a string cannot fail");
    }
    output
}
