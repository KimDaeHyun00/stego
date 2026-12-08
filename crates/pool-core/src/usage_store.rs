//! SQLite scan-cache store (`usage-scan-cache-v1.sqlite`, schema v1).
//!
//! The store is the authoritative scan-cache state for the usage daemon. The usage actor is the
//! single writer; every mutation batch commits in one SQLite transaction together with
//! `meta.persisted_scan_generation` so a crash can never leave row data newer than the generation
//! that vouches for it.
//!
//! Numeric file metadata is bound as `f64` even into INTEGER-affinity columns: SQLite converts
//! integral reals to integers exactly and keeps fractional values as REAL, which is the lossless
//! behavior for a format defined over JavaScript numbers.

use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};

use crate::usage_payload::{FileUsageData, decode_payload, encode_payload};

pub const STORE_FILE_NAME: &str = "usage-scan-cache-v1.sqlite";
pub const STORE_SCHEMA_VERSION: i64 = 1;

const SCHEMA_DDL: &str = "
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS files (
  path TEXT PRIMARY KEY,
  cache_order INTEGER NOT NULL,
  provider TEXT NOT NULL,
  size INTEGER NOT NULL,
  mtime_ms REAL NOT NULL,
  file_id TEXT,
  resume_offset INTEGER NOT NULL,
  guard_length INTEGER NOT NULL,
  guard_hash INTEGER NOT NULL,
  state_json TEXT NOT NULL,
  payload_encoding INTEGER NOT NULL,
  payload BLOB NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS files_cache_order ON files(cache_order);

CREATE TABLE IF NOT EXISTS sources (
  source_key TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  dir TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  volume_id TEXT,
  covered_since_ms INTEGER,
  updated_at_ms INTEGER NOT NULL
);
";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

/// Debug-build failure injection: integration tests create the named file to crash after all batch
/// row writes but before commit, proving that SQLite rolls the interrupted transaction back.
#[cfg(debug_assertions)]
fn crash_before_commit_if_armed() {
    if std::env::var("STEGO_USAGE_STORE_TEST_CRASH_BEFORE_COMMIT_FILE")
        .ok()
        .is_some_and(|path| Path::new(&path).exists())
    {
        std::process::abort();
    }
}

#[cfg(not(debug_assertions))]
fn crash_before_commit_if_armed() {}

#[derive(Debug)]
pub enum StoreError {
    Io(std::io::Error),
    Sqlite(rusqlite::Error),
    Corrupt(String),
    Incompatible(String),
    Payload(String),
}

impl std::fmt::Display for StoreError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StoreError::Io(error) => write!(f, "io error: {error}"),
            StoreError::Sqlite(error) => write!(f, "sqlite error: {error}"),
            StoreError::Corrupt(message) => write!(f, "corrupt store: {message}"),
            StoreError::Incompatible(message) => write!(f, "incompatible store: {message}"),
            StoreError::Payload(message) => write!(f, "payload error: {message}"),
        }
    }
}

impl std::error::Error for StoreError {}

impl From<rusqlite::Error> for StoreError {
    fn from(error: rusqlite::Error) -> Self {
        StoreError::Sqlite(error)
    }
}

impl From<std::io::Error> for StoreError {
    fn from(error: std::io::Error) -> Self {
        StoreError::Io(error)
    }
}

/// Windows does not rename a file while another process holds it open, and SQLite never opens
/// with delete sharing, so a concurrent read-only snapshot reader (or an antivirus scan) makes
/// the quarantine rename fail with ERROR_SHARING_VIOLATION/ERROR_ACCESS_DENIED for a few
/// milliseconds. Those readers always finish, so a briefly retried rename is correct; a
/// persistent lock (a second live daemon) still surfaces as an error instead of being papered
/// over. Rust maps the sharing violation to `ErrorKind::Uncategorized`, so the raw OS codes
/// (ERROR_ACCESS_DENIED 5, ERROR_SHARING_VIOLATION 32, ERROR_LOCK_VIOLATION 33) are matched
/// directly. POSIX renames do not fail for open files, so there every error is genuine and
/// reported immediately.
#[cfg(windows)]
fn is_transient_lock_error(error: &std::io::Error) -> bool {
    error.kind() == std::io::ErrorKind::PermissionDenied
        || matches!(error.raw_os_error(), Some(5 | 32 | 33))
}

