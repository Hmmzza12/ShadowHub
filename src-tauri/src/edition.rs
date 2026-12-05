//! Which build this is. The friends' beta (0.9) has no paid Cloud: every Cloud, sign-in and
//! billing path refuses before any network call, while all local features stay on. The
//! build chooses the edition (`--features beta`); services receive it as a value so the
//! refusal is covered by ordinary tests.

/// The error code every closed Cloud path answers with; the page words it.
pub const CLOUD_CLOSED: &str = "cloud_beta_closed";

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum Edition {
    #[default]
    Standard,
    Beta,
}

impl Edition {
    /// The edition this binary was built as.
    pub const fn current() -> Self {
        if cfg!(feature = "beta") {
            Self::Beta
        } else {
            Self::Standard
        }
    }

    pub const fn is_beta(self) -> bool {
        matches!(self, Self::Beta)
    }

    /// False in the beta: nothing may reach the Cloud Worker, the identity provider or Paddle.
    pub const fn cloud_enabled(self) -> bool {
        !self.is_beta()
    }

    pub const fn name(self) -> &'static str {
        match self {
            Self::Standard => "standard",
            Self::Beta => "beta",
        }
    }

    /// The native window title.
    pub const fn window_title(self) -> &'static str {
        match self {
            Self::Standard => "SHADOW HUB",
            Self::Beta => "SHADOW HUB Beta",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_beta_closes_cloud_and_says_so_in_the_title() {
        assert!(Edition::Standard.cloud_enabled());
        assert!(!Edition::Beta.cloud_enabled());
        assert_eq!(Edition::Standard.window_title(), "SHADOW HUB");
        assert_eq!(Edition::Beta.window_title(), "SHADOW HUB Beta");
        assert_eq!(Edition::default(), Edition::Standard);
    }

    #[test]
    fn this_binary_is_what_the_feature_says() {
        assert_eq!(Edition::current().is_beta(), cfg!(feature = "beta"));
    }
}
