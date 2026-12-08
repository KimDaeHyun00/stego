//! TypeScript `usagePricing.ts` semantics for the usage daemon data plane.
//!
//! The implementation intentionally preserves JavaScript insertion order and binary64 operation
//! ordering. Rate-table lookup is accounting logic, not a schema migration opportunity.

use std::collections::{HashMap, HashSet};

use serde_json::Value;
use transcript_scan::UsageSpeed;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TokenRates {
    pub input_cost_per_token: f64,
    pub output_cost_per_token: f64,
    pub cache_read_cost_per_token: f64,
    pub cache_creation_cost_per_token: f64,
    pub cache_creation1h_cost_per_token: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SpeedRates {
    pub standard: TokenRates,
    pub fast: Option<TokenRates>,
    pub ultrafast: Option<TokenRates>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ContextTier {
    pub threshold_tokens: f64,
    pub rate: SpeedRates,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ModelRate {
    pub speed: SpeedRates,
    /// Sorted by descending threshold, matching `parseRateTable`.
    pub context_tiers: Vec<ContextTier>,
}

/// Insertion-ordered rate table. Object order in the LiteLLM document is observable through the
/// alias-merge pass, so a hash-only table would not reproduce the TypeScript oracle.
#[derive(Debug, Clone, Default)]
pub struct RateTable {
    entries: Vec<(String, ModelRate)>,
    indices: HashMap<String, usize>,
}

impl RateTable {
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    pub fn get(&self, key: &str) -> Option<&ModelRate> {
        self.indices.get(key).map(|index| &self.entries[*index].1)
    }

    pub fn insert(&mut self, key: String, rate: ModelRate) {
        if let Some(index) = self.indices.get(&key).copied() {
            self.entries[index].1 = rate;
        } else {
            self.indices.insert(key.clone(), self.entries.len());
            self.entries.push((key, rate));
        }
    }

    pub fn contains_key(&self, key: &str) -> bool {
        self.indices.contains_key(key)
    }

    pub fn iter(&self) -> impl Iterator<Item = (&str, &ModelRate)> {
        self.entries.iter().map(|(key, rate)| (key.as_str(), rate))
    }
}

fn finite_number(value: Option<&Value>) -> Option<f64> {
    value
        .and_then(Value::as_f64)
        .filter(|number| number.is_finite())
}

fn entry_number(entry: &serde_json::Map<String, Value>, key: &str) -> Option<f64> {
    finite_number(entry.get(key))
}

fn token_rates_field(rates: &TokenRates, field: TokenRatesField) -> f64 {
    match field {
        TokenRatesField::CacheRead => rates.cache_read_cost_per_token,
        TokenRatesField::CacheCreation => rates.cache_creation_cost_per_token,
        TokenRatesField::CacheCreation1h => rates.cache_creation1h_cost_per_token,
    }
}

#[derive(Clone, Copy)]
enum TokenRatesField {
    CacheRead,
    CacheCreation,
    CacheCreation1h,
}

fn read_token_rates(
    entry: &serde_json::Map<String, Value>,
    suffix: &str,
    standard: Option<&TokenRates>,
    output_fallback: Option<f64>,
) -> Option<TokenRates> {
    let input = entry_number(entry, &format!("input_cost_per_token{suffix}"))?;
    let output =
        entry_number(entry, &format!("output_cost_per_token{suffix}")).or(output_fallback)?;
    let cache_rate = |name: &str, field: TokenRatesField, fallback: f64| {
        entry_number(entry, &format!("{name}{suffix}")).unwrap_or_else(|| {
            if let Some(standard) = standard.filter(|standard| standard.input_cost_per_token > 0.0)
            {
                (token_rates_field(standard, field) / standard.input_cost_per_token) * input
            } else {
                fallback
            }
        })
    };
    let cache_creation = cache_rate(
        "cache_creation_input_token_cost",
        TokenRatesField::CacheCreation,
        input,
    );
    Some(TokenRates {
        input_cost_per_token: input,
        output_cost_per_token: output,
        cache_read_cost_per_token: cache_rate(
            "cache_read_input_token_cost",
            TokenRatesField::CacheRead,
            input,
        ),
        cache_creation_cost_per_token: cache_creation,
        cache_creation1h_cost_per_token: cache_rate(
            "cache_creation_input_token_cost_above_1hr",
            TokenRatesField::CacheCreation1h,
            cache_creation,
        ),
    })
}

fn scale_token_rates(rates: TokenRates, multiple: f64) -> TokenRates {
    TokenRates {
        input_cost_per_token: rates.input_cost_per_token * multiple,
        output_cost_per_token: rates.output_cost_per_token * multiple,
        cache_read_cost_per_token: rates.cache_read_cost_per_token * multiple,
        cache_creation_cost_per_token: rates.cache_creation_cost_per_token * multiple,
        cache_creation1h_cost_per_token: rates.cache_creation1h_cost_per_token * multiple,
    }
}

fn fast_multiplier(entry: &serde_json::Map<String, Value>) -> Option<f64> {
    let specific = entry.get("provider_specific_entry")?.as_object()?;
    let fast = finite_number(specific.get("fast"))?;
    (fast > 0.0).then_some(fast)
}

fn read_speed_rates(
    entry: &serde_json::Map<String, Value>,
    standard: TokenRates,
    suffix: &str,
) -> SpeedRates {
    let multiple = fast_multiplier(entry);
    SpeedRates {
        standard,
        fast: match multiple {
            Some(multiple) => Some(scale_token_rates(standard, multiple)),
            None => read_token_rates(entry, &format!("{suffix}_priority"), Some(&standard), None),
        },
        ultrafast: read_token_rates(entry, &format!("{suffix}_ultrafast"), Some(&standard), None),
    }
}

fn context_threshold_from_key(key: &str) -> Option<String> {
    let rest = key.strip_prefix("input_cost_per_token_above_")?;
    let marker = rest.find("k_tokens")?;
    let digits = &rest[..marker];
    if digits.is_empty() || digits.len() > 7 || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let suffix = &rest[marker + "k_tokens".len()..];
    matches!(suffix, "" | "_priority" | "_ultrafast").then(|| digits.to_owned())
}

fn read_context_tiers(
    entry: &serde_json::Map<String, Value>,
    base: TokenRates,
) -> Vec<ContextTier> {
    let mut thresholds = Vec::<String>::new();
    let mut seen = HashSet::new();
    for key in entry.keys() {
        if let Some(threshold) = context_threshold_from_key(key)
            && seen.insert(threshold.clone())
        {
            thresholds.push(threshold);
        }
    }
    let mut tiers = thresholds
        .into_iter()
        .map(|threshold| {
            let suffix = format!("_above_{threshold}k_tokens");
            let standard = read_token_rates(
                entry,
                &suffix,
                Some(&base),
                Some(base.output_cost_per_token),
            )
            .unwrap_or(base);
            ContextTier {
                threshold_tokens: threshold.parse::<f64>().unwrap_or(0.0) * 1000.0,
                rate: read_speed_rates(entry, standard, &suffix),
            }
        })
        .collect::<Vec<_>>();
    tiers.sort_by(|a, b| b.threshold_tokens.total_cmp(&a.threshold_tokens));
    tiers
}

const FIRST_PARTY_PROVIDERS: &[&str] = &[
    "anthropic",
    "deepseek",
    "gemini",
    "meta",
    "mistral",
    "openai",
    "xai",
];

fn normalize_rate_key(model: &str) -> String {
    model.trim().to_lowercase()
}

fn bare_model_name(key: &str) -> &str {
    key.rsplit_once('/').map_or(key, |(_, bare)| bare)
}

fn bedrock_base_model_name(key: &str) -> &str {
    key.strip_prefix("anthropic.").unwrap_or(key)
}

fn strip_variant_suffix(key: &str) -> &str {
    key.split_once('[').map_or(key, |(base, _)| base)
}

const UNPRICEABLE_MODELS: &[&str] = &[
    "<synthetic>",
    "synthetic",
    "opus",
    "sonnet",
    "haiku",
    "fable",
];

fn same_token_rates(a: Option<TokenRates>, b: Option<TokenRates>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => {
            a.input_cost_per_token == b.input_cost_per_token
                && a.output_cost_per_token == b.output_cost_per_token
                && a.cache_read_cost_per_token == b.cache_read_cost_per_token
                && a.cache_creation_cost_per_token == b.cache_creation_cost_per_token
                && a.cache_creation1h_cost_per_token == b.cache_creation1h_cost_per_token
        }
        _ => false,
    }
}

fn speed_from_parts(
    standard: TokenRates,
    fast: Option<TokenRates>,
    ultrafast: Option<TokenRates>,
) -> SpeedRates {
    SpeedRates {
        standard,
        fast,
        ultrafast,
    }
}

fn merge_speed_rates(a: &SpeedRates, b: &SpeedRates) -> Option<SpeedRates> {
    let fast = a.fast.or(b.fast);
    let ultrafast = a.ultrafast.or(b.ultrafast);
    if !same_token_rates(Some(a.standard), Some(b.standard))
        || !same_token_rates(fast, b.fast.or(fast))
        || !same_token_rates(ultrafast, b.ultrafast.or(ultrafast))
    {
        return None;
    }
    Some(speed_from_parts(a.standard, fast, ultrafast))
}

fn merge_context_tiers(a: &[ContextTier], b: &[ContextTier]) -> Option<Vec<ContextTier>> {
    if a.is_empty() {
        return Some(b.to_vec());
    }
    if b.is_empty() {
        return Some(a.to_vec());
    }
    if a.len() != b.len() {
        return None;
    }
    let mut merged = Vec::with_capacity(a.len());
    for (tier, other) in a.iter().zip(b.iter()) {
        let rate = merge_speed_rates(&tier.rate, &other.rate)?;
        if tier.threshold_tokens != other.threshold_tokens {
            return None;
        }
        merged.push(ContextTier {
            threshold_tokens: tier.threshold_tokens,
            rate,
        });
    }
    Some(merged)
}

fn merge_alias_rate(a: &ModelRate, b: &ModelRate) -> Option<ModelRate> {
    let speed = merge_speed_rates(&a.speed, &b.speed)?;
    let context_tiers = merge_context_tiers(&a.context_tiers, &b.context_tiers)?;
    Some(ModelRate {
        speed,
        context_tiers,
    })
}

/// Port of `parseRateTable`: rows missing input or output pricing are dropped rather than
/// allowing usage cost to be understated.
pub fn parse_rate_table(document: &Value) -> RateTable {
    let mut table = RateTable::default();
    let Some(object) = document.as_object() else {
        return table;
    };
    for (name, raw) in object {
        let Some(entry) = raw.as_object() else {
            continue;
        };
        let Some(standard) = read_token_rates(entry, "", None, None) else {
            continue;
        };
        let key = normalize_rate_key(name);
        if key.is_empty() {
            continue;
        }
        table.insert(
            key,
            ModelRate {
                speed: read_speed_rates(entry, standard, ""),
                context_tiers: read_context_tiers(entry, standard),
            },
        );
    }

    struct AliasCandidate {
        rate: Option<ModelRate>,
        first_party: bool,
    }
    let mut aliases = Vec::<(String, AliasCandidate)>::new();
    let mut alias_indices = HashMap::<String, usize>::new();
    for (key, rate) in table.iter() {
        let slash = key.find('/');
        let alias = if slash.is_none() {
            bedrock_base_model_name(key)
        } else {
            bare_model_name(key)
        };
        if alias.is_empty() || alias == key || table.contains_key(alias) {
            continue;
        }
        let first_party = slash.is_some_and(|slash| {
            FIRST_PARTY_PROVIDERS
                .iter()
                .any(|provider| *provider == &key[..slash])
        });
        match alias_indices.get(alias).copied() {
            None => {
                alias_indices.insert(alias.to_owned(), aliases.len());
                aliases.push((
                    alias.to_owned(),
                    AliasCandidate {
                        rate: Some(rate.clone()),
                        first_party,
                    },
                ));
            }
            Some(index) => {
                let held = &mut aliases[index].1;
                if first_party && !held.first_party {
                    *held = AliasCandidate {
                        rate: Some(rate.clone()),
                        first_party,
                    };
                } else if held.rate.is_some() && first_party == held.first_party {
                    let merged = merge_alias_rate(held.rate.as_ref().expect("checked"), rate);
                    held.rate = merged;
                }
            }
        }
    }
    for (alias, candidate) in aliases {
        if let Some(rate) = candidate.rate {
            table.insert(alias, rate);
        }
    }
    table
}

pub fn lookup_rate<'a>(table: &'a RateTable, model: &str) -> Option<&'a ModelRate> {
    let normalized = normalize_rate_key(model);
    let key = strip_variant_suffix(&normalized);
    let bare_name = bare_model_name(key);
    if bare_name.is_empty() || UNPRICEABLE_MODELS.contains(&bare_name) {
        return None;
    }
    table.get(key)
}

