use std::path::Path;

use transcript_scan::{scan_conformance_file, Provider};

fn usage(program: &str) -> ! {
    eprintln!("usage: {program} <fixture.jsonl> --provider claude|codex");
    std::process::exit(2);
}

fn main() {
    let mut args = std::env::args().collect::<Vec<_>>();
    let program = args
        .first()
        .cloned()
        .unwrap_or_else(|| "transcript-scan".into());
    args.remove(0);
    if args.len() != 3 || args[1] != "--provider" {
        usage(&program);
    }
    let path = args.remove(0);
    let provider = match args[1].as_str() {
        "claude" => Provider::Claude,
        "codex" => Provider::Codex,
        _ => usage(&program),
    };

    // Corpus-style labels are stable across machines when the input is below a fixtures/<provider>
    // directory. Other paths are printed as supplied, with Windows separators normalized.
    let normalized = path.replace('\\', "/");
    let marker = format!("fixtures/{}/", provider.as_str());
    let label = normalized
        .find(&marker)
        .map(|index| normalized[index..].to_owned())
        .unwrap_or(normalized);

    let Some(document) = scan_conformance_file(Path::new(&path), provider, label) else {
        eprintln!("failed to scan transcript: {path}");
        std::process::exit(1);
    };
    match serde_json::to_string_pretty(&document) {
        Ok(json) => println!("{json}"),
        Err(error) => {
            eprintln!("failed to encode scan result: {error}");
            std::process::exit(1);
        }
    }
}
