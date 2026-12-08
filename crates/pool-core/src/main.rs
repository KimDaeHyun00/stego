//! stego-poold: stdio JSON-lines daemon exposing the pool selection engine, high-performance
//! transcript scanning, and the usage scan-cache store.
//!
//! The binary is a thin wrapper around the concurrent cored kernel in `kernel.rs`: stdin/stdout
//! NDJSON frames, camelCase fields, `type`-tagged commands and responses, monotonic `id` echo.

fn main() {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    // Scan batches can be multi-megabyte single-line responses. A larger buffer avoids turning
    // JSON serialization into thousands of small pipe writes while preserving the flush-per-line
    // response contract.
    // The kernel has exactly one writer thread, so the unowned stdout handle is sufficient;
    // StdoutLock is intentionally not Send and cannot move to the writer thread.
    let out = std::io::BufWriter::with_capacity(1024 * 1024, stdout);
    let input = stdin.lock();
    if stego_pool_core::kernel::run_kernel(input, out).is_err() {
        std::process::exit(1);
    }
}
