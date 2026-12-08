//! Transcript ingestion engine owned by the usage actor.
//!
//! This is the daemon data-plane port of the TypeScript discovery/cache driver: readdir-order
//! recursive walking, host file identity, committed-prefix resume, archive replacement, retained
//! deleted history, cache-order rewriting, and coverage markers. Aggregation and pricing are
//! deliberately outside this module.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use transcript_scan::{
    Provider, ResumePosition, TranscriptParseResult, UsageRecord, UsageSpeed,
    scan_file_incremental, try_read_transcript_records,
};

use crate::usage_payload::{FileUsageData, PayloadRecord, js_number_value};
use crate::usage_store::{StoredFile, StoredSource};

const GUARD_LENGTH: u64 = 64;
const MAX_SAFE_INTEGER_U64: u64 = 9_007_199_254_740_991;
const FULL_SCAN_HISTORY_LIMIT: usize = 32;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UsageSourceManifestEntry {
    pub source_key: String,
    pub provider: Provider,
    pub dir: String,
    pub ordinal: i64,
    #[serde(default)]
    pub file_name: Option<String>,
    #[serde(default)]
    pub physical_source_id: Option<String>,
    #[serde(default)]
    pub volume_id_hint: Option<String>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum ReconcileMode {
    Required,
    AllowStale,
    MemoryOnly,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsagePrepareOptions {
    pub manifest_revision: String,
    pub window_start_ms: f64,
    #[serde(default)]
    pub window_end_ms: f64,
    #[serde(default)]
    pub retention_cutoff_ms: f64,
    #[serde(default)]
    pub max_stale_ms: Option<f64>,
    #[serde(default = "default_reconcile")]
    pub reconcile: ReconcileMode,
}

fn default_reconcile() -> ReconcileMode {
    ReconcileMode::Required
}

#[derive(Debug, Clone, PartialEq)]
pub struct CachePosition {
    pub file_id: Option<String>,
    pub resume_offset: f64,
    pub guard_length: f64,
    pub guard_hash: f64,
    pub state: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CachedFile {
    pub size: f64,
    pub mtime_ms: f64,
    pub provider: Provider,
    pub records: Vec<PayloadRecord>,
    pub tail_records: Vec<PayloadRecord>,
    pub malformed_records: Vec<f64>,
    pub position: CachePosition,
}

impl CachedFile {
    fn all_records(&self) -> Vec<PayloadRecord> {
        let mut records = self.records.clone();
        records.extend(self.tail_records.iter().cloned());
        records
    }
}

#[derive(Debug, Default)]
pub struct FileCache {
    order: Vec<String>,
    entries: HashMap<String, CachedFile>,
}

impl FileCache {
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn get(&self, path: &str) -> Option<&CachedFile> {
        self.entries.get(path)
    }

    pub fn contains(&self, path: &str) -> bool {
        self.entries.contains_key(path)
    }

    pub fn set(&mut self, path: String, entry: CachedFile) -> Option<CachedFile> {
        if !self.entries.contains_key(&path) {
            self.order.push(path.clone());
        }
        self.entries.insert(path, entry)
    }

    pub fn delete(&mut self, path: &str) -> Option<CachedFile> {
        let removed = self.entries.remove(path)?;
        if let Some(index) = self.order.iter().position(|candidate| candidate == path) {
            self.order.remove(index);
        }
        Some(removed)
    }

    pub fn keys(&self) -> Vec<String> {
        self.order.clone()
    }

    pub fn iter(&self) -> impl Iterator<Item = (&String, &CachedFile)> {
        self.order.iter().filter_map(|path| {
            self.entries
                .get_key_value(path)
                .map(|(_, entry)| (path, entry))
        })
    }

    fn replace_order(&mut self, order: Vec<String>) {
        debug_assert_eq!(order.len(), self.entries.len());
        self.order = order;
    }
}

#[derive(Debug, Clone)]
pub struct SourceState {
    pub manifest: UsageSourceManifestEntry,
    pub watching: bool,
    pub watch_message: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FullScanEntry {
    pub scanned_at_ms: f64,
    pub window_start_ms: f64,
}

#[derive(Debug, Clone)]
pub struct TranscriptFile {
    pub path: String,
    pub size: f64,
    pub mtime_ms: f64,
}

#[derive(Debug, Default)]
pub struct DiscoveryResult {
    pub files: Vec<TranscriptFile>,
    pub walked: Vec<String>,
    pub failed_paths: usize,
}

fn system_time_to_ms(time: SystemTime) -> f64 {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => duration.as_secs() as f64 * 1000.0 + duration.subsec_nanos() as f64 / 1e6,
        Err(error) => {
            let duration = error.duration();
            -(duration.as_secs() as f64 * 1000.0 + duration.subsec_nanos() as f64 / 1e6)
        }
    }
}

fn path_to_string(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

/// Recursive pre-order walk in first-seen readdir order. Sibling directories may be parallel in
/// the TypeScript implementation, but Promise.all reassembles each sibling's list at its original
/// position; this sequential walk therefore yields the same observable order.
pub fn list_transcript_files(
    root: &str,
    since_ms: f64,
    file_name: Option<&str>,
) -> DiscoveryResult {
    fn walk(dir: &Path, file_name: Option<&str>, out: &mut Vec<String>, failures: &mut usize) {
        let entries = match std::fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(_) => {
                *failures += 1;
                return;
            }
        };
        for entry in entries {
            let Ok(entry) = entry else {
                *failures += 1;
                continue;
            };
            let child = entry.path();
            let is_directory = entry
                .file_type()
                .map(|file_type| file_type.is_dir())
                .unwrap_or(false);
            if is_directory {
                walk(&child, file_name, out, failures);
                continue;
            }
            let name = entry.file_name().to_string_lossy().into_owned();
            let matches = match file_name {
                Some(required) => name == required,
                None => name.ends_with(".jsonl") || name.ends_with(".jsonl.zst"),
            };
            if matches {
                out.push(path_to_string(&child));
            }
        }
    }

    let mut walked = Vec::new();
    let mut failed_paths = 0usize;
    walk(Path::new(root), file_name, &mut walked, &mut failed_paths);

    let stat_failures = std::sync::atomic::AtomicUsize::new(0);
    let statted: Vec<Option<TranscriptFile>> = walked
        .par_iter()
        .map(|candidate| match std::fs::metadata(candidate) {
            Ok(metadata) => {
                if metadata.is_file() {
                    let mtime_ms = metadata.modified().map(system_time_to_ms).unwrap_or(0.0);
                    (mtime_ms >= since_ms).then_some(TranscriptFile {
                        path: candidate.clone(),
                        size: metadata.len() as f64,
                        mtime_ms,
                    })
                } else {
                    None
                }
            }
            Err(error) => {
                if error.kind() != std::io::ErrorKind::NotFound {
                    stat_failures.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
                None
            }
        })
        .collect();
    failed_paths += stat_failures.load(std::sync::atomic::Ordering::Relaxed);
    DiscoveryResult {
        files: statted.into_iter().flatten().collect(),
        walked,
        failed_paths,
    }
}

#[cfg(windows)]
pub fn host_file_identity(path: &str) -> Option<String> {
    use windows_sys::Win32::Foundation::{CloseHandle, GENERIC_READ, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, GetFileInformationByHandle, OPEN_EXISTING,
    };

    let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
    let handle = unsafe {
        CreateFileW(
            wide.as_ptr(),
            GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            std::ptr::null(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS,
            std::ptr::null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE || handle.is_null() {
        return None;
    }
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe { GetFileInformationByHandle(handle, &mut info) } != 0;
    unsafe {
        CloseHandle(handle);
    }
    if !ok {
        return None;
    }
    let index = (u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow);
    Some(format!("{}:{}", info.dwVolumeSerialNumber, index))
}

#[cfg(unix)]
pub fn host_file_identity(path: &str) -> Option<String> {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::metadata(path).ok()?;
    Some(format!("{}:{}", metadata.dev(), metadata.ino()))
}

#[cfg(not(any(unix, windows)))]
pub fn host_file_identity(_path: &str) -> Option<String> {
    None
}

#[cfg(windows)]
fn normalized_windows_components(path: &str) -> Vec<String> {
    use std::path::Component;

    let path = path.replace('/', "\\");
    let mut parts = Vec::<String>::new();
    let mut root_len = 0usize;
    for component in Path::new(&path).components() {
        match component {
            Component::Prefix(prefix) => {
                parts.push(prefix.as_os_str().to_string_lossy().to_lowercase());
                root_len = parts.len();
            }
            Component::RootDir => {
                if parts.len() == root_len {
                    parts.push("\\".to_owned());
                }
                root_len = parts.len();
            }
            Component::CurDir => {}
            Component::ParentDir => {
                if parts.len() > root_len {
                    parts.pop();
                } else if root_len == 0 {
                    parts.push("..".to_owned());
                }
                // In an absolute path a parent at the root stays at the root, matching
                // path.win32.resolve/relative normalization.
            }
            Component::Normal(segment) => {
                parts.push(segment.to_string_lossy().to_lowercase());
            }
        }
    }
    while parts.len() > root_len.max(1) && parts.last().is_some_and(String::is_empty) {
        parts.pop();
    }
    parts
}

pub fn is_within_directory(file_or_dir: &str, dir: &str) -> bool {
    #[cfg(windows)]
    {
        let child = normalized_windows_components(file_or_dir);
        let parent = normalized_windows_components(dir);
        child.len() >= parent.len() && child.starts_with(&parent)
    }
    #[cfg(not(windows))]
    {
        let parent = Path::new(dir);
        let child = Path::new(file_or_dir);
        child == parent || child.starts_with(parent)
    }
}

pub fn file_parent_within(path: &str, dir: &str) -> bool {
    let parent = Path::new(path)
        .parent()
        .map(path_to_string)
        .unwrap_or_default();
    is_within_directory(&parent, dir)
}

fn usage_record_to_payload(record: &UsageRecord) -> PayloadRecord {
    PayloadRecord {
        timestamp_ms: record.timestamp_ms,
        model: record.model.clone(),
        rate_model: record.rate_model.clone(),
        session_id: record.session_id.clone(),
        uncached_input_tokens: record.totals.uncached_input_tokens as f64,
        cached_input_tokens: record.totals.cached_input_tokens as f64,
        cache_creation_tokens: record.totals.cache_creation_tokens as f64,
        output_tokens: record.totals.output_tokens as f64,
        reasoning_tokens: record.totals.reasoning_tokens as f64,
        cache_creation1h_tokens: record.cache_creation1h_tokens.map(|value| value as f64),
        reported_cost_usd: record.reported_cost_usd,
        speed: record.speed,
        model_calls: record.model_calls.map(|value| value as f64),
        unresolved_service_tier_turn_id: record.unresolved_service_tier_turn_id.clone(),
        dedupe_key: record.dedupe_key.clone(),
    }
}

fn merge_payload_copies(held: &PayloadRecord, copy: &PayloadRecord) -> PayloadRecord {
    let reported_cost = match (held.reported_cost_usd, copy.reported_cost_usd) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    };
    let held_model_calls = held.model_calls.unwrap_or(0.0);
    let copy_model_calls = copy.model_calls.unwrap_or(0.0);
    let model_calls = held_model_calls.max(copy_model_calls);
    if copy.uncached_input_tokens <= held.uncached_input_tokens
        && copy.cached_input_tokens <= held.cached_input_tokens
        && copy.cache_creation_tokens <= held.cache_creation_tokens
        && copy.output_tokens <= held.output_tokens
        && copy.reasoning_tokens <= held.reasoning_tokens
        && copy.cache_creation1h_tokens.unwrap_or(0.0)
            <= held.cache_creation1h_tokens.unwrap_or(0.0)
        && copy_model_calls <= held_model_calls
        && reported_cost == held.reported_cost_usd
    {
        return held.clone();
    }
    let cache_creation1h = held
        .cache_creation1h_tokens
        .unwrap_or(0.0)
        .max(copy.cache_creation1h_tokens.unwrap_or(0.0));
    let mut merged = held.clone();
    merged.cache_creation1h_tokens = (cache_creation1h > 0.0).then_some(cache_creation1h);
    merged.model_calls = (model_calls > 1.0).then_some(model_calls);
    merged.uncached_input_tokens = held.uncached_input_tokens.max(copy.uncached_input_tokens);
    merged.cached_input_tokens = held.cached_input_tokens.max(copy.cached_input_tokens);
    merged.cache_creation_tokens = held.cache_creation_tokens.max(copy.cache_creation_tokens);
    merged.output_tokens = held.output_tokens.max(copy.output_tokens);
    merged.reasoning_tokens = held.reasoning_tokens.max(copy.reasoning_tokens);
    merged.reported_cost_usd = reported_cost;
    merged
}

pub fn dedupe_payload_within_file(records: &[PayloadRecord]) -> Vec<PayloadRecord> {
    let mut kept: Vec<PayloadRecord> = Vec::new();
    let mut first_index: HashMap<&str, usize> = HashMap::new();
    for record in records {
        if let Some(key) = record.dedupe_key.as_deref() {
            if let Some(index) = first_index.get(key).copied() {
                kept[index] = merge_payload_copies(&kept[index], record);
                continue;
            }
            first_index.insert(key, kept.len());
        }
        kept.push(record.clone());
    }
    kept
}

fn position_from_parser(
    position: &transcript_scan::TranscriptParsePosition,
    file_id: Option<String>,
) -> CachePosition {
    CachePosition {
        file_id,
        resume_offset: position.resume_offset as f64,
        guard_length: position.guard_length as f64,
        guard_hash: f64::from(position.guard_hash),
        state: position.state.clone(),
    }
}

fn resume_position(position: &CachePosition) -> Option<ResumePosition> {
    let integer = |value: f64, max: u64| {
        (value.is_finite() && value.trunc() == value && value >= 0.0 && value <= max as f64)
            .then_some(value as u64)
    };
    let resume_offset = integer(position.resume_offset, MAX_SAFE_INTEGER_U64)?;
    let guard_length = integer(position.guard_length, GUARD_LENGTH)?;
    let guard_hash_integer = integer(position.guard_hash, u64::from(u32::MAX))?;
    Some(ResumePosition {
        resume_offset,
        guard_length,
        guard_hash: guard_hash_integer as u32,
        state: position.state.clone(),
    })
}

fn scan_one_file(
    file: &TranscriptFile,
    provider: Provider,
    cached: Option<&CachedFile>,
) -> (Option<TranscriptParseResult>, Option<String>, bool) {
    let file_id = host_file_identity(&file.path);
    let path = Path::new(&file.path);
    let compressed = file.path.ends_with(".jsonl.zst");
    let can_resume = !compressed
        && cached.is_some_and(|entry| {
            entry.provider == provider
                && file.size > entry.size
                && entry.position.file_id.is_some()
                && entry.position.file_id == file_id
        });
    if can_resume {
        let position = cached.and_then(|entry| resume_position(&entry.position));
        if let Some(position) = position {
            // A racing writer invalidates the append snapshot. Do not commit either generation;
            // query-time reconciliation or the next watcher pass will reread a stable file.
            return match scan_file_incremental(path, provider, &position) {
                Ok(result) => {
                    let resumed = result.resumed;
                    (Some(result), file_id, resumed)
                }
                Err(_) => (None, file_id, false),
            };
        }
    }
    let result = try_read_transcript_records(path, provider).ok();
    (result, file_id, false)
}

fn apply_parse(
    file: &TranscriptFile,
    provider: Provider,
    cached: Option<&CachedFile>,
    parsed: Option<TranscriptParseResult>,
    file_id: Option<String>,
) -> (Vec<PayloadRecord>, Vec<f64>, Option<CachedFile>, bool) {
    let Some(parsed) = parsed else {
        let records = cached
            .filter(|entry| entry.provider == provider)
            .map(CachedFile::all_records)
            .unwrap_or_default();
        let malformed = cached
            .filter(|entry| entry.provider == provider)
            .map(|entry| entry.malformed_records.clone())
            .unwrap_or_default();
        return (records, malformed, None, true);
    };

    let mut parsed_committed = parsed
        .records
        .iter()
        .map(usage_record_to_payload)
        .collect::<Vec<_>>();
    let mut tail_records = parsed
        .tail_records
        .iter()
        .map(usage_record_to_payload)
        .collect::<Vec<_>>();

    if !parsed.resumed
        && let Some(entry) = cached.filter(|entry| entry.provider == provider)
    {
        // Whole-file reparses re-emit requests unresolved; occurrence-order matching preserves
        // corrections even when equal rows repeat, mirroring TypeScript applyParsedFile.
        let mut saved: HashMap<String, std::collections::VecDeque<PayloadRecord>> = HashMap::new();
        for previous in entry.records.iter().chain(entry.tail_records.iter()) {
            saved
                .entry(record_identity_json(previous, provider))
                .or_default()
                .push_back(previous.clone());
        }
        for record in parsed_committed.iter_mut().chain(tail_records.iter_mut()) {
            let corrected = saved
                .get_mut(&record_identity_json(record, provider))
                .and_then(std::collections::VecDeque::pop_front);
            if record.unresolved_service_tier_turn_id.is_some()
                && corrected
                    .as_ref()
                    .is_some_and(|corrected| corrected.unresolved_service_tier_turn_id.is_none())
            {
                let corrected = corrected.expect("checked");
                record.speed = corrected.speed;
                record.unresolved_service_tier_turn_id = None;
            }
        }
    }
    if parsed.resumed
        && let Some(entry) = cached.filter(|entry| entry.provider == provider)
        && !entry.tail_records.is_empty()
    {
        let mut reparsed = parsed_committed.iter_mut().chain(tail_records.iter_mut());
        for previous in &entry.tail_records {
            let Some(record) = reparsed.next() else {
                break;
            };
            if record.unresolved_service_tier_turn_id.is_some()
                && previous.unresolved_service_tier_turn_id.is_none()
                && record_identity_json(record, provider)
                    == record_identity_json(previous, provider)
            {
                record.speed = previous.speed;
                record.unresolved_service_tier_turn_id = None;
            }
        }
    }

    let mut committed = Vec::new();
    if parsed.resumed
        && let Some(entry) = cached.filter(|entry| entry.provider == provider)
    {
        committed.extend(entry.records.iter().cloned());
    }
    committed.extend(parsed_committed);
    let committed = dedupe_payload_within_file(&committed);
    let mut visible = committed.clone();
    visible.extend(tail_records.iter().cloned());
    let malformed = parsed
        .malformed_records
        .iter()
        .map(|timestamp| *timestamp as f64)
        .collect::<Vec<_>>();
    let entry = CachedFile {
        size: file.size,
        mtime_ms: file.mtime_ms,
        provider,
        records: committed,
        tail_records,
        malformed_records: malformed.clone(),
        position: position_from_parser(&parsed.position, file_id),
    };
    (visible, malformed, Some(entry), false)
}

#[derive(Debug, Clone)]
pub struct ScannedFile {
    pub path: String,
    pub records: Vec<PayloadRecord>,
    pub malformed_records: Vec<f64>,
    pub failed: bool,
    pub updated: bool,
}

#[derive(Debug, Clone)]
pub struct ScannedSource {
    pub source_key: String,
    pub provider: Provider,
    pub dir: String,
    pub ordinal: i64,
    pub volume_id: String,
    pub files: Option<Vec<ScannedFile>>,
    pub walked: Option<Vec<String>>,
    pub status: String,
    pub message: Option<String>,
    pub reused: bool,
}

pub struct PrepareOutcome {
    pub scan_generation: u64,
    pub reconciled: bool,
    pub from_memory: bool,
    pub reused_transcript_scan_at_ms: Option<f64>,
    pub sources: Vec<ScannedSource>,
    pub changed_paths: usize,
    pub unresolved_service_tier_records: Vec<Value>,
}

fn coverage_key(source: &UsageSourceManifestEntry) -> String {
    format!("{}\0{}", source.provider.as_str(), source.dir)
}

/// Dirty source row pending persistence: `(provider, dir, ordinal, volumeId, coveredSinceMs)`.
/// Tuple positions mirror `SourceMutation` so the flush path can forward them without a copy.
pub type DirtySourceRow = (String, String, i64, Option<String>, Option<f64>);

pub struct UsageIngestion {
    pub files: FileCache,
    pub sources: Vec<SourceState>,
    pub manifest_revision: Option<String>,
    pub scan_generation: u64,
    pub covered_since: HashMap<String, f64>,
    source_volume_ids: HashMap<String, String>,
    pub last_full_scans: HashMap<String, Vec<FullScanEntry>>,
    pub dedupe_key_counts: HashMap<String, usize>,
    pub dedupe_collision_version: u64,
    pub dirty_files: HashSet<String>,
    pub dirty_deleted_files: HashSet<String>,
    pub dirty_sources: HashSet<String>,
    pub dirty_source_rows: HashMap<String, DirtySourceRow>,
    /// Per-process content serial for rollup invalidation. Assigned on every replacement or
    /// in-place mutation of a cached file; never persisted because the rollup cache is
    /// per-process as well.
    file_serials: HashMap<String, u64>,
    next_file_serial: u64,
    unresolved_memo_generation: u64,
    unresolved_memo: Vec<(f64, Value)>,
}

impl UsageIngestion {
    pub fn new(scan_generation: u64) -> Self {
        Self {
            files: FileCache::default(),
            sources: Vec::new(),
            manifest_revision: None,
            scan_generation,
            covered_since: HashMap::new(),
            source_volume_ids: HashMap::new(),
            last_full_scans: HashMap::new(),
            dedupe_key_counts: HashMap::new(),
            dedupe_collision_version: 0,
            dirty_files: HashSet::new(),
            dirty_deleted_files: HashSet::new(),
            dirty_sources: HashSet::new(),
            dirty_source_rows: HashMap::new(),
            file_serials: HashMap::new(),
            next_file_serial: 0,
            unresolved_memo_generation: u64::MAX,
            unresolved_memo: Vec::new(),
        }
    }

    pub fn load_snapshot(
        &mut self,
        files: Vec<StoredFile>,
        sources: Vec<StoredSource>,
    ) -> Result<(), String> {
        self.files = FileCache::default();
        for file in files {
            let provider = Provider::parse(&file.provider)
                .ok_or_else(|| format!("unknown stored provider {}", file.provider))?;
            let state = serde_json::from_str(&file.state_json).unwrap_or(Value::Null);
            self.insert_file_entry(
                file.path,
                CachedFile {
                    size: file.size,
                    mtime_ms: file.mtime_ms,
                    provider,
                    records: file.usage.committed_records,
                    tail_records: file.usage.tail_records,
                    malformed_records: file.usage.malformed_records,
                    position: CachePosition {
                        file_id: file.file_id,
                        resume_offset: file.resume_offset,
                        guard_length: file.guard_length,
                        guard_hash: file.guard_hash,
                        state,
                    },
                },
            );
        }
        self.source_volume_ids = sources
            .iter()
            .filter_map(|source| {
                source
                    .volume_id
                    .clone()
                    .filter(|volume_id| !volume_id.is_empty())
                    .map(|volume_id| (source.source_key.clone(), volume_id))
            })
            .collect();
        self.covered_since = sources
            .into_iter()
            .filter_map(|source| {
                source
                    .covered_since_ms
                    .map(|since| (source.source_key, since))
            })
            .collect();
        Ok(())
    }

    fn bump_generation(&mut self) {
        self.scan_generation += 1;
    }

    fn unique_dedupe_keys(entry: &CachedFile) -> Vec<String> {
        let mut keys = HashSet::new();
        for record in entry.records.iter().chain(entry.tail_records.iter()) {
            if let Some(key) = &record.dedupe_key {
                keys.insert(key.clone());
            }
        }
        keys.into_iter().collect()
    }

    fn remove_dedupe_counts(&mut self, entry: &CachedFile) {
        for key in Self::unique_dedupe_keys(entry) {
            let Some(count) = self.dedupe_key_counts.get(&key).copied() else {
                continue;
            };
            if count <= 1 {
                self.dedupe_key_counts.remove(&key);
            } else {
                self.dedupe_key_counts.insert(key, count - 1);
                if count == 2 {
                    self.dedupe_collision_version += 1;
                }
            }
        }
    }

    fn add_dedupe_keys(&mut self, keys: Vec<String>) {
        for key in keys {
            let next = self.dedupe_key_counts.get(&key).copied().unwrap_or(0) + 1;
            self.dedupe_key_counts.insert(key, next);
            if next == 2 {
                self.dedupe_collision_version += 1;
            }
        }
    }

    /// JavaScript `Map.set` replacement semantics plus the cross-file key collision accounting
    /// used by the aggregation rollup fast path. The usage actor is serialized, but provider
    /// takeover still has one observable ordering rule: the old provider's freshness markers for
    /// enclosing directories must not vouch for a cache now owned by another parser.
    fn insert_file_entry(&mut self, path: String, entry: CachedFile) {
        self.next_file_serial += 1;
        self.file_serials
            .insert(path.clone(), self.next_file_serial);
        let new_keys = Self::unique_dedupe_keys(&entry);
        let new_provider = entry.provider;
        let previous = self.files.set(path.clone(), entry);
        if let Some(previous) = &previous {
            self.remove_dedupe_counts(previous);
            if previous.provider != new_provider {
                let prefix = format!("{}\0", previous.provider.as_str());
                let doomed: Vec<String> = self
                    .last_full_scans
                    .keys()
                    .filter(|key| {
                        key.starts_with(&prefix) && {
                            let dir = &key[prefix.len()..];
                            is_within_directory(&path, dir)
                        }
                    })
                    .cloned()
                    .collect();
                for key in doomed {
                    self.last_full_scans.remove(&key);
                }
            }
        }
        self.add_dedupe_keys(new_keys);
    }

    fn set_file(&mut self, path: String, entry: CachedFile) {
        self.insert_file_entry(path.clone(), entry);
        self.dirty_deleted_files.remove(&path);
        self.dirty_files.insert(path);
        self.bump_generation();
    }

    fn delete_file(&mut self, path: &str) -> bool {
        let Some(removed) = self.files.delete(path) else {
            return false;
        };
        self.file_serials.remove(path);
        self.remove_dedupe_counts(&removed);
        self.dirty_files.remove(path);
        self.dirty_deleted_files.insert(path.to_owned());
        self.bump_generation();
        true
    }

    fn mark_source_dirty(&mut self, source: &UsageSourceManifestEntry, volume_id: Option<String>) {
        let covered = self.covered_since.get(&coverage_key(source)).copied();
        self.dirty_sources.insert(source.source_key.clone());
        self.dirty_source_rows.insert(
            source.source_key.clone(),
            (
                source.provider.as_str().to_owned(),
                source.dir.clone(),
                source.ordinal,
                volume_id,
                covered,
            ),
        );
    }

    pub fn configure_sources(
        &mut self,
        manifest_revision: String,
        entries: Vec<UsageSourceManifestEntry>,
    ) {
        let changed = self.manifest_revision.as_deref() != Some(manifest_revision.as_str())
            || self.sources.len() != entries.len()
            || self
                .sources
                .iter()
                .zip(entries.iter())
                .any(|(old, new)| old.manifest != *new);
        self.sources = entries
            .into_iter()
            .map(|manifest| SourceState {
                manifest,
                watching: false,
                watch_message: None,
            })
            .collect();
        self.manifest_revision = Some(manifest_revision);
        if changed {
            self.bump_generation();
            for source in self.sources.clone() {
                let volume_id = host_file_identity(&source.manifest.dir);
                self.mark_source_dirty(&source.manifest, volume_id);
            }
        }
    }

    fn cover(&mut self, source: &UsageSourceManifestEntry, window_start_ms: f64) {
        let key = coverage_key(source);
        if self
            .covered_since
            .get(&key)
            .is_some_and(|since| *since <= window_start_ms)
        {
            return;
        }
        self.covered_since.insert(key, window_start_ms);
        self.dirty_sources.insert(source.source_key.clone());
        self.bump_generation();
    }

    fn record_full_scan(
        &mut self,
        source: &UsageSourceManifestEntry,
        window_start_ms: f64,
        scanned_at_ms: f64,
    ) {
        let entries = self
            .last_full_scans
            .entry(coverage_key(source))
            .or_default();
        entries.retain(|entry| entry.window_start_ms < window_start_ms);
        if entries.len() >= FULL_SCAN_HISTORY_LIMIT - 1 {
            let overflow = entries.len() + 1 - (FULL_SCAN_HISTORY_LIMIT - 1);
            entries.drain(0..overflow);
        }
        entries.push(FullScanEntry {
            scanned_at_ms,
            window_start_ms,
        });
    }

    fn fresh_full_scan_at(
        &self,
        source: &UsageSourceManifestEntry,
        window_start_ms: f64,
        now_ms: f64,
        max_stale_ms: f64,
    ) -> Option<f64> {
        let overlapping = self.sources.iter().any(|other| {
            other.manifest.provider != source.provider
                && (is_within_directory(&other.manifest.dir, &source.dir)
                    || is_within_directory(&source.dir, &other.manifest.dir))
        });
        if overlapping {
            return None;
        }
        self.last_full_scans
            .get(&coverage_key(source))?
            .iter()
            .filter(|entry| {
                entry.window_start_ms <= window_start_ms
                    && now_ms - entry.scanned_at_ms <= max_stale_ms
            })
            .map(|entry| entry.scanned_at_ms)
            .reduce(f64::max)
    }

    pub fn scan_source(
        &mut self,
        source_index: usize,
        window_start_ms: f64,
        from_memory: bool,
    ) -> ScannedSource {
        let Some(source_state) = self.sources.get(source_index) else {
            panic!("source index out of range");
        };
        let source = source_state.manifest.clone();
        let detected_volume_id = host_file_identity(&source.dir).unwrap_or_default();
        let detected_or_remembered = if detected_volume_id.is_empty() {
            self.source_volume_ids
                .get(&source.source_key)
                .cloned()
                .unwrap_or_default()
        } else {
            detected_volume_id
        };
        // TypeScript owns move/recreation continuity because it knows whether retained history
        // exists. When it supplies a hint, that hint is therefore authoritative; the daemon's
        // stat result is only the fallback for a cold or legacy-imported cache.
        let volume_id = source
            .volume_id_hint
            .clone()
            .filter(|hint| !hint.is_empty())
            .unwrap_or(detected_or_remembered);
        if !volume_id.is_empty() {
            self.source_volume_ids
                .insert(source.source_key.clone(), volume_id.clone());
        }
        self.mark_source_dirty(
            &source,
            (!volume_id.is_empty()).then_some(volume_id.clone()),
        );

        if !Path::new(&source.dir).exists() {
            let now = now_ms();
            self.cover(&source, window_start_ms);
            self.record_full_scan(&source, window_start_ms, now);
            self.mark_source_dirty(
                &source,
                (!volume_id.is_empty()).then_some(volume_id.clone()),
            );
            return ScannedSource {
                source_key: source.source_key,
                provider: source.provider,
                dir: source.dir,
                ordinal: source.ordinal,
                volume_id,
                files: None,
                walked: None,
                status: "missing".to_owned(),
                message: Some("No transcript directory on this environment.".to_owned()),
                reused: false,
            };
        }
        if from_memory {
            return ScannedSource {
                source_key: source.source_key,
                provider: source.provider,
                dir: source.dir,
                ordinal: source.ordinal,
                volume_id,
                files: Some(Vec::new()),
                walked: None,
                status: "ok".to_owned(),
                message: None,
                reused: true,
            };
        }

        let discovery =
            list_transcript_files(&source.dir, window_start_ms, source.file_name.as_deref());
        let snapshots = discovery
            .files
            .iter()
            .map(|file| self.files.get(&file.path).cloned())
            .collect::<Vec<_>>();
        let read_results = discovery
            .files
            .par_iter()
            .zip(snapshots.par_iter())
            .map(|(file, cached)| {
                if let Some(hit) = cached.as_ref().filter(|entry| {
                    entry.provider == source.provider
                        && entry.size == file.size
                        && entry.mtime_ms == file.mtime_ms
                }) {
                    let scanned = ScannedFile {
                        path: file.path.clone(),
                        records: hit.all_records(),
                        malformed_records: hit.malformed_records.clone(),
                        failed: false,
                        updated: false,
                    };
                    return (scanned, None);
                }
                let (parsed, file_id, _) = scan_one_file(file, source.provider, cached.as_ref());
                let (records, malformed, update, failed) =
                    apply_parse(file, source.provider, cached.as_ref(), parsed, file_id);
                let scanned = ScannedFile {
                    path: file.path.clone(),
                    records,
                    malformed_records: malformed,
                    failed,
                    updated: update.is_some(),
                };
                (scanned, update)
            })
            .collect::<Vec<_>>();

        let mut scanned_files = Vec::with_capacity(read_results.len());
        let mut read_failures = 0usize;
        for ((mut scanned, update), file) in read_results.into_iter().zip(discovery.files.iter()) {
            if scanned.failed {
                read_failures += 1;
            }
            if let Some(entry) = update {
                self.set_file(file.path.clone(), entry);
                scanned.updated = true;
            }
            scanned_files.push(scanned);
        }

        let live_paths: HashSet<&str> = discovery
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        for scanned in &scanned_files {
            if scanned.failed || !scanned.path.ends_with(".jsonl.zst") {
                continue;
            }
            let original = scanned.path.strip_suffix(".zst").unwrap_or(&scanned.path);
            if !live_paths.contains(original) {
                self.delete_file(original);
            }
        }

        let unread = discovery.failed_paths + read_failures;
        if unread == 0 {
            let now = now_ms();
            self.cover(&source, window_start_ms);
            self.record_full_scan(&source, window_start_ms, now);
        }
        self.mark_source_dirty(
            &source,
            (!volume_id.is_empty()).then_some(volume_id.clone()),
        );
        ScannedSource {
            source_key: source.source_key.clone(),
            provider: source.provider,
            dir: source.dir.clone(),
            ordinal: source.ordinal,
            volume_id,
            files: Some(scanned_files),
            walked: Some(discovery.walked),
            status: if unread == 0 { "ok" } else { "partial" }.to_owned(),
            message: (unread > 0).then(|| {
                format!("{unread} transcript path(s) could not be read; usage may be incomplete.")
            }),
            reused: false,
        }
    }

    fn reorder_cache_for_walks(&mut self, scanned: &[ScannedSource]) {
        for source in scanned {
            let Some(walked) = &source.walked else {
                continue;
            };
            let saved = self.files.keys();
            let members: HashSet<String> = saved
                .iter()
                .filter(|path| {
                    self.files.get(path).is_some_and(|entry| {
                        entry.provider == source.provider && file_parent_within(path, &source.dir)
                    })
                })
                .cloned()
                .collect();
            if members.len() < 2 {
                continue;
            }
            let listed: HashSet<&str> = walked.iter().map(String::as_str).collect();
            let mut target: Vec<String> = walked
                .iter()
                .filter(|path| members.contains(*path))
                .cloned()
                .collect();
            target.extend(
                saved
                    .iter()
                    .filter(|path| members.contains(*path) && !listed.contains(path.as_str()))
                    .cloned(),
            );
            let mut next = 0usize;
            let ordered: Vec<String> = saved
                .iter()
                .map(|path| {
                    if members.contains(path) {
                        let replacement = target[next].clone();
                        next += 1;
                        replacement
                    } else {
                        path.clone()
                    }
                })
                .collect();
            if ordered != saved {
                self.files.replace_order(ordered);
                self.bump_generation();
            }
        }
    }

    fn prune_retention(&mut self, retention_cutoff_ms: f64) {
        if retention_cutoff_ms <= 0.0 {
            return;
        }
        let doomed = self
            .files
            .iter()
            .filter(|(_, entry)| entry.mtime_ms < retention_cutoff_ms)
            .map(|(path, _)| path.clone())
            .collect::<Vec<_>>();
        let mut pruned = 0usize;
        for path in doomed {
            if self.delete_file(&path) {
                pruned += 1;
            }
        }
        if pruned == 0 {
            return;
        }
        for (key, since) in self.covered_since.clone() {
            if since < retention_cutoff_ms {
                self.covered_since.insert(key.clone(), retention_cutoff_ms);
                self.dirty_sources.insert(key);
            }
        }
        for entries in self.last_full_scans.values_mut() {
            for entry in entries {
                if entry.window_start_ms < retention_cutoff_ms {
                    entry.window_start_ms = retention_cutoff_ms;
                }
            }
        }
    }

    /// Reconcile only watcher-dirtied sources. File-level watcher event order is deliberately
    /// ignored: every dirty source is rediscovered and query-time scan semantics decide the cache.
    pub fn reconcile_sources(
        &mut self,
        source_indexes: &[usize],
        window_start_ms: f64,
        retention_cutoff_ms: f64,
    ) -> (u64, usize) {
        let mut scanned = Vec::with_capacity(source_indexes.len());
        for index in source_indexes {
            if *index < self.sources.len() {
                scanned.push(self.scan_source(*index, window_start_ms, false));
            }
        }
        self.reorder_cache_for_walks(&scanned);
        self.prune_retention(retention_cutoff_ms);
        let changed_paths = scanned
            .iter()
            .flat_map(|source| source.files.iter().flatten())
            .filter(|file| file.updated)
            .count();
        (self.scan_generation, changed_paths)
    }

    pub fn prepare(&mut self, options: &UsagePrepareOptions) -> Result<PrepareOutcome, String> {
        if self.manifest_revision.as_deref() != Some(options.manifest_revision.as_str()) {
            return Err("staleManifest".to_owned());
        }
        let now = now_ms();
        let memory_only = options.reconcile == ReconcileMode::MemoryOnly
            && !self.sources.is_empty()
            && self
                .sources
                .iter()
                .map(|source| source.manifest.dir.as_str())
                .collect::<HashSet<_>>()
                .len()
                == self.sources.len()
            && self.sources.iter().all(|source| {
                self.covered_since
                    .get(&coverage_key(&source.manifest))
                    .is_some_and(|since| *since <= options.window_start_ms)
            });
        let mut reused_at: Option<f64> = None;
        let mut scanned = Vec::with_capacity(self.sources.len());
        for index in 0..self.sources.len() {
            let source = self.sources[index].manifest.clone();
            let fresh_at = match options.reconcile {
                ReconcileMode::Required => None,
                ReconcileMode::MemoryOnly if memory_only => Some(f64::INFINITY),
                ReconcileMode::MemoryOnly => None,
                ReconcileMode::AllowStale => options.max_stale_ms.and_then(|max_stale| {
                    (max_stale > 0.0).then(|| {
                        self.fresh_full_scan_at(&source, options.window_start_ms, now, max_stale)
                    })?
                }),
            };
            if let Some(fresh) = fresh_at
                && fresh.is_finite()
            {
                reused_at = Some(reused_at.map_or(fresh, |old| old.min(fresh)));
            }
            let from_memory = memory_only || fresh_at.is_some();
            scanned.push(self.scan_source(index, options.window_start_ms, from_memory));
        }
        self.reorder_cache_for_walks(&scanned);
        self.prune_retention(options.retention_cutoff_ms);
        let changed_paths = scanned
            .iter()
            .flat_map(|source| source.files.iter().flatten())
            .filter(|file| file.updated)
            .count();
        Ok(PrepareOutcome {
            scan_generation: self.scan_generation,
            reconciled: options.reconcile != ReconcileMode::MemoryOnly || memory_only,
            from_memory: memory_only,
            reused_transcript_scan_at_ms: reused_at.filter(|value| value.is_finite()),
            sources: scanned,
            changed_paths,
            unresolved_service_tier_records: self
                .unresolved_service_tier_records(options.window_start_ms, options.window_end_ms),
        })
    }

    /// The identity-JSON occurrence scan is a pure function of ingestion state; only the
    /// window filter varies per query. Memoize the full scan per scan generation so warm
    /// repeated prepares do not re-serialize every codex record.
    fn unresolved_service_tier_records(
        &mut self,
        window_start_ms: f64,
        window_end_ms: f64,
    ) -> Vec<Value> {
        if self.unresolved_memo_generation != self.scan_generation {
            let mut entries = Vec::new();
            for source in &self.sources {
                if source.manifest.provider != Provider::Codex {
                    continue;
                }
                for (path, entry) in self.files.iter() {
                    if entry.provider != source.manifest.provider
                        || !file_parent_within(path, &source.manifest.dir)
                    {
                        continue;
                    }
                    for (stream, records) in
                        [("committed", &entry.records), ("tail", &entry.tail_records)]
                    {
                        let mut occurrence_by_identity: HashMap<String, usize> = HashMap::new();
                        for (ordinal, record) in records.iter().enumerate() {
                            let identity = record_identity_json(record, entry.provider);
                            let occurrence =
                                occurrence_by_identity.get(&identity).copied().unwrap_or(0) + 1;
                            occurrence_by_identity.insert(identity.clone(), occurrence);
                            let Some(turn_id) = &record.unresolved_service_tier_turn_id else {
                                continue;
                            };
                            entries.push((
                                record.timestamp_ms,
                                json!({
                                    "sourceKey": source.manifest.source_key,
                                    "path": path,
                                    "stream": stream,
                                    "ordinal": ordinal,
                                    "occurrence": occurrence,
                                    "identityJson": identity,
                                    "sessionId": record.session_id,
                                    "nativeTurnId": turn_id,
                                    "model": record.model,
                                }),
                            ));
                        }
                    }
                }
            }
            self.unresolved_memo = entries;
            self.unresolved_memo_generation = self.scan_generation;
        }
        self.unresolved_memo
            .iter()
            .filter(|(timestamp_ms, _)| {
                *timestamp_ms >= window_start_ms
                    && !(window_end_ms > 0.0 && *timestamp_ms >= window_end_ms)
            })
            .map(|(_, value)| value.clone())
            .collect()
    }

    pub fn file_serial(&self, path: &str) -> Option<u64> {
        self.file_serials.get(path).copied()
    }

    /// Validate then apply the second phase of service-tier correction. A stale or mismatched
    /// batch is rejected atomically; the caller retries from a fresh usagePrepare.
    pub fn apply_service_tier_corrections(
        &mut self,
        corrections: &[Value],
    ) -> Result<usize, String> {
        #[derive(Clone, Copy)]
        struct Valid<'a> {
            path: &'a str,
            stream: &'a str,
            ordinal: usize,
            speed: UsageSpeed,
        }
        let mut valid = Vec::new();
        for correction in corrections {
            let reference = correction
                .get("recordRef")
                .ok_or("correction missing recordRef")?;
            let path = reference
                .get("path")
                .and_then(Value::as_str)
                .ok_or("correction missing path")?;
            let stream = reference
                .get("stream")
                .and_then(Value::as_str)
                .ok_or("correction missing stream")?;
            let ordinal = reference
                .get("ordinal")
                .and_then(Value::as_u64)
                .ok_or("correction bad ordinal")? as usize;
            let speed = match correction.get("speed").and_then(Value::as_str) {
                Some("standard") => UsageSpeed::Standard,
                Some("fast") => UsageSpeed::Fast,
                Some("ultrafast") => UsageSpeed::Ultrafast,
                _ => return Err("correction bad speed".to_owned()),
            };
            let entry = self
                .files
                .get(path)
                .ok_or_else(|| format!("correction path not cached: {path}"))?;
            let records = match stream {
                "committed" => &entry.records,
                "tail" => &entry.tail_records,
                _ => return Err("correction bad stream".to_owned()),
            };
            let record = records.get(ordinal).ok_or("correction ordinal stale")?;
            let identity = record_identity_json(record, entry.provider);
            if reference.get("identityJson").and_then(Value::as_str) != Some(identity.as_str()) {
                return Err(format!("correction identity mismatch at {path}"));
            }
            if reference.get("nativeTurnId").and_then(Value::as_str)
                != record.unresolved_service_tier_turn_id.as_deref()
            {
                return Err(format!("correction turn mismatch at {path}"));
            }
            let occurrence = records
                .iter()
                .take(ordinal + 1)
                .filter(|candidate| record_identity_json(candidate, entry.provider) == identity)
                .count();
            if reference.get("occurrence").and_then(Value::as_u64) != Some(occurrence as u64) {
                return Err(format!("correction occurrence mismatch at {path}"));
            }
            valid.push(Valid {
                path,
                stream,
                ordinal,
                speed,
            });
        }
        if valid.is_empty() {
            return Ok(0);
        }
        let mut touched = HashSet::new();
        for correction in valid {
            let entry = self
                .files
                .entries
                .get_mut(correction.path)
                .ok_or("correction path disappeared")?;
            let record = match correction.stream {
                "committed" => &mut entry.records[correction.ordinal],
                _ => &mut entry.tail_records[correction.ordinal],
            };
            record.speed = correction.speed;
            record.unresolved_service_tier_turn_id = None;
            touched.insert(correction.path.to_owned());
        }
        for path in touched.iter().cloned() {
            self.next_file_serial += 1;
            self.file_serials
                .insert(path.clone(), self.next_file_serial);
            self.dirty_deleted_files.remove(&path);
            self.dirty_files.insert(path);
        }
        self.bump_generation();
        Ok(touched.len())
    }

    pub fn fingerprint(&self) -> Value {
        let files = self
            .files
            .iter()
            .enumerate()
            .map(|(index, (path, entry))| {
                json!({
                    "cacheOrder": index,
                    "path": path,
                    "provider": entry.provider.as_str(),
                    "size": js_number_value(entry.size),
                    "mtimeMs": js_number_value(entry.mtime_ms),
                    "records": entry.records.iter().map(|record| payload_record_json(record, entry.provider)).collect::<Vec<_>>(),
                    "tailRecords": entry.tail_records.iter().map(|record| payload_record_json(record, entry.provider)).collect::<Vec<_>>(),
                    "malformedRecords": entry.malformed_records.iter().map(|timestamp| js_number_value(*timestamp)).collect::<Vec<_>>(),
                    "position": position_json(&entry.position),
                })
            })
            .collect::<Vec<_>>();
        let mut covered_keys = self.covered_since.keys().collect::<Vec<_>>();
        covered_keys.sort();
        let covered = covered_keys
            .into_iter()
            .map(|key| json!([key, js_number_value(self.covered_since[key])]))
            .collect::<Vec<_>>();
        let sources = self
            .sources
            .iter()
            .map(|source| {
                let mut object = serde_json::Map::new();
                object.insert("sourceKey".to_owned(), json!(source.manifest.source_key));
                object.insert(
                    "provider".to_owned(),
                    json!(source.manifest.provider.as_str()),
                );
                object.insert("dir".to_owned(), json!(source.manifest.dir));
                object.insert("ordinal".to_owned(), json!(source.manifest.ordinal));
                if let Some(file_name) = &source.manifest.file_name {
                    object.insert("fileName".to_owned(), json!(file_name));
                }
                object.insert(
                    "coveredSince".to_owned(),
                    self.covered_since
                        .get(&coverage_key(&source.manifest))
                        .map(|value| js_number_value(*value))
                        .unwrap_or(Value::Null),
                );
                Value::Object(object)
            })
            .collect::<Vec<_>>();
        json!({
            "files": files,
            "coveredSince": covered,
            "sources": sources,
        })
    }

    pub fn clear_dirty(&mut self) {
        self.dirty_files.clear();
        self.dirty_deleted_files.clear();
        self.dirty_sources.clear();
        self.dirty_source_rows.clear();
    }
}

fn now_ms() -> f64 {
    system_time_to_ms(SystemTime::now())
}

fn position_json(position: &CachePosition) -> Value {
    let mut object = serde_json::Map::new();
    if let Some(file_id) = &position.file_id {
        object.insert("fileId".to_owned(), json!(file_id));
    }
    object.insert(
        "resumeOffset".to_owned(),
        js_number_value(position.resume_offset),
    );
    object.insert(
        "guardLength".to_owned(),
        js_number_value(position.guard_length),
    );
    object.insert("guardHash".to_owned(), js_number_value(position.guard_hash));
    object.insert("state".to_owned(), position.state.clone());
    Value::Object(object)
}

pub fn payload_record_json(record: &PayloadRecord, provider: Provider) -> Value {
    let mut object = serde_json::Map::new();
    object.insert("provider".to_owned(), json!(provider.as_str()));
    object.insert(
        "timestampMs".to_owned(),
        js_number_value(record.timestamp_ms),
    );
    object.insert("model".to_owned(), json!(record.model));
    if let Some(rate_model) = &record.rate_model {
        object.insert("rateModel".to_owned(), json!(rate_model));
    }
    object.insert("sessionId".to_owned(), json!(record.session_id));
    object.insert(
        "totals".to_owned(),
        json!({
            "uncachedInputTokens": js_number_value(record.uncached_input_tokens),
            "cachedInputTokens": js_number_value(record.cached_input_tokens),
            "cacheCreationTokens": js_number_value(record.cache_creation_tokens),
            "outputTokens": js_number_value(record.output_tokens),
            "reasoningTokens": js_number_value(record.reasoning_tokens),
        }),
    );
    if let Some(tokens) = record.cache_creation1h_tokens {
        object.insert("cacheCreation1hTokens".to_owned(), js_number_value(tokens));
    }
    object.insert(
        "reportedCostUsd".to_owned(),
        record
            .reported_cost_usd
            .map_or(Value::Null, js_number_value),
    );
    object.insert(
        "speed".to_owned(),
        json!(match record.speed {
            UsageSpeed::Standard => "standard",
            UsageSpeed::Fast => "fast",
            UsageSpeed::Ultrafast => "ultrafast",
        }),
    );
    if let Some(calls) = record.model_calls {
        object.insert("modelCalls".to_owned(), js_number_value(calls));
    }
    if let Some(turn_id) = &record.unresolved_service_tier_turn_id {
        object.insert("unresolvedServiceTierTurnId".to_owned(), json!(turn_id));
    }
    object.insert(
        "dedupeKey".to_owned(),
        record.dedupe_key.clone().map_or(Value::Null, Value::from),
    );
    Value::Object(object)
}

fn record_identity_json(record: &PayloadRecord, provider: Provider) -> String {
    let identity = json!([
        provider.as_str(),
        record.session_id,
        js_number_value(record.timestamp_ms),
        record.model,
        record.rate_model.clone().map_or(Value::Null, Value::from),
        {
            "uncachedInputTokens": js_number_value(record.uncached_input_tokens),
            "cachedInputTokens": js_number_value(record.cached_input_tokens),
            "cacheCreationTokens": js_number_value(record.cache_creation_tokens),
            "outputTokens": js_number_value(record.output_tokens),
            "reasoningTokens": js_number_value(record.reasoning_tokens),
        },
        record.reported_cost_usd.map_or(Value::Null, js_number_value),
        record.dedupe_key.clone().map_or(Value::Null, Value::from),
    ]);
    serde_json::to_string(&identity).unwrap_or_else(|_| "null".to_owned())
}

pub fn canonical_json(value: &Value) -> Value {
    match value {
        Value::Object(object) => {
            let mut keys = object.keys().collect::<Vec<_>>();
            keys.sort();
            let mut out = serde_json::Map::new();
            for key in keys {
                out.insert(key.clone(), canonical_json(&object[key]));
            }
            Value::Object(out)
        }
        Value::Array(rows) => Value::Array(rows.iter().map(canonical_json).collect()),
        other => other.clone(),
    }
}

pub fn fingerprint_hash(fingerprint: &Value) -> String {
    let canonical = canonical_json(fingerprint);
    transcript_scan::hex_sha256(
        serde_json::to_string(&canonical)
            .unwrap_or_else(|_| "null".to_owned())
            .as_bytes(),
    )
}

pub fn file_usage_data(entry: &CachedFile) -> FileUsageData {
    FileUsageData {
        committed_records: entry.records.clone(),
        tail_records: entry.tail_records.clone(),
        malformed_records: entry.malformed_records.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_record(key: Option<&str>) -> PayloadRecord {
        PayloadRecord {
            timestamp_ms: 1.0,
            model: "model".to_owned(),
            rate_model: None,
            session_id: "session".to_owned(),
            uncached_input_tokens: 1.0,
            cached_input_tokens: 0.0,
            cache_creation_tokens: 0.0,
            output_tokens: 1.0,
            reasoning_tokens: 0.0,
            cache_creation1h_tokens: None,
            reported_cost_usd: None,
            speed: UsageSpeed::Standard,
            model_calls: None,
            unresolved_service_tier_turn_id: None,
            dedupe_key: key.map(str::to_owned),
        }
    }

    fn test_entry(provider: Provider, key: Option<&str>) -> CachedFile {
        CachedFile {
            size: 10.0,
            mtime_ms: 10.0,
            provider,
            records: vec![test_record(key)],
            tail_records: Vec::new(),
            malformed_records: Vec::new(),
            position: CachePosition {
                file_id: None,
                resume_offset: 0.0,
                guard_length: 0.0,
                guard_hash: 0.0,
                state: Value::Null,
            },
        }
    }

    #[test]
    fn dedupe_collision_version_tracks_unique_file_key_membership() {
        let mut ingestion = UsageIngestion::new(0);
        ingestion.insert_file_entry(
            "a.jsonl".to_owned(),
            test_entry(Provider::Claude, Some("k")),
        );
        assert_eq!(ingestion.dedupe_collision_version, 0);
        ingestion.insert_file_entry(
            "b.jsonl".to_owned(),
            test_entry(Provider::Claude, Some("k")),
        );
        assert_eq!(ingestion.dedupe_key_counts.get("k"), Some(&2));
        assert_eq!(ingestion.dedupe_collision_version, 1);
        ingestion.insert_file_entry("a.jsonl".to_owned(), test_entry(Provider::Claude, None));
        assert_eq!(ingestion.dedupe_key_counts.get("k"), Some(&1));
        assert_eq!(ingestion.dedupe_collision_version, 2);
        ingestion.delete_file("b.jsonl");
        assert_eq!(ingestion.dedupe_key_counts.get("k"), None);
    }

    #[test]
    fn provider_takeover_invalidates_old_provider_full_scan_markers() {
        let mut ingestion = UsageIngestion::new(0);
        let (root, file) = if cfg!(windows) {
            (r"C:\root", r"C:\root\transcript.jsonl")
        } else {
            ("/root", "/root/transcript.jsonl")
        };
        ingestion.last_full_scans.insert(
            format!("claude\0{root}"),
            vec![FullScanEntry {
                scanned_at_ms: 1.0,
                window_start_ms: 0.0,
            }],
        );
        ingestion.insert_file_entry(file.to_owned(), test_entry(Provider::Claude, None));
        ingestion.insert_file_entry(file.to_owned(), test_entry(Provider::Codex, None));
        assert!(
            !ingestion
                .last_full_scans
                .contains_key(&format!("claude\0{root}")),
            "provider takeover must invalidate the old parser's freshness marker"
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_within_directory_matches_node_win32_goldens() {
        let cases = [
            (r"C:\Foo", r"C:\foo\bar", true),
            (r"C:\Foo", r"C:\Foobar\x", false),
            (r"C:\Foo", r"C:\Foo\..\Foobar\x", false),
            (r"C:\Foo", r"C:\Foo\bar\..\x", true),
            (r"\?\C:\Foo", r"C:\foo\bar", false),
            (r"\?\C:\Foo", r"\?\C:\foo\bar", true),
            (r"\server\share\Foo", r"\SERVER\SHARE\foo\bar", true),
            (r"C:\Foo", r"c:\foo\bar", true),
            (r"C:\", r"C:\foo", true),
        ];
        for (dir, child, expected) in cases {
            assert_eq!(
                is_within_directory(child, dir),
                expected,
                "dir={dir} child={child}"
            );
        }
    }
}
