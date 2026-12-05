//! Billing is authenticated on the server. No payment credentials or entitlement cache here.
use super::{service::CloudService, transport::Result};
use reqwest::Method;
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BillingAction {
    Checkout,
    Portal,
    Cancel,
    Resume,
    Switch,
    Preview,
    Reconcile,
}
/// The four plan keys the Worker sells (tier and interval); anything else is refused here.
fn valid_plan(plan: &str) -> bool {
    matches!(
        plan,
        "cloud_monthly" | "cloud_yearly" | "plus_monthly" | "plus_yearly"
    )
}
impl BillingAction {
    fn path(&self) -> &'static str {
        match self {
            Self::Checkout => "/v1/billing/checkout",
            Self::Portal => "/v1/billing/portal",
            Self::Cancel => "/v1/billing/cancel",
            Self::Resume => "/v1/billing/resume",
            Self::Switch => "/v1/billing/switch",
            Self::Preview => "/v1/billing/preview",
            Self::Reconcile => "/v1/billing/reconcile",
        }
    }
}
impl CloudService {
    pub async fn billing_read(&self, plans: bool) -> Result<Value> {
        self.require_cloud()?;
        let (_, credentials, remote) = self.connection().await?;
        remote
            .json(
                Method::GET,
                if plans {
                    "/v1/billing/plans"
                } else {
                    "/v1/billing/status"
                },
                Some(&credentials.token),
                None::<&Value>,
            )
            .await
    }
    pub async fn billing_action(
        &self,
        action: BillingAction,
        plan: Option<String>,
        version: Option<String>,
        confirmed: bool,
    ) -> Result<Value> {
        self.require_cloud()?;
        if !confirmed && !matches!(action, BillingAction::Preview | BillingAction::Reconcile) {
            return Err("billing_confirmation_required".into());
        }
        if plan.as_deref().is_some_and(|p| !valid_plan(p))
            || version.as_ref().is_some_and(|v| v.len() > 64)
        {
            return Err("billing_invalid_request".into());
        }
        let _guard = self.gate.try_lock().map_err(|_| "cloud_busy")?;
        let (_, credentials, remote) = self.connection().await?;
        let response: Value = remote
            .json(
                Method::POST,
                action.path(),
                Some(&credentials.token),
                Some(&json!({"plan":plan,"version":version,"confirmed":confirmed})),
            )
            .await?;
        if matches!(action, BillingAction::Checkout | BillingAction::Portal) {
            let url = response["url"]
                .as_str()
                .ok_or("billing_invalid_browser_url")?;
            let environment = response["environment"]
                .as_str()
                .ok_or("billing_invalid_browser_url")?;
            if remote.loopback() && environment != "sandbox" {
                return Err("billing_environment_mismatch".into());
            }
            let validated = crate::infrastructure::billing_browser::validate(
                url,
                environment,
                matches!(action, BillingAction::Portal),
            )?;
            // Never return the ephemeral portal token into React/query caches or logs.
            tokio::task::spawn_blocking(move || {
                crate::infrastructure::billing_browser::open(&validated)
            })
            .await
            .map_err(|_| "billing_browser_unavailable")??;
            return Ok(json!({"opened":true}));
        }
        Ok(response)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn billing_commands_are_closed_not_arbitrary_routes() {
        assert!(serde_json::from_str::<BillingAction>("\"../../dev/entitlement\"").is_err());
        assert_eq!(
            serde_json::from_str::<BillingAction>("\"checkout\"")
                .unwrap()
                .path(),
            "/v1/billing/checkout"
        );
    }
    #[test]
    fn only_the_four_plan_keys_are_accepted() {
        for plan in [
            "cloud_monthly",
            "cloud_yearly",
            "plus_monthly",
            "plus_yearly",
        ] {
            assert!(valid_plan(plan), "{plan}");
        }
        for plan in ["monthly", "yearly", "plus", "", "cloud_monthly ", "pri_x"] {
            assert!(!valid_plan(plan), "{plan}");
        }
    }
}
