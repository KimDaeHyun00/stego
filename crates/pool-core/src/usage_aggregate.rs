//! Usage aggregation, model aliases, timezone bucketing, and pricing application.
//!
//! This is a data-plane port of `usageAggregation.ts` plus the aggregation half of
//! `UsageService.scanSummary`. It deliberately uses direct row iteration; file rollups are a later
//! optimization and must not change the output.

use std::collections::{HashMap, HashSet};
use std::time::Instant;

use chrono::{Datelike, TimeZone, Timelike, Utc};
use chrono_tz::Tz;
use serde_json::{Value, json};
use transcript_scan::UsageSpeed;

use crate::usage_payload::{PayloadRecord, js_number_value};
use crate::usage_pricing::{
    CategoryCost, CostSource, PricingRecord, PricingTotals, RateTable, lookup_rate,
    price_usage_with_cache_savings,
};

const MAX_DATE_MS: f64 = 8_640_000_000_000_000.0;
const HOUR_MS: f64 = 60.0 * 60.0 * 1000.0;

#[derive(Debug, Clone, PartialEq)]
pub struct AggregateRecord {
    pub provider: String,
    pub timestamp_ms: f64,
    pub model: String,
    pub rate_model: Option<String>,
    pub session_id: String,
    pub uncached_input_tokens: f64,
    pub cached_input_tokens: f64,
    pub cache_creation_tokens: f64,
    pub output_tokens: f64,
    pub reasoning_tokens: f64,
    pub cache_creation1h_tokens: Option<f64>,
    pub reported_cost_usd: Option<f64>,
    pub speed: UsageSpeed,
    pub model_calls: Option<f64>,
    pub unresolved_service_tier_turn_id: Option<String>,
    pub dedupe_key: Option<String>,
}

impl AggregateRecord {
    pub fn from_payload(provider: &str, record: &PayloadRecord) -> Self {
        Self {
            provider: provider.to_owned(),
            timestamp_ms: record.timestamp_ms,
            model: record.model.clone(),
            rate_model: record.rate_model.clone(),
            session_id: record.session_id.clone(),
            uncached_input_tokens: record.uncached_input_tokens,
            cached_input_tokens: record.cached_input_tokens,
            cache_creation_tokens: record.cache_creation_tokens,
            output_tokens: record.output_tokens,
            reasoning_tokens: record.reasoning_tokens,
            cache_creation1h_tokens: record.cache_creation1h_tokens,
            reported_cost_usd: record.reported_cost_usd,
            speed: record.speed,
            model_calls: record.model_calls,
            unresolved_service_tier_turn_id: record.unresolved_service_tier_turn_id.clone(),
            dedupe_key: record.dedupe_key.clone(),
        }
    }

    fn pricing_record(&self) -> PricingRecord<'_> {
        PricingRecord {
            model: &self.model,
            rate_model: self.rate_model.as_deref(),
            totals: PricingTotals {
                uncached_input_tokens: self.uncached_input_tokens,
                cached_input_tokens: self.cached_input_tokens,
                cache_creation_tokens: self.cache_creation_tokens,
                output_tokens: self.output_tokens,
            },
            cache_creation1h_tokens: self.cache_creation1h_tokens,
            speed: self.speed,
            model_calls: self.model_calls,
            reported_cost_usd: self.reported_cost_usd,
        }
    }
}

#[derive(Debug, Clone)]
pub struct AggregateFile {
    pub path: String,
    pub records: Vec<AggregateRecord>,
    pub malformed_records: Vec<f64>,
    /// Pre-aggregated per-file rollup for isolated, rollup-eligible transcript files. When
    /// present, `records` is empty and the aggregation merges these partial buckets instead of
    /// iterating rows. The merge is exact: eligibility guarantees no dedupe interaction with
    /// any other input.
    pub rollup: Option<std::sync::Arc<FileRollup>>,
}

/// A file's pre-aggregated `(day, mapped-model)` partial buckets plus the file-level facts the
/// aggregation needs to reproduce per-row scanned/skipped bookkeeping exactly.
#[derive(Debug)]
pub struct FileRollup {
    pub buckets: Vec<RollupBucket>,
    /// Distinct valid usage days across all committed records, computed before the model
    /// filter. Drives the file-level in-window relevance test.
    pub raw_days: Vec<String>,
    /// Any committed record carries a dedupe key. Keyed records pass the file-level filter even
    /// outside the window, so this alone makes the file relevant.
    pub has_dedupe_key: bool,
}

#[derive(Debug)]
pub struct RollupBucket {
    pub day: String,
    pub model: String,
    pub totals: MutableBucket,
}

impl MutableBucket {
    fn merge(&mut self, other: &MutableBucket) {
        self.uncached_input_tokens += other.uncached_input_tokens;
        self.cached_input_tokens += other.cached_input_tokens;
        self.cache_creation_tokens += other.cache_creation_tokens;
        self.output_tokens += other.output_tokens;
        self.reasoning_tokens += other.reasoning_tokens;
        self.cost_usd += other.cost_usd;
        self.cache_savings_usd += other.cache_savings_usd;
        if let Some(category) = &other.category_cost_usd {
            accumulate_category(&mut self.category_cost_usd, *category);
        }
        self.fast_cost_usd += other.fast_cost_usd;
        self.ultrafast_cost_usd += other.ultrafast_cost_usd;
        self.speed_premium_usd += other.speed_premium_usd;
        self.records += other.records;
        self.unpriced_records += other.unpriced_records;
        self.unpriced_tokens += other.unpriced_tokens;
        self.provider_reported_records += other.provider_reported_records;
        for session in &other.sessions {
            self.sessions.insert(session.clone());
        }
    }
}

