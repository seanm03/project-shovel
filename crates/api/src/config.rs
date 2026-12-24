//! Configuration and environment parsing for the Axum API adapter.

use std::fmt;
use std::time::Duration;

use toolboxd_core::limits::MAX_REQUEST_BODY_BYTES;

pub const DEFAULT_BIND_ADDR: &str = "127.0.0.1:3000";
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
pub const DEFAULT_MAX_CONCURRENCY: usize = 8;
pub const DEFAULT_RATE_LIMIT_PERIOD_SECONDS: u64 = 2;
pub const DEFAULT_RATE_LIMIT_BURST: u32 = 10;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConfigError {
    message: String,
}

impl ConfigError {
    fn new(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for ConfigError {}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiConfig {
    pub allowed_origins: Vec<String>,
    pub request_timeout: Duration,
    pub request_body_limit: usize,
    pub max_concurrency: usize,
    pub rate_limit_period_seconds: u64,
    pub rate_limit_burst: u32,
    pub trust_proxy: bool,
}

impl Default for ApiConfig {
    fn default() -> Self {
        Self {
            allowed_origins: Vec::new(),
            request_timeout: DEFAULT_REQUEST_TIMEOUT,
            request_body_limit: MAX_REQUEST_BODY_BYTES,
            max_concurrency: DEFAULT_MAX_CONCURRENCY,
            rate_limit_period_seconds: DEFAULT_RATE_LIMIT_PERIOD_SECONDS,
            rate_limit_burst: DEFAULT_RATE_LIMIT_BURST,
            trust_proxy: false,
        }
    }
}

impl ApiConfig {
    pub fn from_env() -> Result<Self, ConfigError> {
        let raw_origins = std::env::var("API_ALLOWED_ORIGINS").ok();
        let allowed_origins = parse_allowed_origins(raw_origins.as_deref())?;
        let config = Self {
            allowed_origins,
            ..Self::default()
        };
        config.validate()?;
        Ok(config)
    }

    pub fn validate(&self) -> Result<(), ConfigError> {
        if self.request_timeout.is_zero() {
            return Err(ConfigError::new(
                "request timeout must be greater than zero",
            ));
        }
        if self.request_body_limit == 0 {
            return Err(ConfigError::new(
                "request body limit must be greater than zero",
            ));
        }
        if self.max_concurrency == 0 {
            return Err(ConfigError::new(
                "max concurrency must be greater than zero",
            ));
        }
        if self.rate_limit_period_seconds == 0 || self.rate_limit_burst == 0 {
            return Err(ConfigError::new(
                "rate limit period and burst must be greater than zero",
            ));
        }
        for origin in &self.allowed_origins {
            if !is_valid_origin(origin) {
                return Err(ConfigError::new(
                    "allowed origins must be exact http(s) origins",
                ));
            }
        }
        Ok(())
    }
}

pub fn parse_allowed_origins(raw: Option<&str>) -> Result<Vec<String>, ConfigError> {
    let Some(raw) = raw else {
        return Ok(Vec::new());
    };
    let mut origins: Vec<String> = Vec::new();
    for entry in raw.split(',') {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !is_valid_origin(trimmed) {
            return Err(ConfigError::new(
                "allowed origins must be exact http(s) origins",
            ));
        }
        if !origins.iter().any(|origin| origin == trimmed) {
            origins.push(trimmed.to_owned());
        }
    }
    Ok(origins)
}

fn is_valid_origin(origin: &str) -> bool {
    if origin.is_empty() || origin.len() > 256 || !origin.is_ascii() {
        return false;
    }
    if origin
        .bytes()
        .any(|b| b.is_ascii_control() || b == b' ' || b == b'*')
    {
        return false;
    }
    let Some((scheme, rest)) = origin.split_once("://") else {
        return false;
    };
    if !scheme.eq_ignore_ascii_case("http") && !scheme.eq_ignore_ascii_case("https") {
        return false;
    }
    if rest.is_empty() || rest.contains(['/', '?', '#', '@', '\\']) {
        return false;
    }
    is_valid_authority(rest)
}

fn is_valid_authority(rest: &str) -> bool {
    if let Some(after_bracket) = rest.strip_prefix('[') {
        let Some((_, tail)) = after_bracket.split_once(']') else {
            return false;
        };
        return tail.is_empty() || tail.strip_prefix(':').is_some_and(valid_port_digits);
    }
    match rest.rsplit_once(':') {
        Some((host, port)) => !host.is_empty() && valid_port_digits(port),
        None => true,
    }
}

fn valid_port_digits(port: &str) -> bool {
    !port.is_empty() && port.len() <= 5 && port.bytes().all(|b| b.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_exact_origins_and_skips_empty_entries() {
        let raw = Some(" https://app.example.test , , http://127.0.0.1:5173 ");
        let origins = parse_allowed_origins(raw).expect("valid origins");
        assert_eq!(
            origins,
            vec![
                "https://app.example.test".to_owned(),
                "http://127.0.0.1:5173".to_owned(),
            ]
        );
        assert!(parse_allowed_origins(None).expect("none").is_empty());
        assert!(parse_allowed_origins(Some("")).expect("empty").is_empty());
    }

    #[test]
    fn rejects_wildcards_paths_and_queries() {
        for raw in [
            "*",
            "https://*.example.test",
            "https://app.example.test/path",
            "https://app.example.test?x=1",
            "https://app.example.test#frag",
            "https://user@app.example.test",
            "ftp://app.example.test",
            "not-an-origin",
        ] {
            assert!(
                parse_allowed_origins(Some(raw)).is_err(),
                "expected {raw} failed"
            );
        }
    }

    #[test]
    fn accepts_ipv6_and_ports() {
        assert!(is_valid_origin("http://[::1]:5173"));
        assert!(is_valid_origin("http://localhost:3000"));
        assert!(is_valid_origin("https://example.test"));
        assert!(!is_valid_origin("http://localhost:"));
        assert!(!is_valid_origin("http://localhost:abc"));
    }
}
