use std::fmt::{Display, Formatter};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::OnceLock;

use aho_corasick::AhoCorasick;
use memmap2::MmapOptions;
use sha2::{Digest, Sha256};

use crate::claude::parse_claude_line;
use crate::codex::{decode_codex_scan_state, parse_codex_line, CodexScanState};
use crate::dedupe::dedupe_within_file;
use crate::grok::parse_grok_line;
use crate::muse::parse_muse_line;
use crate::pi::{parse_pi_line, PiScanState};
use crate::types::{
    ConformanceDocument, Provider, ResumePosition, TranscriptParsePosition, TranscriptParseResult,
    UsageRecord,
};

pub const GUARD_LENGTH: u64 = 64;
const MAX_SAFE_INTEGER_U64: u64 = 9_007_199_254_740_991;

#[derive(Debug)]
pub enum ScanError {
    Io(std::io::Error),
    /// The incremental snapshot was coherent when read, but the file size changed before commit-time
    /// validation completed. Callers must treat this as dirty and retry/reconcile rather than cache it.
    FileChanged,
}

impl Display for ScanError {
    fn fmt(&self, formatter: &mut Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Io(error) => write!(formatter, "{error}"),
            Self::FileChanged => write!(formatter, "file changed while scanning"),
        }
    }
}

impl std::error::Error for ScanError {}

#[cfg(debug_assertions)]
struct ScanTestBarrier {
    file_name: String,
    stage: Option<String>,
    started_path: Option<std::path::PathBuf>,
    release_path: Option<std::path::PathBuf>,
}

#[cfg(debug_assertions)]
fn scan_test_barrier_config() -> &'static Option<ScanTestBarrier> {
    static CONFIG: OnceLock<Option<ScanTestBarrier>> = OnceLock::new();
    CONFIG.get_or_init(|| {
        let file_name = std::env::var("STEGO_TRANSCRIPT_SCAN_TEST_BARRIER_FILE_NAME").ok()?;
        Some(ScanTestBarrier {
            file_name,
            stage: std::env::var("STEGO_TRANSCRIPT_SCAN_TEST_BARRIER_STAGE").ok(),
            started_path: std::env::var("STEGO_TRANSCRIPT_SCAN_TEST_BARRIER_STARTED")
                .ok()
                .map(std::path::PathBuf::from),
            release_path: std::env::var("STEGO_TRANSCRIPT_SCAN_TEST_BARRIER_RELEASE")
                .ok()
                .map(std::path::PathBuf::from),
        })
    })
}