/// Alias mapping shared by the row path and the rollup builder: model alias resolution plus
/// provider rate-model re-resolution when the alias target has no direct rate.
pub fn map_model_aliases(
    record: &AggregateRecord,
    aliases: &HashMap<String, String>,
    rates: &RateTable,
) -> AggregateRecord {
    let Some(model) = aliases.get(&record.model) else {
        return record.clone();
    };
    let mut mapped = record.clone();
    mapped.rate_model = None;
    if lookup_rate(rates, model).is_none()
        && let Some(rate_model) = provider_rate_model(&record.provider, model)
    {
        mapped.rate_model = Some(rate_model);
    }
    mapped.model = model.clone();
    mapped
}

/// Build a per-file rollup over committed records, mirroring the TypeScript
/// `preAggregateFileRecords`: day assignment precedes the model filter, buckets key on the
/// alias-mapped model, and invalid timestamps contribute neither days nor buckets.
pub fn build_file_rollup(
    provider: &str,
    records: &[crate::usage_payload::PayloadRecord],
    time_zone: &str,
    rates: &RateTable,
    overrides: &RateTable,
    aliases: &HashMap<String, String>,
    model_filter: Option<&Value>,
) -> FileRollup {
    let mut buckets: HashMap<(String, String), usize> = HashMap::new();
    let mut out: Vec<RollupBucket> = Vec::new();
    let mut raw_days = Vec::<String>::new();
    let mut has_dedupe_key = false;
    for payload in records {
        let record = AggregateRecord::from_payload(provider, payload);
        if record.dedupe_key.is_some() {
            has_dedupe_key = true;
        }
        let Some(day) = usage_day(time_zone, record.timestamp_ms) else {
            continue;
        };
        if !raw_days.contains(&day) {
            raw_days.push(day.clone());
        }
        if !keeps_usage_record(model_filter, &record) {
            continue;
        }
        let mapped = map_model_aliases(&record, aliases, rates);
        let key = (day, mapped.model.clone());
        let index = match buckets.get(&key) {
            Some(index) => *index,
            None => {
                let index = out.len();
                out.push(RollupBucket {
                    day: key.0.clone(),
                    model: key.1.clone(),
                    totals: MutableBucket::new(),
                });
                buckets.insert(key, index);
                index
            }
        };
        let bucket = &mut out[index];
        accumulate_record(&mut bucket.totals, &mapped, rates, overrides);
        if !mapped.session_id.is_empty() {
            bucket.totals.sessions.insert(mapped.session_id.clone());
        }
    }
    FileRollup {
        buckets: out,
        raw_days,
        has_dedupe_key,
    }
}

#[derive(Debug, Clone)]
pub struct AggregateSource {
    pub ordinal: i64,
    pub provider: String,
    pub dir: String,
    pub volume_id: String,
    pub physical_source_id: Option<String>,
    pub host_id: Option<String>,
    pub status: Option<String>,
    pub message: Option<String>,
    pub refreshing: bool,
    pub files: Option<Vec<AggregateFile>>,
    /// Whether the live directory enumeration itself was unavailable. `files` can still contain
    /// retained deleted history when this is true.
    pub live_files_missing: bool,
    pub transcript: bool,
}

#[derive(Debug, Clone)]
pub struct UsageAggregateInput {
    pub since_day: String,
    pub until_day: String,
    pub time_zone: String,
    pub resolution: String,
    pub since_time_ms: Option<f64>,
    pub until_time_ms: Option<f64>,
    pub model_filter: Option<Value>,
}

fn timezone(time_zone: &str) -> Tz {
    time_zone.parse::<Tz>().unwrap_or(chrono_tz::UTC)
}

fn datetime_from_ms(timestamp_ms: f64) -> Option<chrono::DateTime<Utc>> {
    if !timestamp_ms.is_finite() || timestamp_ms.abs() > MAX_DATE_MS {
        return None;
    }
    let seconds = (timestamp_ms / 1000.0).floor();
    if seconds < i64::MIN as f64 || seconds > i64::MAX as f64 {
        return None;
    }
    let seconds_i = seconds as i64;
    let nanos = ((timestamp_ms / 1000.0 - seconds) * 1_000_000_000.0).round();
    if !(0.0..1_000_000_000.0).contains(&nanos) {
        return None;
    }
    Utc.timestamp_opt(seconds_i, nanos as u32).single()
}

fn format_year(year: i32) -> String {
    if (0..=9999).contains(&year) {
        format!("{year:04}")
    } else if year < 0 {
        // ECMAScript's expanded-year sign is part of the ISO calendar year, not a minus-shaped
        // formatting artifact. Real transcripts never reach this branch, but the behavior is explicit.
        format!("-{year:06}")
    } else {
        format!("+{year:06}")
    }
}

