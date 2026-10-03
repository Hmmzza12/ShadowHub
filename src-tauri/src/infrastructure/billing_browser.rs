//! External browser boundary: only authenticated backend billing responses reach this module.
use reqwest::Url;
pub fn validate(value: &str, environment: &str, portal: bool) -> Result<Url, String> {
    let invalid = || "billing_invalid_browser_url".to_owned();
    let url = Url::parse(value).map_err(|_| invalid())?;
    if value.len() > 8192
        || value.chars().any(char::is_control)
        || url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || !matches!(environment, "sandbox" | "live")
    {
        return Err(invalid());
    }
    if portal {
        let host = if environment == "sandbox" {
            "sandbox-customer-portal.paddle.com"
        } else {
            "customer-portal.paddle.com"
        };
        if url.host_str() != Some(host) || url.port().is_some() {
            return Err(invalid());
        }
    } else {
        let pairs: Vec<_> = url.query_pairs().collect();
        if url.path() != "/checkout" || pairs.len() != 1 || pairs[0].0 != "_ptxn" {
            return Err(invalid());
        }
        let id = &pairs[0].1;
        if id.len() != 30
            || !id.starts_with("txn_")
            || !id[4..]
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        {
            return Err(invalid());
        }
    }
    Ok(url)
}
pub fn open(url: &Url) -> Result<(), String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::{Shell::ShellExecuteW, WindowsAndMessaging::SW_SHOWNORMAL};
        let uri: Vec<u16> = url.as_str().encode_utf16().chain(Some(0)).collect();
        let verb: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                uri.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize <= 32 {
            return Err("billing_browser_unavailable".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = url;
        Err("billing_browser_unsupported".into())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checkout_links_cannot_execute_commands_or_smuggle_parameters() {
        let good = "https://cloud.example/checkout?_ptxn=txn_00000000000000000000000001";
        assert!(validate(good, "sandbox", false).is_ok());
        for bad in [
            "javascript:alert(1)",
            "file:///C:/evil.exe",
            "https://user:pass@cloud.example/checkout",
            "https://cloud.example/checkout?_ptxn=txn_short",
            "https://cloud.example/checkout?_ptxn=txn_00000000000000000000000001&other=value",
        ] {
            assert!(validate(bad, "sandbox", false).is_err());
        }
        assert!(validate(&format!("{good}#secret"), "sandbox", false).is_err());
    }
    #[test]
    fn portal_hosts_and_environment_are_exact() {
        assert!(validate(
            "https://sandbox-customer-portal.paddle.com/cpl?token=test",
            "sandbox",
            true
        )
        .is_ok());
        for bad in [
            "https://sandbox-customer-portal.paddle.com.evil.test/",
            "https://customer-portal.paddle.com/",
            "https://sandbox-customer-portal.paddle.com:444/",
        ] {
            assert!(validate(bad, "sandbox", true).is_err());
        }
    }
}
