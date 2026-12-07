use std::hint::black_box;
use std::path::PathBuf;
use std::time::Instant;

use transcript_scan::{read_transcript_records, Provider};

fn usage() -> ! {
    eprintln!("usage: bench_scan <directory> --provider claude|codex [repetitions] [threads]");
    std::process::exit(2);
}

#[derive(Default, Clone, Copy)]
struct Totals {
    records: usize,
    tail_records: usize,
    malformed_records: usize,
    resume_checksum: u64,
}

fn main() {
    let args = std::env::args().skip(1).collect::<Vec<_>>();
    if args.len() < 3 || args[1] != "--provider" {
        usage();
    }
    let directory = PathBuf::from(&args[0]);
    let provider = match args[2].as_str() {
        "claude" => Provider::Claude,
        "codex" => Provider::Codex,
        _ => usage(),
    };
    let repetitions = args
        .get(3)
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(1);
    if repetitions == 0 {
        usage();
    }

    let mut files = std::fs::read_dir(&directory)
        .unwrap_or_else(|error| panic!("failed to read {}: {error}", directory.display()))
        .map(|entry| entry.expect("readable bench entry").path())
        .filter(|path| {
            path.extension()
                .is_some_and(|extension| extension == "jsonl")
        })
        .collect::<Vec<_>>();
    files.sort();
    assert!(
        !files.is_empty(),
        "no .jsonl files in {}",
        directory.display()
    );
    let bytes_per_pass: u64 = files
        .iter()
        .map(|path| std::fs::metadata(path).expect("bench file metadata").len())
        .sum();
    let default_threads = std::thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1)
        .min(files.len());
    let threads = args
        .get(4)
        .and_then(|value| value.parse::<usize>().ok())
        .unwrap_or(default_threads)
        .clamp(1, files.len());

    let start = Instant::now();
    let mut totals = Totals::default();
    if threads == 1 {
        for _ in 0..repetitions {
            for file in &files {
                scan_one(file, provider, &mut totals);
            }
        }
    } else {
        std::thread::scope(|scope| {
            let chunk_size = files.len().div_ceil(threads);
            let handles = files
                .chunks(chunk_size)
                .map(|chunk| {
                    scope.spawn(move || {
                        let mut local = Totals::default();
                        for _ in 0..repetitions {
                            for file in chunk {
                                scan_one(file, provider, &mut local);
                            }
                        }
                        local
                    })
                })
                .collect::<Vec<_>>();
            for handle in handles {
                let local = handle.join().expect("benchmark worker panicked");
                totals.records += local.records;
                totals.tail_records += local.tail_records;
                totals.malformed_records += local.malformed_records;
                totals.resume_checksum = totals.resume_checksum.wrapping_add(local.resume_checksum);
            }
        });
    }
    black_box(totals);
    let elapsed = start.elapsed();
    let total_bytes = bytes_per_pass * repetitions as u64;
    let seconds = elapsed.as_secs_f64();
    let throughput_mbs = if seconds > 0.0 {
        total_bytes as f64 / (1024.0 * 1024.0) / seconds
    } else {
        0.0
    };
    println!(
        "{{\"implementation\":\"rust\",\"provider\":\"{}\",\"files\":{},\"repetitions\":{},\"threads\":{},\"bytesPerPass\":{},\"totalBytes\":{},\"wallMs\":{:.3},\"throughputMiBps\":{:.3},\"records\":{},\"tailRecords\":{},\"malformedRecords\":{},\"resumeChecksum\":{}}}",
        provider.as_str(),
        files.len(),
        repetitions,
        threads,
        bytes_per_pass,
        total_bytes,
        elapsed.as_secs_f64() * 1000.0,
        throughput_mbs,
        totals.records,
        totals.tail_records,
        totals.malformed_records,
        totals.resume_checksum
    );
}

fn scan_one(file: &PathBuf, provider: Provider, totals: &mut Totals) {
    let parsed = read_transcript_records(file, provider)
        .unwrap_or_else(|| panic!("scan failed: {}", file.display()));
    totals.records += parsed.records.len();
    totals.tail_records += parsed.tail_records.len();
    totals.malformed_records += parsed.malformed_records.len();
    totals.resume_checksum = totals
        .resume_checksum
        .wrapping_add(parsed.position.resume_offset);
}