pub fn usage_day(time_zone: &str, timestamp_ms: f64) -> Option<String> {
    let instant = datetime_from_ms(timestamp_ms)?;
    let zoned = instant.with_timezone(&timezone(time_zone));
    Some(format!(
        "{}-{:02}-{:02}",
        format_year(zoned.year()),
        zoned.month(),
        zoned.day()
    ))
}

fn iso_utc(timestamp_ms: f64) -> Option<String> {
    let instant = datetime_from_ms(timestamp_ms)?;
    let nanos = instant.timestamp_subsec_nanos();
    let millis = nanos / 1_000_000;
    Some(format!(
        "{}-{:02}-{:02}T{:02}:{:02}:{:02}.{:03}Z",
        format_year(instant.year()),
        instant.month(),
        instant.day(),
        instant.hour(),
        instant.minute(),
        instant.second(),
        millis
    ))
}

fn in_window(input: &UsageAggregateInput, timestamp_ms: f64) -> bool {
    if input.resolution == "hour"
        && let (Some(since), Some(until)) = (input.since_time_ms, input.until_time_ms)
    {
        return timestamp_ms >= since && timestamp_ms < until;
    }
    usage_day(&input.time_zone, timestamp_ms)
        .is_some_and(|day| day >= input.since_day && day <= input.until_day)
}

/// Resolves alias chains exactly like `resolveModelAliases`: every alias in a cycle is dropped,
/// while aliases leading to the cycle's terminal non-alias target resolve.
pub fn resolve_model_aliases(value: Option<&Value>) -> HashMap<String, String> {
    let mut resolved = HashMap::new();
    let Some(object) = value.and_then(Value::as_object) else {
        return resolved;
    };
    let aliases: HashMap<String, String> = object
        .iter()
        .filter_map(|(key, target)| {
            target
                .as_str()
                .map(|target| (key.clone(), target.to_owned()))
        })
        .collect();
    let mut memo = HashMap::<String, Option<String>>::new();
    for model in aliases.keys() {
        if memo.contains_key(model) {
            continue;
        }
        let mut path = Vec::<String>::new();
        let mut target = model.clone();
        while aliases.contains_key(&target) && !memo.contains_key(&target) {
            path.push(target.clone());
            memo.insert(target.clone(), None);
            target = aliases[&target].clone();
        }
        let terminal = if aliases.contains_key(&target) {
            memo.get(&target).cloned().flatten()
        } else {
            Some(target)
        };
        for alias in path {
            memo.insert(alias, terminal.clone());
        }
    }
    for model in aliases.keys() {
        if let Some(Some(target)) = memo.get(model) {
            resolved.insert(model.clone(), target.clone());
        }
    }
    resolved
}

fn selector_matches(selector: &Value, provider: &str, model: &str) -> bool {
    let Some(selector) = selector.as_object() else {
        return false;
    };
    if selector.get("model").and_then(Value::as_str) != Some(model) {
        return false;
    }
    selector
        .get("provider")
        .and_then(Value::as_str)
        .is_none_or(|expected| expected == provider)
}

fn keeps_usage_record(filter: Option<&Value>, record: &AggregateRecord) -> bool {
    let Some(filter) = filter.and_then(Value::as_object) else {
        return true;
    };
    let model = record.model.trim();
    let matches = |selector: &Value| selector_matches(selector, &record.provider, model);
    let include = filter.get("include").and_then(Value::as_array);
    let exclude = filter.get("exclude").and_then(Value::as_array);
    (include.is_none_or(|selectors| selectors.iter().any(matches)))
        && !(exclude.is_some_and(|selectors| selectors.iter().any(matches)))
}

pub fn pi_rate_model(model: &str) -> String {
    model
        .find('/')
        .map_or(model, |slash| &model[slash + 1..])
        .to_owned()
}

pub fn antigravity_rate_model(model: &str) -> String {
    const VARIANT_SUFFIXES: &[&str] = &[
        "-extra-low",
        "-low",
        "-medium",
        "-high",
        "-tiered",
        "-control",
        "-thinking",
        "-agent",
        "-orchestrator",
        "-trial",
        "-n",
        "-r",
    ];
    let mut base = model;
    for suffix in VARIANT_SUFFIXES {
        if let Some(stripped) = model.strip_suffix(suffix) {
            base = stripped;
            break;
        }
    }
    if matches!(
        model,
        "gemini-3-flash-agent"
            | "gemini-3-flash-agent-a"
            | "gemini-3-flash-agent-b"
            | "gemini-3-flash-a"
            | "gemini-3-flash-b"
    ) {
        "gemini-3.5-flash".to_owned()
    } else if model == "gemini-3.7-flash-safety-le" {
        "gemini-3.7-flash".to_owned()
    } else if model == "gemini-pro-orchestrator-neon" {
        "gemini-4-neon".to_owned()
    } else if model == "gemini-pro-orchestrator-argon" || model == "gemini-pro-orchestrator-g1-pro"
    {
        "gemini-4-argon".to_owned()
    } else if model == "gemini-pro-orchestrator" {
        "gemini-4-carbon".to_owned()
    } else if base == "gemini-3-flash" {
        "gemini-3-flash-preview".to_owned()
    } else {
        base.to_owned()
    }
}