pub fn is_unlisted_model(table: &RateTable, model: &str) -> bool {
    let normalized = normalize_rate_key(model);
    let bare_name = bare_model_name(strip_variant_suffix(&normalized));
    !bare_name.is_empty()
        && !UNPRICEABLE_MODELS.contains(&bare_name)
        && lookup_rate(table, model).is_none()
}

/// Settings overrides use exact model keys after trimming; unlike LiteLLM names they are not
/// case-normalized because `priceUsageWithCacheSavings` looks them up before normalization.
pub fn create_override_rate_table(overrides: &Value) -> RateTable {
    let mut table = RateTable::default();
    let Some(object) = overrides.as_object() else {
        return table;
    };
    for (model, prices) in object {
        let Some(prices) = prices.as_object() else {
            continue;
        };
        let input =
            entry_number(prices, "inputCostPerMillionTokens").unwrap_or(f64::NAN) / 1_000_000.0;
        let output =
            entry_number(prices, "outputCostPerMillionTokens").unwrap_or(f64::NAN) / 1_000_000.0;
        let cache_creation = entry_number(prices, "cacheWriteCostPerMillionTokens")
            .or_else(|| entry_number(prices, "inputCostPerMillionTokens"))
            .unwrap_or(f64::NAN)
            / 1_000_000.0;
        table.insert(
            model.trim().to_owned(),
            ModelRate {
                speed: SpeedRates {
                    standard: TokenRates {
                        input_cost_per_token: input,
                        output_cost_per_token: output,
                        cache_read_cost_per_token: entry_number(
                            prices,
                            "cacheReadCostPerMillionTokens",
                        )
                        .or_else(|| entry_number(prices, "inputCostPerMillionTokens"))
                        .unwrap_or(f64::NAN)
                            / 1_000_000.0,
                        cache_creation_cost_per_token: cache_creation,
                        cache_creation1h_cost_per_token: cache_creation,
                    },
                    fast: None,
                    ultrafast: None,
                },
                context_tiers: Vec::new(),
            },
        );
    }
    table
}