/// Deterministic failure-injection hook for debug daemon tests. Release builds do not carry the
/// filesystem barrier; tests use it to freeze a scan at an exact internal commit boundary.
#[cfg(debug_assertions)]
fn scan_test_barrier(path: &Path, stage: &str) {
    let Some(config) = scan_test_barrier_config() else {
        return;
    };
    if path.file_name().and_then(|name| name.to_str()) != Some(config.file_name.as_str()) {
        return;
    }
    if config
        .stage
        .as_deref()
        .is_some_and(|wanted| wanted != stage)
    {
        return;
    }
    if let Some(started_path) = &config.started_path {
        if let Ok(mut file) = std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(started_path)
        {
            use std::io::Write;
            let _ = writeln!(file, "{stage}");
        }
    }
    let Some(release_path) = &config.release_path else {
        return;
    };
    while !release_path.exists() {
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

#[cfg(not(debug_assertions))]
fn scan_test_barrier(_path: &Path, _stage: &str) {}

impl From<std::io::Error> for ScanError {
    fn from(error: std::io::Error) -> Self {
        Self::Io(error)
    }
}

// Stateful variants are intentionally inline: they are cloned once per file for speculative tail
// parsing, and avoiding a permanent extra allocation matters more than unused bytes in stateless scans.
#[allow(clippy::large_enum_variant)]
#[derive(Clone)]
enum ScannerState {
    Claude,
    Codex(CodexScanState),
    Grok,
    Pi(PiScanState),
    Muse,
}

impl ScannerState {
    fn new(provider: Provider) -> Self {
        match provider {
            Provider::Claude => Self::Claude,
            Provider::Codex => Self::Codex(CodexScanState::initial()),
            Provider::Grok => Self::Grok,
            Provider::Pi => Self::Pi(PiScanState::initial()),
            Provider::Muse => Self::Muse,
        }
    }

    fn provider(&self) -> Provider {
        match self {
            Self::Claude => Provider::Claude,
            Self::Codex(_) => Provider::Codex,
            Self::Grok => Provider::Grok,
            Self::Pi(_) => Provider::Pi,
            Self::Muse => Provider::Muse,
        }
    }

    fn encoded(&self) -> serde_json::Value {
        match self {
            Self::Claude | Self::Grok | Self::Muse => serde_json::Value::Null,
            Self::Codex(state) => serde_json::to_value(state).unwrap_or(serde_json::Value::Null),
            Self::Pi(state) => serde_json::to_value(state).unwrap_or(serde_json::Value::Null),
        }
    }

    fn malformed_records(&self) -> Vec<i64> {
        match self {
            Self::Claude | Self::Grok | Self::Pi(_) | Self::Muse => Vec::new(),
            Self::Codex(state) => state.malformed_timestamps(),
        }
    }

    /// TypeScript serializes committed state, then decodes that serialization into the tail copy.
    /// Perform the same round trip instead of sharing mutable parser state with speculative tail rows.
    fn serialized_copy(&self) -> Self {
        let provider = self.provider();
        if !provider_is_stateful(provider) {
            return self.clone();
        }
        let encoded = self.encoded();
        decode_scanner_state(provider, &encoded).unwrap_or_else(|| self.clone())
    }
}

fn provider_is_stateful(provider: Provider) -> bool {
    matches!(provider, Provider::Codex | Provider::Pi)
}

fn decode_scanner_state(provider: Provider, value: &serde_json::Value) -> Option<ScannerState> {
    match provider {
        Provider::Claude => Some(ScannerState::Claude),
        Provider::Grok => Some(ScannerState::Grok),
        Provider::Muse => Some(ScannerState::Muse),
        Provider::Pi => serde_json::from_value::<PiScanState>(value.clone())
            .ok()
            .map(ScannerState::Pi),
        Provider::Codex => decode_codex_scan_state(value).map(ScannerState::Codex),
    }
}

fn marker_matcher(provider: Provider) -> &'static AhoCorasick {
    static CLAUDE_MARKERS: OnceLock<AhoCorasick> = OnceLock::new();
    static CODEX_MARKERS: OnceLock<AhoCorasick> = OnceLock::new();
    static GROK_MARKERS: OnceLock<AhoCorasick> = OnceLock::new();
    static PI_MARKERS: OnceLock<AhoCorasick> = OnceLock::new();
    static MUSE_MARKERS: OnceLock<AhoCorasick> = OnceLock::new();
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
        Provider::Grok => GROK_MARKERS.get_or_init(|| {
            AhoCorasick::new([b"\"turn_completed\"".as_slice()]).expect("valid marker automaton")
        }),
        Provider::Pi => PI_MARKERS.get_or_init(|| {
            AhoCorasick::new([b"\"usage\"".as_slice(), b"\"session\"".as_slice()])
                .expect("valid marker automaton")
        }),
        Provider::Muse => MUSE_MARKERS.get_or_init(|| {
            AhoCorasick::new([
                b"\"model_completed\"".as_slice(),
                b"\"automated_review_completed\"".as_slice(),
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
        (Provider::Grok, ScannerState::Grok) => out.extend(parse_grok_line(&text)),
        (Provider::Pi, ScannerState::Pi(pi_state)) => {
            out.extend(parse_pi_line(&text, pi_state));
        }
        (Provider::Muse, ScannerState::Muse) => out.extend(parse_muse_line(&text)),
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

/// Exact TypeScript FNV-1a port: xor the byte first, then unsigned wrapping multiplication by the
/// 32-bit FNV prime. Reversing those operations or using a signed product produces a different guard.
pub fn fnv1a_32(bytes: &[u8]) -> u32 {
    let mut hash = 0x811c9dc5u32;
    for byte in bytes {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x01000193);
    }
    hash
}

struct ScanCore {
    records: Vec<UsageRecord>,
    tail_records: Vec<UsageRecord>,
    malformed_records: Vec<i64>,
    resume_offset: u64,
    state: serde_json::Value,
}

/// Scan bytes whose first byte is at `base_offset` in the logical uncompressed transcript. The base
/// is always immediately after a LF (or zero), so physical line reconstruction inside the window is
/// identical to the streaming TypeScript reader. Only bytes in this window are parsed.
fn scan_window_bytes(
    data: &[u8],
    provider: Provider,
    base_offset: u64,
    initial_state: ScannerState,
) -> ScanCore {
    let matcher = marker_matcher(provider);
    let mut state = initial_state;
    let mut records = Vec::new();

    // resumeOffset is immediately after the final committed LF within this window. With no new LF
    // it remains at the scan's starting offset rather than rewinding to zero.
    let committed_len = memchr::memrchr(0x0a, data)
        .map(|index| index + 1)
        .unwrap_or(0);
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

    // Parse unfinished tails against a serialized-then-decoded state copy so the next scan can
    // replay from resumeOffset and tail-only mutations cannot leak into committed state.
    let encoded_state = state.encoded();
    let mut tail_state = state.serialized_copy();
    let mut tail_records = Vec::new();
    let tail = &data[committed_len..];
    if !tail.is_empty() {
        parse_line_bytes(provider, tail, &mut tail_state, &mut tail_records);
    }
    let malformed_records = tail_state.malformed_records();

    ScanCore {
        records,
        tail_records,
        malformed_records,
        resume_offset: base_offset + committed_len as u64,
        state: encoded_state,
    }
}

fn position_with_guard(
    core: ScanCore,
    guard_bytes: impl FnOnce(u64, u64) -> std::io::Result<Vec<u8>>,
) -> std::io::Result<(TranscriptParsePosition, ScanCore)> {
    let guard_length = GUARD_LENGTH.min(core.resume_offset);
    let guard_hash = if guard_length > 0 {
        let start = core.resume_offset - guard_length;
        fnv1a_32(&guard_bytes(start, guard_length)?)
    } else {
        0
    };
    Ok((
        TranscriptParsePosition {
            resume_offset: core.resume_offset,
            guard_length,
            guard_hash,
            state: core.state.clone(),
        },
        core,
    ))
}

/// Scan a complete uncompressed byte slice with no prior resume position.
fn scan_bytes(data: &[u8], provider: Provider) -> TranscriptParseResult {
    let core = scan_window_bytes(data, provider, 0, ScannerState::new(provider));
    let data_len = data.len() as u64;
    let (position, core) = position_with_guard(core, |start, length| {
        let end = start + length;
        if end > data_len {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "guard window extends beyond transcript bytes",
            ));
        }
        Ok(data[start as usize..end as usize].to_vec())
    })
    .expect("in-memory whole-file guard windows are always readable");

    TranscriptParseResult {
        records: core.records,
        tail_records: core.tail_records,
        malformed_records: core.malformed_records,
        position,
        resumed: false,
    }
}

#[cfg(unix)]
fn read_exact_at(file: &File, offset: u64, length: u64) -> std::io::Result<Vec<u8>> {
    use std::os::unix::fs::FileExt;

    let mut bytes = vec![0; length as usize];
    file.read_exact_at(&mut bytes, offset)?;
    Ok(bytes)
}

#[cfg(windows)]
fn read_exact_at(file: &File, offset: u64, length: u64) -> std::io::Result<Vec<u8>> {
    use std::os::windows::fs::FileExt;

    let mut bytes = vec![0; length as usize];
    let mut filled = 0usize;
    while filled < bytes.len() {
        let read = file.seek_read(&mut bytes[filled..], offset + filled as u64)?;
        if read == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "short positional read",
            ));
        }
        filled += read;
    }
    Ok(bytes)
}