pub fn provider_rate_model(provider: &str, model: &str) -> Option<String> {
    match provider {
        "pi" => Some(pi_rate_model(model)),
        "antigravity" => Some(antigravity_rate_model(model)),
        _ => None,
    }
}

fn merge_usage_copies(held: &AggregateRecord, copy: &AggregateRecord) -> AggregateRecord {
    let reported = match (held.reported_cost_usd, copy.reported_cost_usd) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (a, b) => a.or(b),
    };
    let held_calls = held.model_calls.unwrap_or(0.0);
    let copy_calls = copy.model_calls.unwrap_or(0.0);
    let model_calls = held_calls.max(copy_calls);
    if copy.uncached_input_tokens <= held.uncached_input_tokens
        && copy.cached_input_tokens <= held.cached_input_tokens
        && copy.cache_creation_tokens <= held.cache_creation_tokens
        && copy.output_tokens <= held.output_tokens
        && copy.reasoning_tokens <= held.reasoning_tokens
        && copy.cache_creation1h_tokens.unwrap_or(0.0)
            <= held.cache_creation1h_tokens.unwrap_or(0.0)
        && copy_calls <= held_calls
        && reported == held.reported_cost_usd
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
    merged.reported_cost_usd = reported;
    merged
}

fn smallest_grok_copy(held: &AggregateRecord, copy: &AggregateRecord) -> AggregateRecord {
    let reported = match (held.reported_cost_usd, copy.reported_cost_usd) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    };
    let model_calls = match (held.model_calls, copy.model_calls) {
        (Some(a), Some(b)) => Some(a.min(b)),
        (a, b) => a.or(b),
    };
    let mut merged = held.clone();
    merged.model_calls = model_calls.filter(|calls| *calls > 1.0);
    merged.uncached_input_tokens = held.uncached_input_tokens.min(copy.uncached_input_tokens);
    merged.cached_input_tokens = held.cached_input_tokens.min(copy.cached_input_tokens);
    merged.cache_creation_tokens = held.cache_creation_tokens.min(copy.cache_creation_tokens);
    merged.output_tokens = held.output_tokens.min(copy.output_tokens);
    merged.reasoning_tokens = held.reasoning_tokens.min(copy.reasoning_tokens);
    merged.reported_cost_usd = reported;
    merged
}

#[derive(Debug, Clone)]
pub struct MutableBucket {
    uncached_input_tokens: f64,
    cached_input_tokens: f64,
    cache_creation_tokens: f64,
    output_tokens: f64,
    reasoning_tokens: f64,
    cost_usd: f64,
    cache_savings_usd: f64,
    category_cost_usd: Option<CategoryCost>,
    fast_cost_usd: f64,
    ultrafast_cost_usd: f64,
    speed_premium_usd: f64,
    records: usize,
    unpriced_records: usize,
    unpriced_tokens: f64,
    provider_reported_records: usize,
    sessions: HashSet<String>,
}

impl MutableBucket {
    fn new() -> Self {
        Self {
            uncached_input_tokens: 0.0,
            cached_input_tokens: 0.0,
            cache_creation_tokens: 0.0,
            output_tokens: 0.0,
            reasoning_tokens: 0.0,
            cost_usd: 0.0,
            cache_savings_usd: 0.0,
            category_cost_usd: None,
            fast_cost_usd: 0.0,
            ultrafast_cost_usd: 0.0,
            speed_premium_usd: 0.0,
            records: 0,
            unpriced_records: 0,
            unpriced_tokens: 0.0,
            provider_reported_records: 0,
            sessions: HashSet::new(),
        }
    }
}

fn accumulate_category(sum: &mut Option<CategoryCost>, add: CategoryCost) {
    *sum = Some(match *sum {
        None => add,
        Some(existing) => CategoryCost {
            input: existing.input + add.input,
            cache_read: existing.cache_read + add.cache_read,
            cache_write: existing.cache_write + add.cache_write,
            output: existing.output + add.output,
        },
    });
}

fn accumulate_record(
    bucket: &mut MutableBucket,
    record: &AggregateRecord,
    rates: &RateTable,
    overrides: &RateTable,
) {
    let priced = price_usage_with_cache_savings(rates, &record.pricing_record(), Some(overrides));
    bucket.uncached_input_tokens += record.uncached_input_tokens;
    bucket.cached_input_tokens += record.cached_input_tokens;
    bucket.cache_creation_tokens += record.cache_creation_tokens;
    bucket.output_tokens += record.output_tokens;
    bucket.reasoning_tokens += record.reasoning_tokens;
    bucket.cost_usd += priced.cost_usd;
    if let Some(category) = priced.category_cost_usd {
        accumulate_category(&mut bucket.category_cost_usd, category);
    }
    if record.speed == UsageSpeed::Fast {
        bucket.fast_cost_usd += priced.cost_usd;
    }
    if record.speed == UsageSpeed::Ultrafast {
        bucket.ultrafast_cost_usd += priced.cost_usd;
    }
    bucket.speed_premium_usd += priced.speed_premium_usd;
    bucket.cache_savings_usd += priced.cache_savings_usd;
    bucket.records += 1;
    if priced.cost_source == CostSource::Unpriced {
        bucket.unpriced_records += 1;
        bucket.unpriced_tokens += record.uncached_input_tokens
            + record.cached_input_tokens
            + record.cache_creation_tokens
            + record.output_tokens;
    }
    if priced.cost_source == CostSource::ProviderReported {
        bucket.provider_reported_records += 1;
    }
}

