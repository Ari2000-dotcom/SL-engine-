//! Risk limits the admin configures. Resolution order:
//! client+segment, client+ALL, global+segment, global+ALL, then built-in defaults.

use crate::model::{Product, Segment};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RiskMode {
    /// Maximum loss distance as % of average price.
    Pct,
    /// Maximum loss per leg in rupees.
    Rupee,
    /// Maximum loss distance in premium points per unit (trigger minus fill price).
    Points,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RiskSetting {
    pub mode: RiskMode,
    pub max_pct: f64,
    pub max_rupee: f64,
    /// The limit in Points mode. Missing in older saved settings.
    #[serde(default)]
    pub max_points: f64,
    /// How far past the limit a stop may sit before it is flagged, in the mode's own unit
    /// (percentage points, rupees or premium points). A 60% rule with 2 of drift accepts 61.5%, flags 65%.
    #[serde(default = "default_drift")]
    pub drift: f64,
    pub grace_sec: i64,
    /// The only product type orders may use (e.g. carry forward). None allows any.
    /// Missing in older saved settings, which then allow any.
    #[serde(default)]
    pub product: Option<Product>,
}

fn default_drift() -> f64 {
    2.0
}

impl RiskSetting {
    /// The configured limit in the active mode's unit.
    pub fn limit(&self) -> f64 {
        match self.mode {
            RiskMode::Pct => self.max_pct,
            RiskMode::Rupee => self.max_rupee,
            RiskMode::Points => self.max_points,
        }
    }

    /// The drift, made safe: never negative, never NaN.
    pub fn drift(&self) -> f64 {
        if self.drift.is_finite() { self.drift.max(0.0) } else { 0.0 }
    }

    /// Whether an order with this product type follows the rule.
    pub fn allows(&self, product: Product) -> bool {
        self.product.map_or(true, |p| p == product)
    }
}

impl Default for RiskSetting {
    fn default() -> Self {
        RiskSetting {
            mode: RiskMode::Pct,
            max_pct: 40.0,
            max_rupee: 25_000.0,
            max_points: 50.0,
            drift: default_drift(),
            grace_sec: 15,
            product: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RiskRule {
    /// None = global.
    pub client_id: Option<String>,
    /// None = all segments.
    pub segment: Option<Segment>,
    pub setting: RiskSetting,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RiskBook {
    pub rules: Vec<RiskRule>,
}

impl RiskBook {
    pub fn resolve(&self, client_id: &str, segment: Segment) -> RiskSetting {
        let find = |client: Option<&str>, seg: Option<Segment>| {
            self.rules
                .iter()
                .find(|r| r.client_id.as_deref() == client && r.segment == seg)
                .map(|r| r.setting)
        };
        find(Some(client_id), Some(segment))
            .or_else(|| find(Some(client_id), None))
            .or_else(|| find(None, Some(segment)))
            .or_else(|| find(None, None))
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rule(client: Option<&str>, seg: Option<Segment>, pct: f64) -> RiskRule {
        RiskRule {
            client_id: client.map(str::to_string),
            segment: seg,
            setting: RiskSetting { max_pct: pct, ..RiskSetting::default() },
        }
    }

    #[test]
    fn most_specific_rule_wins() {
        let book = RiskBook {
            rules: vec![
                rule(None, None, 1.0),
                rule(None, Some(Segment::Opt), 2.0),
                rule(Some("c1"), None, 3.0),
                rule(Some("c1"), Some(Segment::Opt), 4.0),
            ],
        };
        assert_eq!(book.resolve("c1", Segment::Opt).max_pct, 4.0);
        assert_eq!(book.resolve("c1", Segment::Fut).max_pct, 3.0);
        assert_eq!(book.resolve("c2", Segment::Opt).max_pct, 2.0);
        assert_eq!(book.resolve("c2", Segment::Eq).max_pct, 1.0);
    }

    #[test]
    fn product_rule_allows_only_that_product() {
        let any = RiskSetting::default();
        assert!(any.allows(Product::Intraday) && any.allows(Product::Carryforward));
        let cf = RiskSetting { product: Some(Product::Carryforward), ..RiskSetting::default() };
        assert!(cf.allows(Product::Carryforward));
        assert!(!cf.allows(Product::Intraday));
    }

    #[test]
    fn older_settings_without_product_allow_any() {
        let s: RiskSetting = serde_json::from_str(r#"{"mode":"PCT","max_pct":40,"max_rupee":25000,"grace_sec":15}"#).unwrap();
        assert_eq!(s.product, None);
    }

    #[test]
    fn older_settings_get_the_default_drift() {
        let s: RiskSetting = serde_json::from_str(r#"{"mode":"PCT","max_pct":60,"max_rupee":25000,"grace_sec":15}"#).unwrap();
        assert_eq!(s.drift, 2.0);
        assert_eq!(s.max_points, 0.0);
    }

    #[test]
    fn falls_back_to_defaults() {
        assert_eq!(RiskBook::default().resolve("x", Segment::Eq), RiskSetting::default());
    }
}