#[cfg(not(any(unix, windows)))]
fn read_exact_at(file: &File, offset: u64, length: u64) -> std::io::Result<Vec<u8>> {
    let mut clone = file.try_clone()?;
    clone.seek(SeekFrom::Start(offset))?;
    let mut bytes = vec![0; length as usize];
    clone.read_exact(&mut bytes)?;
    Ok(bytes)
}

fn valid_resume_state(
    provider: Provider,
    position: &ResumePosition,
) -> Option<(u64, ScannerState)> {
    if position.resume_offset == 0
        || position.resume_offset > MAX_SAFE_INTEGER_U64
        || position.guard_length == 0
        || position.guard_length > GUARD_LENGTH
        || position.guard_length > position.resume_offset
    {
        return None;
    }
    if provider_is_stateful(provider) {
        if position.state.is_null() {
            return None;
        }
        let state = decode_scanner_state(provider, &position.state)?;
        Some((position.resume_offset, state))
    } else {
        Some((position.resume_offset, ScannerState::new(provider)))
    }
}

fn scan_whole_plain_file(
    file: &File,
    provider: Provider,
) -> std::io::Result<TranscriptParseResult> {
    let length = file.metadata()?.len();
    if length == 0 {
        return Ok(scan_bytes(&[], provider));
    }

    // SAFETY: the mapping is read-only and is dropped before this function returns. Transcript
    // files can be appended concurrently, but read-only mapping of an append-only log is the same
    // operational assumption made by the incremental TS scanner. If mapping fails, fall back to an
    // owned read so correctness does not depend on platform mmap behavior.
    if let Ok(map) = unsafe { MmapOptions::new().map(file) } {
        return Ok(scan_bytes(&map, provider));
    }
    let mut clone = file.try_clone()?;
    clone.seek(SeekFrom::Start(0))?;
    let mut bytes = Vec::with_capacity(length as usize);
    clone.read_to_end(&mut bytes)?;
    Ok(scan_bytes(&bytes, provider))
}