struct Contribution {
    record: AggregateRecord,
    bucket: Option<BucketRef>,
}

type BucketRef = (String, String, String, String, String);

pub struct UsageAggregator<'a> {
    input: &'a UsageAggregateInput,
    rates: &'a RateTable,
    overrides: &'a RateTable,
    aliases: &'a HashMap<String, String>,
    buckets: HashMap<BucketRef, MutableBucket>,
    seen: HashMap<String, Contribution>,
    seen_order: Vec<String>,
    pub duplicates_dropped: usize,
    pub out_of_window: usize,
}

impl<'a> UsageAggregator<'a> {
    pub fn new(
        input: &'a UsageAggregateInput,
        rates: &'a RateTable,
        overrides: &'a RateTable,
        aliases: &'a HashMap<String, String>,
    ) -> Self {
        Self {
            input,
            rates,
            overrides,
            aliases,
            buckets: HashMap::new(),
            seen: HashMap::new(),
            seen_order: Vec::new(),
            duplicates_dropped: 0,
            out_of_window: 0,
        }
    }

    fn map_model(&self, record: &AggregateRecord) -> AggregateRecord {
        map_model_aliases(record, self.aliases, self.rates)
    }

    /// Merge one pre-aggregated rollup bucket. Only valid at day resolution: rollup buckets are
    /// keyed by usage day and the window test is the same string comparison `place_in_window`
    /// performs. Returns true when the bucket fell inside the window, matching `add`'s counted
    /// contract for scanned-session bookkeeping.
    pub fn add_rollup_bucket(
        &mut self,
        provider: &str,
        source: &str,
        bucket: &RollupBucket,
    ) -> bool {
        if bucket.day < self.input.since_day || bucket.day > self.input.until_day {
            return false;
        }
        let key = (
            bucket.day.clone(),
            String::new(),
            provider.to_owned(),
            bucket.model.clone(),
            source.to_owned(),
        );
        self.buckets
            .entry(key)
            .or_insert_with(MutableBucket::new)
            .merge(&bucket.totals);
        true
    }

    fn place_in_window(&mut self, record: &AggregateRecord, source: &str) -> Option<BucketRef> {
        if self.input.resolution == "hour" {
            let since = self.input.since_time_ms.unwrap_or(f64::NAN);
            let until = self.input.until_time_ms.unwrap_or(f64::NAN);
            if record.timestamp_ms < since || record.timestamp_ms >= until {
                return None;
            }
        }
        let day = usage_day(&self.input.time_zone, record.timestamp_ms)?;
        if self.input.resolution != "hour"
            && (day < self.input.since_day || day > self.input.until_day)
        {
            return None;
        }
        let (hour_index, hour_start) = if self.input.resolution == "hour" {
            let since = self.input.since_time_ms.unwrap_or(0.0);
            let index = ((record.timestamp_ms - since) / HOUR_MS).floor();
            let start = iso_utc(since + index * HOUR_MS).unwrap_or_default();
            (index, start)
        } else {
            (-1.0, String::new())
        };
        debug_assert!(hour_index.is_finite());
        let key = (
            day,
            hour_start,
            record.provider.clone(),
            record.model.clone(),
            source.to_owned(),
        );
        self.buckets
            .entry(key.clone())
            .or_insert_with(MutableBucket::new);
        Some(key)
    }

    pub fn add(&mut self, input: &AggregateRecord, source_path: &str) -> bool {
        if !keeps_usage_record(self.input.model_filter.as_ref(), input) {
            return false;
        }
        let record = self.map_model(input);
        if let Some(key) = &record.dedupe_key
            && let Some(held) = self.seen.get_mut(key)
        {
            self.duplicates_dropped += 1;
            if held.bucket.is_some() {
                held.record = if record.provider == "grok" {
                    smallest_grok_copy(&held.record, &record)
                } else {
                    merge_usage_copies(&held.record, &record)
                };
            }
            return false;
        }

        let bucket = self.place_in_window(&record, source_path);
        if let Some(key) = &record.dedupe_key {
            if !self.seen.contains_key(key) {
                self.seen_order.push(key.clone());
            }
            self.seen.insert(
                key.clone(),
                Contribution {
                    record: record.clone(),
                    bucket: bucket.clone(),
                },
            );
        }
        let Some(bucket_key) = bucket else {
            self.out_of_window += 1;
            return false;
        };
        if record.dedupe_key.is_none()
            && let Some(mutable) = self.buckets.get_mut(&bucket_key)
        {
            accumulate_record(&mut *mutable, &record, self.rates, self.overrides);
        }
        if !record.session_id.is_empty()
            && let Some(mutable) = self.buckets.get_mut(&bucket_key)
        {
            mutable.sessions.insert(record.session_id.clone());
        }
        true
    }