#[cfg(not(windows))]
fn is_transient_lock_error(_error: &std::io::Error) -> bool {
    false
}

pub(crate) fn rename_with_lock_retries(from: &Path, to: &Path) -> std::io::Result<()> {
    const MAX_ATTEMPTS: u32 = 100;
    const RETRY_DELAY: std::time::Duration = std::time::Duration::from_millis(20);
    for attempt in 0..=MAX_ATTEMPTS {
        match std::fs::rename(from, to) {
            Err(error) if attempt < MAX_ATTEMPTS && is_transient_lock_error(&error) => {
                std::thread::sleep(RETRY_DELAY);
            }
            outcome => return outcome,
        }
    }
    unreachable!()
}

/// True when the failure means the database image itself cannot be read (as opposed to locking,
/// permissions, or I/O noise, which must never trigger destructive quarantine).
fn is_corruption(error: &rusqlite::Error) -> bool {
    match error {
        rusqlite::Error::SqliteFailure(code, _) => matches!(
            code.code,
            rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase
        ),
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct StoredFile {
    pub path: String,
    pub cache_order: i64,
    pub provider: String,
    pub size: f64,
    pub mtime_ms: f64,
    pub file_id: Option<String>,
    pub resume_offset: f64,
    pub guard_length: f64,
    pub guard_hash: f64,
    /// Parser state JSON in its serialized form. `null` for stateless providers and for
    /// non-resumable entries.
    pub state_json: String,
    pub usage: FileUsageData,
}

#[derive(Debug, Clone, PartialEq)]
pub struct StoredSource {
    pub source_key: String,
    pub provider: String,
    pub dir: String,
    pub ordinal: i64,
    pub volume_id: Option<String>,
    pub covered_since_ms: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct StoreMeta {
    pub schema_version: i64,
    pub legacy_import_complete: bool,
    pub legacy_import_source: Option<String>,
    pub cache_order_next: i64,
    pub persisted_scan_generation: u64,
    pub store_instance_id: String,
}

/// One file row mutation inside a batch commit. New paths are appended in cache order; replacing
/// an existing path keeps its original insertion position, mirroring JavaScript `Map.set`.
pub struct FileMutation {
    pub path: String,
    pub provider: String,
    pub size: f64,
    pub mtime_ms: f64,
    pub file_id: Option<String>,
    pub resume_offset: f64,
    pub guard_length: f64,
    pub guard_hash: f64,
    pub state_json: String,
    pub usage: FileUsageData,
}

pub struct SourceMutation {
    pub source_key: String,
    pub provider: String,
    pub dir: String,
    pub ordinal: i64,
    pub volume_id: Option<String>,
    pub covered_since_ms: Option<f64>,
}

#[derive(Default)]
pub struct MutationBatch {
    pub upserted_files: Vec<FileMutation>,
    pub deleted_files: Vec<String>,
    pub upserted_sources: Vec<SourceMutation>,
    /// Complete in-memory cache order when a scan rewrote it. Updating existing rows in place is
    /// what lets the SQLite image reproduce JavaScript `Map` reordering without deleting and
    /// reinserting payloads.
    pub cache_order: Option<Vec<String>>,
    /// Extra meta keys committed in the same transaction (for example the legacy import
    /// completion markers, which must never land without the rows they describe).
    pub meta_writes: Vec<(String, String)>,
}

pub struct UsageStore {
    conn: Connection,
    path: PathBuf,
    cache_order_next: i64,
}

impl UsageStore {
    /// Open or create the store in `state_dir`. A corrupt database image is quarantined to
    /// `<name>.corrupt-<timestamp>` once and recreated empty; locking/permission/IO failures are
    /// reported without touching the file.
    pub fn open(state_dir: &Path) -> Result<(Self, StoreMeta), StoreError> {
        let path = state_dir.join(STORE_FILE_NAME);
        match Self::open_at(&path) {
            Ok(outcome) => Ok(outcome),
            Err(error) if error.quarantinable => {
                let quarantined = state_dir.join(format!("{STORE_FILE_NAME}.corrupt-{}", now_ms()));
                // Never destroy evidence: if the rename fails the store stays put and the error
                // propagates so the caller can fall back instead of silently scanning cold.
                rename_with_lock_retries(&path, &quarantined)?;
                // WAL/SHM sidecars belong to the corrupt image; move them out of the way too.
                for suffix in ["-wal", "-shm"] {
                    let sidecar = state_dir.join(format!("{STORE_FILE_NAME}{suffix}"));
                    if sidecar.exists() {
                        let _ = rename_with_lock_retries(
                            &sidecar,
                            &state_dir
                                .join(format!("{STORE_FILE_NAME}{suffix}.corrupt-{}", now_ms())),
                        );
                    }
                }
                Self::open_at(&path).map_err(|error| error.inner)
            }
            Err(error) => Err(error.inner),
        }
    }

    fn open_at(path: &Path) -> Result<(Self, StoreMeta), OpenError> {
        let existed = path.exists();
        let conn = match Connection::open(path) {
            Ok(conn) => conn,
            Err(error) => {
                return Err(OpenError::new(error, existed));
            }
        };
        if let Err(error) = conn.execute_batch(
            "PRAGMA journal_mode=WAL;
             PRAGMA synchronous=NORMAL;
             PRAGMA foreign_keys=ON;
             PRAGMA busy_timeout=5000;",
        ) {
            return Err(OpenError::new(error, existed));
        }
        // quick_check scans the whole database image once at open so corruption is detected
        // before any cache row is trusted. The scan cache is small enough that this is cheap
        // compared to a cold reparse of the transcript corpus it protects.
        let healthy = (|| -> Result<bool, rusqlite::Error> {
            let mut statement = conn.prepare("PRAGMA quick_check")?;
            let rows: Vec<String> = statement
                .query_map([], |row| row.get::<_, String>(0))?
                .collect::<Result<_, _>>()?;
            Ok(rows.len() == 1 && rows[0] == "ok")
        })();
        match healthy {
            Ok(true) => {}
            Ok(false) => {
                return Err(OpenError::corrupt(
                    "quick_check reported corruption".to_owned(),
                    existed,
                ));
            }
            Err(error) => {
                return Err(OpenError::new(error, existed));
            }
        }

        if let Err(error) = conn.execute_batch(SCHEMA_DDL) {
            return Err(OpenError::new(error, existed));
        }

        let meta_result = Self::read_meta(&conn);
        let meta = match meta_result {
            Ok(meta) => meta,
            Err(error) => return Err(OpenError::new(error, existed)),
        };
        let mut meta = match meta {
            Some(meta) => meta,
            None => {
                let instance_id = format!("{}-{}", std::process::id(), now_ms());
                let initial: &[(&str, &str)] = &[
                    ("schema_version", "1"),
                    ("cache_order_next", "0"),
                    ("persisted_scan_generation", "0"),
                    ("store_instance_id", instance_id.as_str()),
                ];
                let write_result = (|| -> Result<(), rusqlite::Error> {
                    let mut statement =
                        conn.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?1, ?2)")?;
                    for (key, value) in initial {
                        statement.execute(params![key, value])?;
                    }
                    Ok(())
                })();
                if let Err(error) = write_result {
                    return Err(OpenError::new(error, existed));
                }
                match Self::read_meta(&conn) {
                    Ok(Some(meta)) => meta,
                    Ok(None) => {
                        return Err(OpenError::corrupt(
                            "meta initialization did not persist".to_owned(),
                            existed,
                        ));
                    }
                    Err(error) => return Err(OpenError::new(error, existed)),
                }
            }
        };

        if meta.schema_version != STORE_SCHEMA_VERSION {
            return Err(OpenError {
                inner: StoreError::Incompatible(format!(
                    "store schema version {} is not supported by this daemon (expected {STORE_SCHEMA_VERSION})",
                    meta.schema_version
                )),
                quarantinable: false,
            });
        }
        // A store created by an older binary never ran the importer; absence of the key means the
        // import is still pending. Everything else uses defaults written at creation.
        meta.legacy_import_complete = meta_read_raw(&conn, "legacy_import_complete")
            .ok()
            .flatten()
            .is_some_and(|value| value == "1");

        let store = UsageStore {
            cache_order_next: meta.cache_order_next,
            conn,
            path: path.to_path_buf(),
        };
        Ok((store, meta))
    }

    fn read_meta(conn: &Connection) -> Result<Option<StoreMeta>, rusqlite::Error> {
        let get = |key: &str| meta_read_raw(conn, key);
        let schema_version = match get("schema_version")? {
            Some(value) => value,
            None => return Ok(None),
        };
        Ok(Some(StoreMeta {
            schema_version: schema_version.parse().unwrap_or(-1),
            legacy_import_complete: get("legacy_import_complete")?
                .is_some_and(|value| value == "1"),
            legacy_import_source: get("legacy_import_source")?,
            cache_order_next: get("cache_order_next")?
                .and_then(|value| value.parse().ok())
                .unwrap_or(0),
            persisted_scan_generation: get("persisted_scan_generation")?
                .and_then(|value| value.parse().ok())
                .unwrap_or(0),
            store_instance_id: get("store_instance_id")?.unwrap_or_default(),
        }))
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn cache_order_next(&self) -> i64 {
        self.cache_order_next
    }

    pub fn persisted_scan_generation(&self) -> Result<u64, StoreError> {
        Ok(meta_read_raw(&self.conn, "persisted_scan_generation")?
            .and_then(|value| value.parse().ok())
            .unwrap_or(0))
    }

    /// True when the legacy JSON import already ran (successfully or with nothing to import).
    pub fn legacy_import_complete(&self) -> Result<bool, StoreError> {
        Ok(meta_read_raw(&self.conn, "legacy_import_complete")?.is_some_and(|value| value == "1"))
    }

    /// Apply a mutation batch in a single transaction together with the scan generation that
    /// vouches for it. `scan_generation` is the in-memory generation after the mutations; it
    /// becomes the persisted generation only when every row write in the batch succeeds.
    pub fn commit_batch(
        &mut self,
        batch: &MutationBatch,
        scan_generation: u64,
    ) -> Result<(), StoreError> {
        let now = now_ms() as i64;
        let tx = self.conn.transaction()?;
        {
            let mut upsert_file = tx.prepare(
                "INSERT INTO files (
                   path, cache_order, provider, size, mtime_ms, file_id,
                   resume_offset, guard_length, guard_hash, state_json,
                   payload_encoding, payload, updated_at_ms
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                 ON CONFLICT(path) DO UPDATE SET
                   provider = excluded.provider,
                   size = excluded.size,
                   mtime_ms = excluded.mtime_ms,
                   file_id = excluded.file_id,
                   resume_offset = excluded.resume_offset,
                   guard_length = excluded.guard_length,
                   guard_hash = excluded.guard_hash,
                   state_json = excluded.state_json,
                   payload_encoding = excluded.payload_encoding,
                   payload = excluded.payload,
                   updated_at_ms = excluded.updated_at_ms",
            )?;
            let mut cache_order_query =
                tx.prepare("SELECT cache_order FROM files WHERE path = ?1")?;
            let mut delete_file = tx.prepare("DELETE FROM files WHERE path = ?1")?;
            let mut upsert_source = tx.prepare(
                "INSERT INTO sources (
                   source_key, provider, dir, ordinal, volume_id, covered_since_ms, updated_at_ms
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(source_key) DO UPDATE SET
                   provider = excluded.provider,
                   dir = excluded.dir,
                   ordinal = excluded.ordinal,
                   volume_id = excluded.volume_id,
                   covered_since_ms = excluded.covered_since_ms,
                   updated_at_ms = excluded.updated_at_ms",
            )?;

            for file in &batch.upserted_files {
                // JavaScript `Map.set` keeps the original insertion position on replace; the
                // cache_order column is only assigned the first time a path enters the cache.
                let existing_order: Option<i64> = cache_order_query
                    .query_row(params![file.path], |row| row.get(0))
                    .optional()?;
                let cache_order = match existing_order {
                    Some(order) => order,
                    None => {
                        let order = self.cache_order_next;
                        self.cache_order_next += 1;
                        order
                    }
                };
                let (payload_encoding, payload) = encode_payload(&file.usage);
                upsert_file.execute(params![
                    file.path,
                    cache_order,
                    file.provider,
                    file.size,
                    file.mtime_ms,
                    file.file_id,
                    file.resume_offset,
                    file.guard_length,
                    file.guard_hash,
                    file.state_json,
                    payload_encoding as i64,
                    payload,
                    now,
                ])?;
            }
            for path in &batch.deleted_files {
                delete_file.execute(params![path])?;
            }
            for source in &batch.upserted_sources {
                upsert_source.execute(params![
                    source.source_key,
                    source.provider,
                    source.dir,
                    source.ordinal,
                    source.volume_id,
                    source.covered_since_ms,
                    now,
                ])?;
            }
            for (key, value) in &batch.meta_writes {
                write_meta(&tx, key, value)?;
            }
            if let Some(order) = &batch.cache_order {
                let mut update_order =
                    tx.prepare("UPDATE files SET cache_order = ?2 WHERE path = ?1")?;
                let mut position = 0i64;
                for path in order {
                    update_order.execute(params![path, position])?;
                    position += 1;
                }
                self.cache_order_next = position;
            }
            write_meta(&tx, "cache_order_next", &self.cache_order_next.to_string())?;
            write_meta(
                &tx,
                "persisted_scan_generation",
                &scan_generation.to_string(),
            )?;
        }
        crash_before_commit_if_armed();
        tx.commit()?;
        Ok(())
    }

    /// Persist the current generation without any row mutations. Used by `usageFlush` when the
    /// in-memory state is already fully durable in rows but the generation marker trails.
    pub fn persist_generation(&mut self, scan_generation: u64) -> Result<(), StoreError> {
        write_meta(
            &self.conn,
            "persisted_scan_generation",
            &scan_generation.to_string(),
        )?;
        Ok(())
    }

    /// All file rows in cache order with decoded payloads. This is the snapshot the TypeScript
    /// degraded-mode fallback and the parity oracle read; it is not a hot path.
    pub fn read_all_files(&self) -> Result<Vec<StoredFile>, StoreError> {
        let mut statement = self.conn.prepare(
            "SELECT path, cache_order, provider, size, mtime_ms, file_id,
                    resume_offset, guard_length, guard_hash, state_json,
                    payload_encoding, payload
             FROM files ORDER BY cache_order ASC",
        )?;
        let rows = statement
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, f64>(3)?,
                    row.get::<_, f64>(4)?,
                    row.get::<_, Option<String>>(5)?,
                    row.get::<_, f64>(6)?,
                    row.get::<_, f64>(7)?,
                    row.get::<_, f64>(8)?,
                    row.get::<_, String>(9)?,
                    row.get::<_, i64>(10)?,
                    row.get::<_, Vec<u8>>(11)?,
                ))
            })?
            .collect::<Result<Vec<_>, _>>()?;
        let mut files = Vec::with_capacity(rows.len());
        for row in rows {
            let encoding = u8::try_from(row.10)
                .map_err(|_| StoreError::Payload(format!("bad payload encoding {}", row.10)))?;
            let usage = decode_payload(encoding, &row.11).map_err(StoreError::Payload)?;
            files.push(StoredFile {
                path: row.0,
                cache_order: row.1,
                provider: row.2,
                size: row.3,
                mtime_ms: row.4,
                file_id: row.5,
                resume_offset: row.6,
                guard_length: row.7,
                guard_hash: row.8,
                state_json: row.9,
                usage,
            });
        }
        Ok(files)
    }

    pub fn read_all_sources(&self) -> Result<Vec<StoredSource>, StoreError> {
        let mut statement = self.conn.prepare(
            "SELECT source_key, provider, dir, ordinal, volume_id, covered_since_ms
             FROM sources ORDER BY ordinal ASC, source_key ASC",
        )?;
        let rows = statement
            .query_map([], |row| {
                Ok(StoredSource {
                    source_key: row.get::<_, String>(0)?,
                    provider: row.get::<_, String>(1)?,
                    dir: row.get::<_, String>(2)?,
                    ordinal: row.get::<_, i64>(3)?,
                    volume_id: row.get::<_, Option<String>>(4)?,
                    covered_since_ms: row.get::<_, Option<f64>>(5)?,
                })
            })?
            .collect::<Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn file_count(&self) -> Result<i64, StoreError> {
        Ok(self
            .conn
            .query_row("SELECT COUNT(*) FROM files", [], |row| row.get(0))?)
    }
}

