use criterion::{BenchmarkId, Criterion, criterion_group, criterion_main};
use stego_pool_core::engine::PoolEngine;
use stego_pool_core::types::*;
use std::hint::black_box;

fn make_accounts(n: usize) -> Vec<Account> {
    (0..n)
        .map(|i| Account {
            id: format!("acc-{i}"),
            provider: "claude".into(),
            label: None,
            enabled: true,
            priority: 0,
        })
        .collect()
}

fn make_pool(n: usize, policy: SelectionPolicy) -> Pool {
    Pool {
        id: "pool".into(),
        provider: "claude".into(),
        accounts: (0..n).map(|i| format!("acc-{i}")).collect(),
        policy,
        exhaustion_threshold: 0.95,
    }
}

fn usage(id: &str, fraction: f64) -> UsageSnapshot {
    UsageSnapshot {
        account_id: id.into(),
        windows: vec![WindowUsage {
            kind: "fiveHour".into(),
            used_fraction: fraction,
            reset_at_ms: Some(9_999_999_999),
        }],
        observed_at_ms: 1,
    }
}

fn engine_with(n: usize, policy: SelectionPolicy) -> PoolEngine {
    let mut e = PoolEngine::new();
    e.configure(vec![make_pool(n, policy)], make_accounts(n));
    for i in 0..n {
        e.report_usage(usage(&format!("acc-{i}"), (i as f64) / (n as f64) * 0.9));
    }
    e
}

fn bench_select_affinity_hit(c: &mut Criterion) {
    // Hottest path: every message in an active thread re-selects its account.
    let mut e = engine_with(10, SelectionPolicy::LeastUsed);
    e.select("pool", "thread-hot", 1_000).unwrap();
    c.bench_function("select/affinity_hit", |b| {
        let mut now = 2_000u64;
        b.iter(|| {
            now += 1;
            black_box(e.select(black_box("pool"), black_box("thread-hot"), now).unwrap());
        });
    });
}

fn bench_select_policy_cold(c: &mut Criterion) {
    let mut group = c.benchmark_group("select/policy_cold");
    for n in [4, 16, 64] {
        for (name, policy) in [
            ("least_used", SelectionPolicy::LeastUsed),
            ("earliest_reset", SelectionPolicy::EarliestReset),
            ("round_robin", SelectionPolicy::RoundRobin),
            ("priority", SelectionPolicy::Priority),
        ] {
            group.bench_with_input(
                BenchmarkId::new(name, n),
                &n,
                |b, &n| {
                    let mut e = engine_with(n, policy);
                    let mut now = 1_000u64;
                    let mut thread = 0u64;
                    b.iter(|| {
                        now += 1;
                        thread += 1;
                        black_box(
                            e.select(black_box("pool"), black_box(&format!("t-{thread}")), now)
                                .unwrap(),
                        );
                    });
                },
            );
        }
    }
    group.finish();
}

fn bench_report_usage(c: &mut Criterion) {
    // Usage scanners push snapshots continuously; must stay cheap.
    let mut e = engine_with(64, SelectionPolicy::LeastUsed);
    c.bench_function("report_usage", |b| {
        b.iter(|| {
            e.report_usage(black_box(usage("acc-7", 0.5)));
        });
    });
}

fn bench_snapshot(c: &mut Criterion) {
    let mut group = c.benchmark_group("snapshot");
    for n in [4, 64] {
        group.bench_with_input(BenchmarkId::new("pool", n), &n, |b, &n| {
            let e = engine_with(n, SelectionPolicy::LeastUsed);
            b.iter(|| black_box(e.snapshot(black_box("pool"), black_box(1_000)).unwrap()));
        });
    }
    group.finish();
}

criterion_group!(
    benches,
    bench_select_affinity_hit,
    bench_select_policy_cold,
    bench_report_usage,
    bench_snapshot
);
criterion_main!(benches);