fn scan_plain_file(
    path: &Path,
    provider: Provider,
    resume_position: Option<&ResumePosition>,
) -> Result<TranscriptParseResult, ScanError> {
    scan_test_barrier(path, "start");
    let mut file = File::open(path)?;
    let initial_size = file.metadata()?.len();

    let valid_resume = resume_position.and_then(|position| {
        let (resume_offset, state) = valid_resume_state(provider, position)?;
        let guard_start = resume_offset - position.guard_length;
        let guard = read_exact_at(&file, guard_start, position.guard_length).ok()?;
        (fnv1a_32(&guard) == position.guard_hash).then_some((resume_offset, state))
    });

    let Some((resume_offset, initial_state)) = valid_resume else {
        return Ok(scan_whole_plain_file(&file, provider)?);
    };

    // Incremental scans intentionally avoid trusting a long-lived whole-file mmap. Read only the
    // append range, parse that range, and revalidate size before exposing the snapshot for commit.
    file.seek(SeekFrom::Start(resume_offset))?;
    let mut appended = Vec::new();
    file.read_to_end(&mut appended)?;
    let core = scan_window_bytes(&appended, provider, resume_offset, initial_state);
    let (position, core) =
        position_with_guard(core, |start, length| read_exact_at(&file, start, length))?;

    scan_test_barrier(path, "incremental-before-size-revalidate");
    if file.metadata()?.len() != initial_size {
        return Err(ScanError::FileChanged);
    }

    Ok(TranscriptParseResult {
        records: core.records,
        tail_records: core.tail_records,
        malformed_records: core.malformed_records,
        position,
        resumed: true,
    })
}

/// Read one uncompressed JSONL transcript with the committed-line/tail semantics of
/// readTranscriptRecords. No resume position is supplied, matching the corpus oracle entry point.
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
        decoder.read_to_end(&mut decoded)?;
        let mut result = scan_bytes(&decoded, provider);
        result.position.resume_offset = 0;
        result.position.guard_length = 0;
        result.position.guard_hash = 0;
        return Ok(result);
    }
    scan_plain_file(path, provider, None).map_err(|error| match error {
        ScanError::Io(error) => error,
        ScanError::FileChanged => std::io::Error::new(
            std::io::ErrorKind::Interrupted,
            "file changed while scanning",
        ),
    })
}

/// Resume scanning a plain `.jsonl` transcript from a previously committed position when the guard
/// proves that the bytes before `resumeOffset` are unchanged. Guard/state failure intentionally falls
/// back to a whole-file parse with `resumed:false`, exactly as the TypeScript reader does.
///
/// `.jsonl.zst` archives never resume: compressed byte offsets cannot represent decoded positions,
/// so they are always parsed whole and return a zero/non-resumable position.
///
/// Host file identity is deliberately outside this portable engine-level position. The cache driver
/// that adopts this API must compare it before calling, just as the TypeScript caller does.
pub fn scan_file_incremental(
    path: &Path,
    provider: Provider,
    position: &ResumePosition,
) -> Result<TranscriptParseResult, ScanError> {
    let file_name = path
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("");
    if file_name.ends_with(".jsonl.zst") {
        return try_read_transcript_records(path, provider).map_err(ScanError::Io);
    }
    scan_plain_file(path, provider, Some(position))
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