    pub fn finish(mut self) -> (Vec<Value>, usize, usize) {
        let mut contributions = Vec::with_capacity(self.seen.len());
        for key in &self.seen_order {
            if let Some(contribution) = self.seen.remove(key) {
                contributions.push(contribution);
            }
        }
        for contribution in contributions {
            if let Some(bucket_key) = contribution.bucket
                && let Some(bucket) = self.buckets.get_mut(&bucket_key)
            {
                accumulate_record(bucket, &contribution.record, self.rates, self.overrides);
            }
        }
        let mut rows = self.buckets.into_iter().collect::<Vec<_>>();
        fn js_locale_cmp(a: &str, b: &str) -> std::cmp::Ordering {
            // ICU root collation compares letters primarily case-insensitively; lowercase then
            // wins the tertiary tie (`"a".localeCompare("A") === -1`). Full ICU collation is a
            // larger data dependency, but this preserves the observable ordering for transcript
            // provider/model ASCII names and keeps non-ASCII ordering deterministic.
            a.to_lowercase()
                .cmp(&b.to_lowercase())
                .then_with(|| a.cmp(b))
        }
        rows.sort_by(|(a, _), (b, _)| {
            js_locale_cmp(&a.0, &b.0)
                .then(js_locale_cmp(&a.1, &b.1))
                .then(js_locale_cmp(&a.2, &b.2))
                .then(js_locale_cmp(&a.3, &b.3))
        });
        let buckets = rows
            .into_iter()
            .map(
                |((day, hour_start, provider, model, source_path), bucket)| {
                    bucket_json(day, hour_start, provider, model, source_path, bucket)
                },
            )
            .collect();
        (buckets, self.duplicates_dropped, self.out_of_window)
    }
}

fn js_round(value: f64) -> f64 {
    // ECMAScript Math.round is floor(x + 0.5), not Rust's half-away-from-zero round.
    ((value * 1e6) + 0.5).floor() / 1e6
}

fn category_json(category: CategoryCost) -> Value {
    let mut object = serde_json::Map::new();
    object.insert(
        "input".to_owned(),
        js_number_value(js_round(category.input)),
    );
    object.insert(
        "cacheRead".to_owned(),
        js_number_value(js_round(category.cache_read)),
    );
    object.insert(
        "cacheWrite".to_owned(),
        js_number_value(js_round(category.cache_write)),
    );
    object.insert(
        "output".to_owned(),
        js_number_value(js_round(category.output)),
    );
    Value::Object(object)
}

fn totals_json(bucket: &MutableBucket) -> Value {
    let mut object = serde_json::Map::new();
    object.insert(
        "uncachedInputTokens".to_owned(),
        js_number_value(bucket.uncached_input_tokens),
    );
    object.insert(
        "cachedInputTokens".to_owned(),
        js_number_value(bucket.cached_input_tokens),
    );
    object.insert(
        "cacheCreationTokens".to_owned(),
        js_number_value(bucket.cache_creation_tokens),
    );
    object.insert(
        "outputTokens".to_owned(),
        js_number_value(bucket.output_tokens),
    );
    object.insert(
        "reasoningTokens".to_owned(),
        js_number_value(bucket.reasoning_tokens),
    );
    Value::Object(object)
}

/// Bucket keys are inserted in the contract/revision order. Do not replace this with a struct or
/// sorted map: `computeUsageSummaryRevision` hashes insertion-ordered JSON, not canonical JSON.
fn bucket_json(
    day: String,
    hour_start: String,
    provider: String,
    model: String,
    source_path: String,
    bucket: MutableBucket,
) -> Value {
    let mut object = serde_json::Map::new();
    object.insert("day".to_owned(), Value::from(day));
    if !hour_start.is_empty() {
        object.insert("hourStart".to_owned(), Value::from(hour_start));
    }
    object.insert("provider".to_owned(), Value::from(provider));
    object.insert("model".to_owned(), Value::from(model));
    if !source_path.is_empty() {
        object.insert("sourcePath".to_owned(), Value::from(source_path));
    }
    object.insert("totals".to_owned(), totals_json(&bucket));
    object.insert("costUsd".to_owned(), js_number_value(bucket.cost_usd));
    object.insert(
        "cacheSavingsUsd".to_owned(),
        js_number_value(bucket.cache_savings_usd),
    );
    if let Some(category) = bucket.category_cost_usd {
        object.insert("categoryCostUsd".to_owned(), category_json(category));
    }
    let fast = js_round(bucket.fast_cost_usd);
    if fast != 0.0 {
        object.insert("fastCostUsd".to_owned(), js_number_value(fast));
    }
    let ultrafast = js_round(bucket.ultrafast_cost_usd);
    if ultrafast != 0.0 {
        object.insert("ultrafastCostUsd".to_owned(), js_number_value(ultrafast));
    }
    let premium = js_round(bucket.speed_premium_usd);
    if premium != 0.0 {
        object.insert("speedPremiumUsd".to_owned(), js_number_value(premium));
    }
    let cost_source = if bucket.unpriced_records == bucket.records {
        "unpriced"
    } else if bucket.provider_reported_records == bucket.records {
        "providerReported"
    } else {
        "modelPriced"
    };
    object.insert("costSource".to_owned(), Value::from(cost_source));
    object.insert("records".to_owned(), Value::from(bucket.records));
    object.insert(
        "unpricedRecords".to_owned(),
        Value::from(bucket.unpriced_records),
    );
    object.insert(
        "unpricedTokens".to_owned(),
        js_number_value(bucket.unpriced_tokens),
    );
    object.insert("sessions".to_owned(), Value::from(bucket.sessions.len()));
    Value::Object(object)
}

