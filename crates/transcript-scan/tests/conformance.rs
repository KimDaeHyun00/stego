use std::path::{Path, PathBuf};

use serde_json::Value;
use transcript_scan::{scan_conformance_file, Provider};

fn corpus_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../transcript-corpus")
}

fn diff_value(path: &str, expected: &Value, actual: &Value, out: &mut Vec<String>) {
    match (expected, actual) {
        (Value::Object(expected), Value::Object(actual)) => {
            for (key, expected_value) in expected {
                let child_path = format!("{path}.{key}");
                match actual.get(key) {
                    None => out.push(format!("{child_path}: missing in actual")),
                    Some(actual_value) => {
                        diff_value(&child_path, expected_value, actual_value, out)
                    }
                }
            }
            for key in actual.keys() {
                if !expected.contains_key(key) {
                    out.push(format!("{path}.{key}: unexpected in actual"));
                }
            }
        }
        (Value::Array(expected), Value::Array(actual)) => {
            if expected.len() != actual.len() {
                out.push(format!(
                    "{path}: array length expected {}, actual {}",
                    expected.len(),
                    actual.len()
                ));
            }
            for (index, (expected_value, actual_value)) in expected.iter().zip(actual).enumerate() {
                diff_value(
                    &format!("{path}[{index}]"),
                    expected_value,
                    actual_value,
                    out,
                );
            }
        }
        _ => {
            if expected != actual {
                out.push(format!("{path}: expected {expected}, actual {actual}"));
            }
        }
    }
}

#[test]
fn corpus_fixtures_match_golden_outputs() {
    let root = corpus_root();
    let mut failures = Vec::new();
    let mut total = 0usize;

    for provider in [Provider::Claude, Provider::Codex] {
        let provider_name = provider.as_str();
        let fixture_dir = root.join("fixtures").join(provider_name);
        let expected_dir = root.join("expected").join(provider_name);
        let mut names = std::fs::read_dir(&fixture_dir)
            .expect("corpus fixture directory must exist")
            .map(|entry| entry.expect("readable directory entry").file_name())
            .collect::<Vec<_>>();
        names.sort();

        for name in names {
            let name = name.to_string_lossy().into_owned();
            if !name.ends_with(".jsonl") {
                continue;
            }
            total += 1;
            let fixture_path = fixture_dir.join(&name);
            let expected_name = name.replace(".jsonl", ".expected.json");
            let expected_path = expected_dir.join(&expected_name);
            let label = format!("fixtures/{provider_name}/{name}");
            let expected_text = std::fs::read_to_string(&expected_path)
                .unwrap_or_else(|error| panic!("failed to read {expected_path:?}: {error}"));
            let expected: Value = serde_json::from_str(&expected_text)
                .unwrap_or_else(|error| panic!("invalid golden JSON {expected_path:?}: {error}"));
            let actual = scan_conformance_file(&fixture_path, provider, label.clone())
                .map(|document| serde_json::to_value(document).expect("document serializes"));
            match actual {
                None => {
                    eprintln!("FAIL {label}: scanner returned None");
                    failures.push(format!("{label}: scanner returned None"));
                }
                Some(actual) if actual == expected => {
                    eprintln!("PASS {label}");
                }
                Some(actual) => {
                    let mut diffs = Vec::new();
                    diff_value("$", &expected, &actual, &mut diffs);
                    let shown = diffs
                        .iter()
                        .take(12)
                        .cloned()
                        .collect::<Vec<_>>()
                        .join("\n  ");
                    eprintln!("FAIL {label}:\n  {shown}");
                    failures.push(format!(
                        "{label}: {} differences\n  {shown}{}",
                        diffs.len(),
                        if diffs.len() > 12 { "\n  ..." } else { "" }
                    ));
                }
            }
        }
    }

    assert!(
        failures.is_empty(),
        "{} of {total} corpus fixtures failed:\n{}",
        failures.len(),
        failures.join("\n")
    );
    eprintln!("PASS all {total} corpus fixtures");
}