#[derive(Debug, Clone, Copy)]
pub struct PricingTotals {
    pub uncached_input_tokens: f64,
    pub cached_input_tokens: f64,
    pub cache_creation_tokens: f64,
    pub output_tokens: f64,
}

pub struct PricingRecord<'a> {
    pub model: &'a str,
    pub rate_model: Option<&'a str>,
    pub totals: PricingTotals,
    pub cache_creation1h_tokens: Option<f64>,
    pub speed: UsageSpeed,
    pub model_calls: Option<f64>,
    pub reported_cost_usd: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct CategoryCost {
    pub input: f64,
    pub cache_read: f64,
    pub cache_write: f64,
    pub output: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CostSource {
    ProviderReported,
    ModelPriced,
    Unpriced,
}

impl CostSource {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ProviderReported => "providerReported",
            Self::ModelPriced => "modelPriced",
            Self::Unpriced => "unpriced",
        }
    }
}

pub struct PricedUsageWithSavings {
    pub cost_usd: f64,
    pub cost_source: CostSource,
    pub category_cost_usd: Option<CategoryCost>,
    pub speed_premium_usd: f64,
    pub cache_savings_usd: f64,
}

fn prompt_tokens(totals: PricingTotals) -> f64 {
    totals.uncached_input_tokens + totals.cached_input_tokens + totals.cache_creation_tokens
}

