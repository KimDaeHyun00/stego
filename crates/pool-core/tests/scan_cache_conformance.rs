//! Parity gate for the production scan-cache wire projection.
//!
//! The transcript-scan corpus freezes exact parser output. This proves that the daemon's
//! compact committed+tail projection decodes back to those exact records for every fixture;
//! otherwise UsageService would ingest a different cache depending on response mode.

use std::path::{Path, PathBuf};

use serde_json::{Map, Value, json};
use stego_pool_core::scan::{ScanOptions, ScanResponseMode, scan_path};
use transcript_scan::Provider;

fn corpus_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../transcript-corpus")
        .canonicalize()
        .expect("transcript corpus exists")
}

fn decode_rows(rows: &Value, models: &[String], sessions: &[String], provider: &str) -> Vec<Value> {
    rows.as_array()
        .expect("rows are an array")
        .iter()
        .map(|row| {
            let row = row.as_array().expect("row is an array");
            assert!(row.len() >= 12, "compact row is too short");
            let number = |index: usize| row[index].as_i64().expect("numeric row field");
            let speed = match number(10) {
                0 => "standard",
                1 => "fast",
                2 => "ultrafast",
                other => panic!("unknown speed index {other}"),
            };
            let flags = number(11);
            assert!(
                (0..=15).contains(&flags),
                "unknown optional row flags {flags}"
            );
            let mut cursor = 12;
            let mut object = Map::new();
            object.insert("provider".into(), json!(provider));
            object.insert("timestampMs".into(), row[0].clone());
            object.insert("model".into(), json!(models[number(1) as usize]));
            if flags & 1 != 0 {
                let index = row[cursor].as_u64().expect("rate model index") as usize;
                cursor += 1;
                object.insert("rateModel".into(), json!(models[index]));
            }
            object.insert("sessionId".into(), json!(sessions[number(2) as usize]));
            object.insert(
                "totals".into(),
                json!({
                    "uncachedInputTokens": row[3],
                    "cachedInputTokens": row[4],
                    "cacheCreationTokens": row[5],
                    "outputTokens": row[6],
                    "reasoningTokens": row[7],
                }),
            );
            if flags & 2 != 0 {
                object.insert("cacheCreation1hTokens".into(), row[cursor].clone());
                cursor += 1;
            }
            object.insert("reportedCostUsd".into(), row[9].clone());
            object.insert("speed".into(), json!(speed));
            if flags & 4 != 0 {
                object.insert("modelCalls".into(), row[cursor].clone());
                cursor += 1;
            }
            if flags & 8 != 0 {
                object.insert("unresolvedServiceTierTurnId".into(), row[cursor].clone());
                cursor += 1;
            }
            object.insert("dedupeKey".into(), row[8].clone());
            assert_eq!(cursor, row.len(), "compact row has trailing values");
            Value::Object(object)
        })
        .collect()
}

fn check_fixture(expected_path: &Path) {
    let expected: Value = serde_json::from_str(
        &std::fs::read_to_string(expected_path).expect("expected fixture reads"),
    )
    .expect("expected fixture parses");
    let input = corpus_root().join(expected["fixture"].as_str().expect("fixture path"));
    let provider_name = expected["provider"].as_str().expect("provider");
    let provider = Provider::parse(provider_name)
        .unwrap_or_else(|| panic!("unsupported corpus provider {provider_name}"));
    let scan = scan_path(
        &input.to_string_lossy(),
        provider,
        ScanOptions {
            response_mode: ScanResponseMode::ScanCache,
            include_scan_cache: false,
        },
    )
    .unwrap_or_else(|error| panic!("scan failed for {}: {error}", input.display()));
    let scan_json = serde_json::to_value(&scan).expect("scan serializes");
    let projection = scan_json
        .get("scanCacheProjection")
        .expect("scan-cache projection is present");
    let models: Vec<String> = serde_json::from_value(projection["models"].clone()).unwrap();
    let sessions: Vec<String> = serde_json::from_value(projection["sessions"].clone()).unwrap();
    let committed = decode_rows(
        &projection["committedRecords"],
        &models,
        &sessions,
        provider_name,
    );
    let tail = decode_rows(
        &projection["tailRecords"],
        &models,
        &sessions,
        provider_name,
    );

    assert_eq!(
        Value::Array(committed),
        expected["scanCacheCommittedRecords"],
        "committed projection mismatch in {}",
        expected_path.display()
    );
    assert_eq!(
        Value::Array(tail),
        expected["tailRecords"],
        "tail projection mismatch in {}",
        expected_path.display()
    );
    assert_eq!(scan_json["malformedRecords"], expected["malformedRecords"]);
    assert_eq!(scan_json["position"], expected["position"]);
    assert_eq!(scan_json["inputBytes"], expected["inputBytes"]);
    assert_eq!(
        scan_json["scanCacheCommittedRecordCount"].as_u64().unwrap() as usize,
        expected["scanCacheCommittedRecords"]
            .as_array()
            .unwrap()
            .len()
    );
    assert!(scan_json.get("records").is_none());
    assert!(scan_json.get("tailRecords").is_none());
}

#[test]
fn scan_cache_projection_matches_every_golden_fixture() {
    let mut checked = 0usize;
    for provider in ["claude", "codex", "grok", "pi", "muse"] {
        let mut paths = std::fs::read_dir(corpus_root().join("expected").join(provider))
            .expect("expected corpus directory reads")
            .map(|entry| entry.expect("corpus entry").path())
            .collect::<Vec<_>>();
        paths.sort();
        for path in paths {
            check_fixture(&path);
            checked += 1;
        }
    }
    assert!(
        checked >= 30,
        "the conformance corpus must include at least the original 30 fixtures"
    );
    eprintln!("scan-cache projection parity checked {checked} fixtures");
}