fn meta_read_raw(conn: &Connection, key: &str) -> Result<Option<String>, rusqlite::Error> {
    conn.query_row(
        "SELECT value FROM meta WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .optional()
}

fn write_meta(conn: &Connection, key: &str, value: &str) -> Result<(), rusqlite::Error> {
    conn.execute(
        "INSERT INTO meta (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

struct OpenError {
    inner: StoreError,
    quarantinable: bool,
}

impl OpenError {
    fn new(error: rusqlite::Error, file_preexisted: bool) -> Self {
        // A freshly created empty file cannot be corrupt; only pre-existing images are
        // quarantined. Corruption of a brand-new file means the disk is lying and must surface.
        let quarantinable = file_preexisted && is_corruption(&error);
        OpenError {
            inner: StoreError::Sqlite(error),
            quarantinable,
        }
    }

    fn corrupt(message: String, file_preexisted: bool) -> Self {
        OpenError {
            inner: StoreError::Corrupt(message),
            quarantinable: file_preexisted,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::usage_payload::PayloadRecord;
    use transcript_scan::UsageSpeed;

    fn test_dir(name: &str) -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system time after epoch")
            .as_nanos();
        let directory = std::env::temp_dir().join(format!(
            "stego-usage-store-test-{name}-{}-{nonce}",
            std::process::id()
        ));
        std::fs::create_dir_all(&directory).expect("create test directory");
        directory
    }

    fn sample_mutation(path: &str) -> FileMutation {
        FileMutation {
            path: path.to_owned(),
            provider: "claude".to_owned(),
            size: 1234.0,
            mtime_ms: 1_730_000_000_000.0,
            file_id: Some("1:2".to_owned()),
            resume_offset: 1200.0,
            guard_length: 64.0,
            guard_hash: 42.0,
            state_json: "null".to_owned(),
            usage: FileUsageData {
                committed_records: vec![PayloadRecord {
                    timestamp_ms: 1_730_000_000_000.0,
                    model: "claude-sonnet-4-6".to_owned(),
                    rate_model: None,
                    session_id: "s".to_owned(),
                    uncached_input_tokens: 1.0,
                    cached_input_tokens: 2.0,
                    cache_creation_tokens: 3.0,
                    output_tokens: 4.0,
                    reasoning_tokens: 0.0,
                    cache_creation1h_tokens: None,
                    reported_cost_usd: None,
                    speed: UsageSpeed::Standard,
                    model_calls: None,
                    unresolved_service_tier_turn_id: None,
                    dedupe_key: Some("k".to_owned()),
                }],
                tail_records: Vec::new(),
                malformed_records: vec![1_730_000_000_111.0],
            },
        }
    }

    #[test]
    fn open_creates_schema_and_meta() {
        let directory = test_dir("open");
        let (store, meta) = UsageStore::open(&directory).expect("store opens");
        assert_eq!(meta.schema_version, 1);
        assert_eq!(meta.persisted_scan_generation, 0);
        assert!(!meta.legacy_import_complete);
        assert!(!meta.store_instance_id.is_empty());
        assert_eq!(store.file_count().expect("count"), 0);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn commit_batch_round_trips_files_in_cache_order() {
        let directory = test_dir("roundtrip");
        let (mut store, _) = UsageStore::open(&directory).expect("store opens");
        let batch = MutationBatch {
            upserted_files: vec![
                sample_mutation("/z-first.jsonl"),
                sample_mutation("/a-second.jsonl"),
            ],
            deleted_files: Vec::new(),
            upserted_sources: vec![SourceMutation {
                source_key: "claude\0/dir".to_owned(),
                provider: "claude".to_owned(),
                dir: "/dir".to_owned(),
                ordinal: 0,
                volume_id: Some("vol".to_owned()),
                covered_since_ms: Some(100.0),
            }],
            ..MutationBatch::default()
        };
        store.commit_batch(&batch, 7).expect("commit");
        let files = store.read_all_files().expect("read files");
        assert_eq!(files.len(), 2);
        // Insertion order, not alphabetical order.
        assert_eq!(files[0].path, "/z-first.jsonl");
        assert_eq!(files[1].path, "/a-second.jsonl");
        assert_eq!(files[0].cache_order, 0);
        assert_eq!(files[1].cache_order, 1);
        assert_eq!(files[0].usage.committed_records.len(), 1);
        assert_eq!(files[0].usage.malformed_records, vec![1_730_000_000_111.0]);
        assert_eq!(store.persisted_scan_generation().expect("generation"), 7);

        let sources = store.read_all_sources().expect("read sources");
        assert_eq!(sources.len(), 1);
        assert_eq!(sources[0].covered_since_ms, Some(100.0));

        // Replace keeps the original insertion position.
        let replace = MutationBatch {
            upserted_files: vec![sample_mutation("/z-first.jsonl")],
            ..MutationBatch::default()
        };
        store.commit_batch(&replace, 8).expect("replace commit");
        let files = store.read_all_files().expect("read files after replace");
        assert_eq!(files[0].path, "/z-first.jsonl");
        assert_eq!(files[0].cache_order, 0);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn delete_removes_rows() {
        let directory = test_dir("delete");
        let (mut store, _) = UsageStore::open(&directory).expect("store opens");
        let batch = MutationBatch {
            upserted_files: vec![sample_mutation("/x.jsonl")],
            ..MutationBatch::default()
        };
        store.commit_batch(&batch, 1).expect("commit");
        let delete = MutationBatch {
            deleted_files: vec!["/x.jsonl".to_owned()],
            ..MutationBatch::default()
        };
        store.commit_batch(&delete, 2).expect("delete commit");
        assert_eq!(store.file_count().expect("count"), 0);
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn corrupt_database_image_is_quarantined_and_rebuilt() {
        let directory = test_dir("corrupt");
        let path = directory.join(STORE_FILE_NAME);
        std::fs::write(&path, b"this is definitely not a sqlite database image")
            .expect("write garbage");
        let (store, _) = UsageStore::open(&directory).expect("store rebuilds");
        assert_eq!(store.file_count().expect("count"), 0);
        let quarantined = std::fs::read_dir(&directory)
            .expect("read directory")
            .filter_map(|entry| entry.ok())
            .any(|entry| entry.file_name().to_string_lossy().contains(".corrupt-"));
        assert!(quarantined, "corrupt image must be moved aside");
        let _ = std::fs::remove_dir_all(directory);
    }

    #[test]
    fn reopening_preserves_cache_order_counter() {
        let directory = test_dir("reopen");
        {
            let (mut store, _) = UsageStore::open(&directory).expect("store opens");
            let batch = MutationBatch {
                upserted_files: vec![sample_mutation("/a.jsonl"), sample_mutation("/b.jsonl")],
                ..MutationBatch::default()
            };
            store.commit_batch(&batch, 3).expect("commit");
        }
        let (mut store, meta) = UsageStore::open(&directory).expect("store reopens");
        assert_eq!(meta.cache_order_next, 2);
        assert_eq!(meta.persisted_scan_generation, 3);
        let batch = MutationBatch {
            upserted_files: vec![sample_mutation("/c.jsonl")],
            ..MutationBatch::default()
        };
        store.commit_batch(&batch, 4).expect("commit");
        let files = store.read_all_files().expect("read files");
        assert_eq!(files[2].cache_order, 2);
        let _ = std::fs::remove_dir_all(directory);
    }

    /// SQLite opens database files without delete sharing, so on Windows any live connection —
    /// including a read-only snapshot in another process — blocks the quarantine rename outright.
    /// The retry helper must ride out a lock that is released shortly after the first attempt.
    #[cfg(windows)]
    #[test]
    fn rename_with_lock_retries_rides_out_a_held_sqlite_connection() {
        let directory = test_dir("rename-lock");
        let path = directory.join(STORE_FILE_NAME);
        let quarantined = directory.join("quarantined.sqlite");
        let connection = Connection::open(&path).expect("open lock-holder connection");
        connection
            .execute_batch("CREATE TABLE rows (key TEXT); INSERT INTO rows VALUES ('x');")
            .expect("write lock-holder row");

        // The premise of the production fix: an unlocked rename is impossible while the
        // connection lives, and the failure is the raw sharing violation the helper matches.
        let blocked = std::fs::rename(&path, &quarantined).expect_err("locked rename must fail");
        assert!(
            is_transient_lock_error(&blocked),
            "locked rename error must be classified transient, got {blocked:?}"
        );

        let rename_thread = std::thread::spawn({
            let path = path.clone();
            let quarantined = quarantined.clone();
            move || rename_with_lock_retries(&path, &quarantined)
        });
        // Give the retry loop time to fail its first attempts before the release; the loop
        // waits two orders of magnitude longer than this window.
        std::thread::sleep(std::time::Duration::from_millis(200));
        drop(connection);
        rename_thread
            .join()
            .expect("rename thread panics")
            .expect("rename succeeds once the lock is released");
        assert!(quarantined.exists());
        assert!(!path.exists());
        let _ = std::fs::remove_dir_all(directory);
    }
}