fn rates_at(
    rate: &ModelRate,
    speed: UsageSpeed,
    totals: PricingTotals,
    model_calls: Option<f64>,
) -> TokenRates {
    let prompt = prompt_tokens(totals) / model_calls.unwrap_or(1.0).max(1.0);
    let tier = rate
        .context_tiers
        .iter()
        .find(|tier| prompt > tier.threshold_tokens)
        .map(|tier| &tier.rate);
    match speed {
        UsageSpeed::Standard => tier.map_or(rate.speed.standard, |tier| tier.standard),
        UsageSpeed::Fast => tier
            .and_then(|tier| tier.fast)
            .or(rate.speed.fast)
            .unwrap_or_else(|| tier.map_or(rate.speed.standard, |tier| tier.standard)),
        UsageSpeed::Ultrafast => tier
            .and_then(|tier| tier.ultrafast)
            .or(rate.speed.ultrafast)
            .unwrap_or_else(|| tier.map_or(rate.speed.standard, |tier| tier.standard)),
    }
}

fn record_rate<'a>(table: &'a RateTable, record: &PricingRecord<'_>) -> Option<&'a ModelRate> {
    record
        .rate_model
        .and_then(|model| lookup_rate(table, model))
        .or_else(|| lookup_rate(table, record.model))
}