pub fn event_identity_key(record: &AggregateRecord) -> String {
    let totals = json!({
        "uncachedInputTokens": js_number_value(record.uncached_input_tokens),
        "cachedInputTokens": js_number_value(record.cached_input_tokens),
        "cacheCreationTokens": js_number_value(record.cache_creation_tokens),
        "outputTokens": js_number_value(record.output_tokens),
        "reasoningTokens": js_number_value(record.reasoning_tokens),
    });
    // UsageService's shared-session key intentionally omits rateModel. Keeping this exact shape is
    // what lets copied rollouts collapse while same-file repeated events survive.
    let identity = json!([
        record.provider,
        record.session_id,
        js_number_value(record.timestamp_ms),
        record.model,
        totals,
    ]);
    serde_json::to_string(&identity).unwrap_or_else(|_| "null".to_owned())
}

pub struct AggregationOutput {
    pub buckets: Vec<Value>,
    pub sources: Vec<Value>,
    pub duplicates_dropped: usize,
    pub out_of_window: usize,
    pub aggregation_duration_ms: f64,
}

fn malformed_message(count: usize) -> String {
    format!(
        "{count} malformed or inconsistent usage record(s) were skipped; usage may be incomplete."
    )
}

#[allow(clippy::too_many_arguments)]
fn source_json(
    source: &AggregateSource,
    status: &str,
    scanned_files: usize,
    skipped_files: usize,
    malformed_records: usize,
    distinct_sessions: usize,
    message: Option<String>,
    refreshing: bool,
) -> Value {
    let mut fingerprint = serde_json::Map::new();
    fingerprint.insert(
        "hostId".to_owned(),
        Value::from(source.host_id.clone().unwrap_or_default()),
    );
    fingerprint.insert("provider".to_owned(), Value::from(source.provider.clone()));
    fingerprint.insert(
        "resolvedHomePath".to_owned(),
        Value::from(source.dir.clone()),
    );
    fingerprint.insert("volumeId".to_owned(), Value::from(source.volume_id.clone()));
    if let Some(physical) = &source.physical_source_id {
        fingerprint.insert("physicalSourceId".to_owned(), Value::from(physical.clone()));
    }

    let mut object = serde_json::Map::new();
    object.insert("fingerprint".to_owned(), Value::Object(fingerprint));
    object.insert("status".to_owned(), Value::from(status));
    object.insert("scannedFiles".to_owned(), Value::from(scanned_files));
    object.insert("skippedFiles".to_owned(), Value::from(skipped_files));
    object.insert(
        "malformedRecords".to_owned(),
        Value::from(malformed_records),
    );
    object.insert(
        "distinctSessions".to_owned(),
        Value::from(distinct_sessions),
    );
    object.insert(
        "message".to_owned(),
        message.map_or(Value::Null, Value::from),
    );
    if refreshing {
        object.insert("refreshing".to_owned(), Value::from(true));
    }
    Value::Object(object)
}

