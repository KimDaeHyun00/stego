use std::path::Path;

use transcript_scan::{
    scan_file_incremental, try_read_transcript_records, Provider, ResumePosition,
};

fn usage(program: &str) -> ! {
    eprintln!(
        "usage: {program} <transcript.jsonl> --provider claude|codex|grok|pi|muse [--resume <position.json>]"
    );
    std::process::exit(2);
}

fn main() {
    let args = std::env::args().collect::<Vec<_>>();
    let program = args
        .first()
        .cloned()
        .unwrap_or_else(|| "scan-oracle".into());
    if args.len() != 4 && args.len() != 6 {
        usage(&program);
    }
    let path = args.get(1).unwrap();
    if args.get(2).map(String::as_str) != Some("--provider") {
        usage(&program);
    }
    let Some(provider) = Provider::parse(args.get(3).unwrap()) else {
        usage(&program);
    };
    let resume = if args.len() == 6 {
        if args.get(4).map(String::as_str) != Some("--resume") {
            usage(&program);
        }
        let text = std::fs::read_to_string(args.get(5).unwrap()).unwrap_or_else(|error| {
            eprintln!("failed to read resume position: {error}");
            std::process::exit(1);
        });
        Some(
            serde_json::from_str::<ResumePosition>(&text).unwrap_or_else(|error| {
                eprintln!("invalid resume position JSON: {error}");
                std::process::exit(1);
            }),
        )
    } else {
        None
    };

    let result = match resume.as_ref() {
        Some(position) => scan_file_incremental(Path::new(path), provider, position),
        None => try_read_transcript_records(path, provider).map_err(Into::into),
    };
    let result = result.unwrap_or_else(|error| {
        eprintln!("failed to scan transcript: {error}");
        std::process::exit(1);
    });
    match serde_json::to_string(&result) {
        Ok(json) => println!("{json}"),
        Err(error) => {
            eprintln!("failed to encode scan result: {error}");
            std::process::exit(1);
        }
    }
}