fn cost_by_category(record: &PricingRecord<'_>, rates: TokenRates) -> CategoryCost {
    let one_hour = record
        .cache_creation1h_tokens
        .unwrap_or(0.0)
        .min(record.totals.cache_creation_tokens);
    CategoryCost {
        input: record.totals.uncached_input_tokens * rates.input_cost_per_token,
        cache_read: record.totals.cached_input_tokens * rates.cache_read_cost_per_token,
        cache_write: (record.totals.cache_creation_tokens - one_hour)
            * rates.cache_creation_cost_per_token
            + one_hour * rates.cache_creation1h_cost_per_token,
        output: record.totals.output_tokens * rates.output_cost_per_token,
    }
}

fn sum_categories(cost: CategoryCost) -> f64 {
    cost.input + cost.cache_read + cost.cache_write + cost.output
}

/// Single-pass port of `priceUsageWithCacheSavings`, including provider-reported scaling and the
/// cache-savings/list-price distinction.
pub fn price_usage_with_cache_savings(
    table: &RateTable,
    record: &PricingRecord<'_>,
    overrides: Option<&RateTable>,
) -> PricedUsageWithSavings {
    let override_rate = overrides.and_then(|table| table.get(record.model.trim()));
    let reported = if override_rate.is_none()
        && record
            .reported_cost_usd
            .is_some_and(|cost| cost.is_finite())
    {
        record.reported_cost_usd
    } else {
        None
    };
    let unsplit = |cost_usd: f64, cost_source: CostSource, savings: f64| PricedUsageWithSavings {
        cost_usd,
        cost_source,
        category_cost_usd: None,
        speed_premium_usd: 0.0,
        cache_savings_usd: savings,
    };
    let rate = override_rate.or_else(|| record_rate(table, record));
    let Some(rate) = rate else {
        return match reported {
            None => unsplit(0.0, CostSource::Unpriced, 0.0),
            Some(reported) => unsplit(reported, CostSource::ProviderReported, 0.0),
        };
    };

    let effective_rates = rates_at(rate, record.speed, record.totals, record.model_calls);
    let savings = record.totals.cached_input_tokens
        * (effective_rates.input_cost_per_token - effective_rates.cache_read_cost_per_token);
    let list_cost = cost_by_category(record, effective_rates);
    let list_cost_usd = sum_categories(list_cost);
    if let Some(reported) = reported.filter(|_| list_cost_usd <= 0.0) {
        return unsplit(reported, CostSource::ProviderReported, savings);
    }
    let premium_usd = if record.speed == UsageSpeed::Standard {
        0.0
    } else {
        list_cost_usd
            - sum_categories(cost_by_category(
                record,
                rates_at(
                    rate,
                    UsageSpeed::Standard,
                    record.totals,
                    record.model_calls,
                ),
            ))
    };
    let scale = reported.map_or(1.0, |reported| reported / list_cost_usd);
    let cost_usd = reported.unwrap_or(list_cost_usd);
    PricedUsageWithSavings {
        cost_usd,
        cost_source: if reported.is_none() {
            CostSource::ModelPriced
        } else {
            CostSource::ProviderReported
        },
        category_cost_usd: Some(CategoryCost {
            input: list_cost.input * scale,
            cache_read: list_cost.cache_read * scale,
            cache_write: list_cost.cache_write * scale,
            output: list_cost.output * scale,
        }),
        speed_premium_usd: premium_usd * scale,
        cache_savings_usd: savings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_speed_and_context_rates() {
        let document = json!({
            "openai/test-model": {
                "input_cost_per_token": 0.000001,
                "output_cost_per_token": 0.000002,
                "cache_read_input_token_cost": 0.0000001,
                "input_cost_per_token_priority": 0.000002,
                "output_cost_per_token_priority": 0.000004,
                "input_cost_per_token_above_200k_tokens": 0.000003,
                "output_cost_per_token_above_200k_tokens": 0.000006
            }
        });
        let table = parse_rate_table(&document);
        let rate = lookup_rate(&table, "openai/test-model").expect("rate exists");
        assert_eq!(rate.context_tiers.len(), 1);
        assert_eq!(rate.context_tiers[0].threshold_tokens, 200_000.0);
        assert!(rate.speed.fast.is_some());
    }
}
