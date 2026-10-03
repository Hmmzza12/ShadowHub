use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    Unchanged,
    Upload,
    Download,
    Conflict,
    DeletedRemotely,
}

/// Compare acknowledged head pairs, never wall-clock order. A caller must fetch
/// remote state again before execution; uploads additionally use server head CAS.
pub fn decide(
    local: Option<&str>,
    remote: Option<&str>,
    baseline_local: Option<&str>,
    baseline_remote: Option<&str>,
    identical: bool,
) -> Decision {
    if remote.is_none() && baseline_remote.is_some() {
        return Decision::DeletedRemotely;
    }
    if identical || (local == baseline_local && remote == baseline_remote) {
        return Decision::Unchanged;
    }
    match (local != baseline_local, remote != baseline_remote) {
        (true, false) => {
            if local.is_some() {
                Decision::Upload
            } else {
                Decision::Download
            }
        }
        (false, true) => Decision::Download,
        (true, true) => Decision::Conflict,
        (false, false) => Decision::Unchanged,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn baseline_pairs_detect_divergence_without_clocks() {
        assert_eq!(decide(None, None, None, None, false), Decision::Unchanged);
        assert_eq!(decide(Some("a"), None, None, None, false), Decision::Upload);
        assert_eq!(
            decide(None, Some("a"), None, None, false),
            Decision::Download
        );
        assert_eq!(
            decide(
                Some("local-next"),
                Some("remote-next"),
                Some("base-local"),
                Some("base-remote"),
                false
            ),
            Decision::Conflict
        );
        assert_eq!(
            decide(
                Some("local-next"),
                Some("remote-next"),
                Some("base-local"),
                Some("base-remote"),
                true
            ),
            Decision::Unchanged
        );
        assert_eq!(
            decide(Some("a"), None, Some("a"), Some("remote"), false),
            Decision::DeletedRemotely
        );
        assert_eq!(
            decide(Some("a"), Some("b"), Some("a"), Some("b"), false),
            Decision::Unchanged
        );
    }
}
