//! Test/parity utility for the usage scan-cache store. Not part of the production wire surface.
//!
//! usage: usage_cache_oracle import <state-dir> <legacy-dir>
//!        usage_cache_oracle dump <state-dir>
//!
//! `import` opens the store and runs the legacy importer, printing the outcome as JSON.
//! `dump` prints the full logical store content as JSON in cache order, with records shaped like
//! the TypeScript `UsageRecord` objects so a harness can compare them against `decodeScanCache`.

use std::path::PathBuf;

use serde_json::{Value, json};
use stego_pool_core::legacy_import::import_legacy_cache;
use stego_pool_core::usage_payload::{PayloadRecord, js_number_value};
use stego_pool_core::usage_store::UsageStore;
use transcript_scan::UsageSpeed;

fn record_json(record: &PayloadRecord, provider: &str) -> Value {
    let mut object = serde_json::Map::new();
    object.insert("provider".to_owned(), json!(provider));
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

fn dump(state_dir: &str) -> Result<(), String> {
    let (store, meta) = UsageStore::open(&PathBuf::from(state_dir))
        .map_err(|error| format!("open failed: {error}"))?;
    let files = store
        .read_all_files()
        .map_err(|error| format!("read files failed: {error}"))?;
    let mut files_json = Vec::new();
    for file in &files {
        let state: Value = serde_json::from_str(&file.state_json).unwrap_or(Value::Null);
        let mut position = serde_json::Map::new();
        if let Some(file_id) = &file.file_id {
            position.insert("fileId".to_owned(), json!(file_id));
        }
        position.insert(
            "resumeOffset".to_owned(),
            js_number_value(file.resume_offset),
        );
        position.insert("guardLength".to_owned(), js_number_value(file.guard_length));
        position.insert("guardHash".to_owned(), js_number_value(file.guard_hash));
        position.insert("state".to_owned(), state);
        files_json.push(json!({
            "path": file.path,
            "size": js_number_value(file.size),
            "mtimeMs": js_number_value(file.mtime_ms),
            "provider": file.provider,
            "records": file.usage.committed_records.iter().map(|r| record_json(r, &file.provider)).collect::<Vec<_>>(),
            "tailRecords": file.usage.tail_records.iter().map(|r| record_json(r, &file.provider)).collect::<Vec<_>>(),
            "malformedRecords": file.usage.malformed_records.iter().map(|ts| js_number_value(*ts)).collect::<Vec<_>>(),
            "position": Value::Object(position),
        }));
    }
    let sources = store
        .read_all_sources()
        .map_err(|error| format!("read sources failed: {error}"))?;
    let mut sources_json = serde_json::Map::new();
    let mut coverage_json = serde_json::Map::new();
    for source in &sources {
        let mut row = serde_json::Map::new();
        row.insert("dir".to_owned(), json!(source.dir));
        if let Some(volume) = &source.volume_id {
            row.insert("volumeId".to_owned(), json!(volume));
        }
        sources_json.insert(source.source_key.clone(), Value::Object(row));
        if let Some(since) = source.covered_since_ms {
            coverage_json.insert(source.source_key.clone(), js_number_value(since));
        }
    }
    let document = json!({
        "files": files_json,
        "sources": Value::Object(sources_json),
        "coveredSince": Value::Object(coverage_json),
        "persistedScanGeneration": store.persisted_scan_generation().map_err(|e| e.to_string())?,
        "legacyImportComplete": meta.legacy_import_complete,
        "legacyImportSource": meta.legacy_import_source,
    });
    println!(
        "{}",
        serde_json::to_string(&document).map_err(|error| error.to_string())?
    );
    Ok(())
}

fn import(state_dir: &str, legacy_dir: &str) -> Result<(), String> {
    let state_path = PathBuf::from(state_dir);
    let (mut store, meta) =
        UsageStore::open(&state_path).map_err(|error| format!("open failed: {error}"))?;
    let generation = meta.persisted_scan_generation + 1;
    let outcome = import_legacy_cache(&mut store, &PathBuf::from(legacy_dir), generation)
        .map_err(|error| format!("import failed: {error}"))?;
    println!(
        "{}",
        serde_json::to_string(&json!({
            "imported": outcome.imported,
            "sourceFile": outcome.source_file,
            "importedFiles": outcome.imported_files,
            "importedSources": outcome.imported_sources,
            "scanGeneration": outcome.scan_generation,
        }))
        .map_err(|error| error.to_string())?
    );
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let result = match args.get(1).map(String::as_str) {
        Some("import") if args.len() == 4 => import(&args[2], &args[3]),
        Some("dump") if args.len() == 3 => dump(&args[2]),
        _ => {
            eprintln!(
                "usage: usage_cache_oracle import <state-dir> <legacy-dir> | dump <state-dir>"
            );
            std::process::exit(2);
        }
    };
    if let Err(error) = result {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