/// Aggregate already-collected transcript and external source rows in source ordinal order.
/// `files` must include retained deleted transcript rows in their cache-order tail position.
pub fn aggregate_sources(
    mut sources: Vec<AggregateSource>,
    input: &UsageAggregateInput,
    rates: &RateTable,
    overrides: &RateTable,
    aliases: &HashMap<String, String>,
    from_memory: bool,
) -> AggregationOutput {
    let started = Instant::now();
    sources.sort_by_key(|source| source.ordinal);

    // Shared-session discovery precedes row filtering, matching scanSummary's allFiles pass.
    let mut all_files = Vec::<(usize, &AggregateFile)>::new();
    for (source_index, source) in sources.iter().enumerate() {
        for file in source.files.iter().flatten() {
            all_files.push((source_index, file));
        }
    }
    let mut first_file = HashMap::<&str, usize>::new();
    let mut shared_sessions = HashSet::<String>::new();
    for (file_index, (source_index, file)) in all_files.iter().enumerate() {
        let provider = &sources[*source_index].provider;
        if provider != "codex" {
            continue;
        }
        let mut local = HashSet::<&str>::new();
        for record in &file.records {
            if !record.session_id.is_empty() {
                local.insert(record.session_id.as_str());
            }
        }
        for session in local {
            match first_file.get(session) {
                None => {
                    first_file.insert(session, file_index);
                }
                Some(first) if *first != file_index => {
                    shared_sessions.insert(session.to_owned());
                }
                _ => {}
            }
        }
    }

    let mut aggregator = UsageAggregator::new(input, rates, overrides, aliases);
    let mut source_values = Vec::with_capacity(sources.len());
    for source in &sources {
        let mut scanned_files = 0usize;
        let mut skipped_files = 0usize;
        let mut malformed_records = 0usize;
        let mut session_ids = HashSet::<String>::new();
        let mut counted = false;

        for file in source.files.iter().flatten() {
            let malformed = file
                .malformed_records
                .iter()
                .copied()
                .filter(|timestamp| in_window(input, *timestamp))
                .collect::<Vec<_>>();
            if let Some(rollup) = &file.rollup {
                // Rollup-eligible file: isolated by construction, so merging its pre-aggregated
                // partial buckets is exact. The relevance test mirrors the row path's
                // keyed-or-in-window file filter using pre-filter file facts.
                let relevant = rollup.has_dedupe_key
                    || rollup.raw_days.iter().any(|day| {
                        input.resolution == "hour"
                            || (*day >= input.since_day && *day <= input.until_day)
                    });
                if !relevant && malformed.is_empty() {
                    continue;
                }
                malformed_records += malformed.len();
                if !relevant {
                    skipped_files += 1;
                    continue;
                }
                scanned_files += 1;
                for bucket in &rollup.buckets {
                    if aggregator.add_rollup_bucket(&source.provider, &source.dir, bucket) {
                        counted = true;
                        for session in &bucket.totals.sessions {
                            session_ids.insert(session.clone());
                        }
                    }
                }
                continue;
            }
            let records = file
                .records
                .iter()
                .filter(|record| {
                    record.dedupe_key.is_some() || in_window(input, record.timestamp_ms)
                })
                .collect::<Vec<_>>();
            if records.is_empty() && malformed.is_empty() {
                continue;
            }
            malformed_records += malformed.len();
            if records.is_empty() {
                skipped_files += 1;
                continue;
            }
            scanned_files += 1;
            let mut event_occurrences = HashMap::<String, usize>::new();
            for record in records {
                let mut usage_record = record.clone();
                if source.provider == "codex" && shared_sessions.contains(&record.session_id) {
                    let key = event_identity_key(record);
                    let occurrence = event_occurrences.get(&key).copied().unwrap_or(0) + 1;
                    event_occurrences.insert(key.clone(), occurrence);
                    usage_record.dedupe_key = Some(format!("{key}:{occurrence}"));
                }
                if aggregator.add(&usage_record, &source.dir) {
                    counted = true;
                    if !record.session_id.is_empty() {
                        session_ids.insert(record.session_id.clone());
                    }
                }
            }
        }

        let source_message = source.message.clone().or_else(|| {
            (source.live_files_missing)
                .then(|| "No transcript directory on this environment.".to_owned())
        });
        let status = if source.live_files_missing && scanned_files == 0 {
            "missing"
        } else if malformed_records > 0 {
            match source.status.as_deref() {
                None | Some("ok") => "partial",
                Some(status) if status == "partial" || status == "failed" => status,
                Some(_) => "partial",
            }
        } else if source.live_files_missing {
            // Retained deleted rows still count as usable history; as in the TypeScript pipeline,
            // the synthesized missing state only applies when there is nothing usable left.
            "ok"
        } else {
            source.status.as_deref().unwrap_or("ok")
        };
        let message = if malformed_records > 0 {
            let warning = malformed_message(malformed_records);
            [source_message.unwrap_or_default(), warning]
                .into_iter()
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join(" ")
        } else {
            source_message.unwrap_or_default()
        };
        let refreshing = source.refreshing || (from_memory && counted && source.transcript);
        source_values.push(source_json(
            source,
            status,
            scanned_files,
            skipped_files,
            malformed_records,
            session_ids.len(),
            (!message.is_empty()).then_some(message),
            refreshing,
        ));
    }

    let (buckets, duplicates_dropped, out_of_window) = aggregator.finish();
    AggregationOutput {
        buckets,
        sources: source_values,
        duplicates_dropped,
        out_of_window,
        aggregation_duration_ms: started.elapsed().as_secs_f64() * 1000.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn timezone_formats_dst_and_half_hour_zones() {
        assert_eq!(
            usage_day("UTC", 1785578400000.0).as_deref(),
            Some("2026-08-01")
        );
        assert_eq!(
            usage_day("Australia/Lord_Howe", 1785578400000.0).as_deref(),
            Some("2026-08-01")
        );
        assert_eq!(
            usage_day("not/a-zone", 1785578400000.0).as_deref(),
            Some("2026-08-01")
        );
    }

    #[test]
    fn aliases_drop_cycles_but_resolve_terminal_chains() {
        let aliases = resolve_model_aliases(Some(&json!({
            "a": "b",
            "b": "c",
            "cycle-a": "cycle-b",
            "cycle-b": "cycle-a"
        })));
        assert_eq!(aliases.get("a"), Some(&"c".to_owned()));
        assert_eq!(aliases.get("b"), Some(&"c".to_owned()));
        assert!(!aliases.contains_key("cycle-a"));
        assert!(!aliases.contains_key("cycle-b"));
    }
}
