//! Configuration and environment parsing for the Axum API adapter.

use std::fmt;
use std::time::Duration;

use toolboxd_core::MetadataCapabilities;
use toolboxd_core::limits::MAX_REQUEST_BODY_BYTES;

pub const DEFAULT_BIND_ADDR: &str = "127.0.0.1:3000";
pub const DEFAULT_REQUEST_TIMEOUT: Duration = Duration::from_secs(10);
pub const DEFAULT_MAX_CONCURRENCY: usize = 8;
pub const DEFAULT_RATE_LIMIT_PERIOD_SECONDS: u64 = 2;
pub const DEFAULT_RATE_LIMIT_BURST: u32 = 10;
pub const DEFAULT_METADATA_MAX_FILMS: usize = 250;
pub const DEFAULT_METADATA_BATCH_SIZE: usize = 25;
pub const DEFAULT_METADATA_CONCURRENCY: usize = 4;
pub const DEFAULT_METADATA_UPSTREAM_TIMEOUT_SECONDS: u64 = 4;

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

/// Server-only credential value that never renders in `Debug` output or
/// errors.
#[derive(Clone, PartialEq, Eq, Default)]
pub struct SecretString(Option<String>);

impl SecretString {
    pub fn from_raw(raw: Option<String>) -> Self {
        Self(
            raw.map(|value| value.trim().to_owned())
                .filter(|value| !value.is_empty()),
        )
    }

    pub fn expose(&self) -> Option<&str> {
        self.0.as_deref()
    }

    pub fn is_empty(&self) -> bool {
        self.0.is_none()
    }
}

impl fmt::Debug for SecretString {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.0.is_some() {
            f.write_str("SecretString(<redacted>)")
        } else {
            f.write_str("SecretString(<unset>)")
        }
    }
}

/// Server-only opt-in TMDb metadata settings. Secrets are redacted in `Debug`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MetadataConfig {
    pub enabled: bool,
    pub read_access_token: SecretString,
    pub api_key: SecretString,
    pub max_films: usize,
    pub batch_size: usize,
    pub concurrency: usize,
    pub upstream_timeout: Duration,
}

impl Default for MetadataConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            read_access_token: SecretString::default(),
            api_key: SecretString::default(),
            max_films: DEFAULT_METADATA_MAX_FILMS,
            batch_size: DEFAULT_METADATA_BATCH_SIZE,
            concurrency: DEFAULT_METADATA_CONCURRENCY,
            upstream_timeout: Duration::from_secs(DEFAULT_METADATA_UPSTREAM_TIMEOUT_SECONDS),
        }
    }
}

impl MetadataConfig {
    pub fn has_credential(&self) -> bool {
        !self.read_access_token.is_empty() || !self.api_key.is_empty()
    }

    /// Capabilities exposed by the API adapter. Metadata-disabled deployments
    /// report the default-disabled shape (`{ "enabled": false }`).
    pub fn capabilities(&self) -> MetadataCapabilities {
        if !self.enabled {
            return MetadataCapabilities::default();
        }
        MetadataCapabilities {
            enabled: true,
            max_films: Some(self.max_films),
            batch_size: Some(self.batch_size),
            concurrency: Some(self.concurrency),
            upstream_timeout_seconds: Some(self.upstream_timeout.as_secs()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ApiConfig {
    pub allowed_origins: Vec<String>,
    pub request_timeout: Duration,
    pub request_body_limit: usize,
    pub max_concurrency: usize,
    pub rate_limit_period_seconds: u64,
    pub rate_limit_burst: u32,
    pub trust_proxy: bool,
    pub metadata: MetadataConfig,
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
            metadata: MetadataConfig::default(),
        }
    }
}

impl ApiConfig {
    pub fn from_env() -> Result<Self, ConfigError> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    pub fn from_lookup<F>(lookup: F) -> Result<Self, ConfigError>
    where
        F: Fn(&str) -> Option<String>,
    {
        let defaults = Self::default();
        let raw_origins = lookup("API_ALLOWED_ORIGINS");
        let allowed_origins = parse_allowed_origins(raw_origins.as_deref())?;
        let request_timeout_seconds = parse_env_u64(
            "API_REQUEST_TIMEOUT_SECONDS",
            lookup("API_REQUEST_TIMEOUT_SECONDS"),
            defaults.request_timeout.as_secs(),
        )?;
        let request_body_limit = parse_env_usize(
            "API_REQUEST_BODY_LIMIT_BYTES",
            lookup("API_REQUEST_BODY_LIMIT_BYTES"),
            defaults.request_body_limit,
        )?;
        let max_concurrency = parse_env_usize(
            "API_MAX_CONCURRENCY",
            lookup("API_MAX_CONCURRENCY"),
            defaults.max_concurrency,
        )?;
        let rate_limit_period_seconds = parse_env_u64(
            "API_RATE_LIMIT_PERIOD_SECONDS",
            lookup("API_RATE_LIMIT_PERIOD_SECONDS"),
            defaults.rate_limit_period_seconds,
        )?;
        let rate_limit_burst = parse_env_u32(
            "API_RATE_LIMIT_BURST",
            lookup("API_RATE_LIMIT_BURST"),
            defaults.rate_limit_burst,
        )?;
        let trust_proxy = parse_env_bool(
            "API_TRUST_PROXY",
            lookup("API_TRUST_PROXY"),
            defaults.trust_proxy,
        )?;
        let metadata_enabled = parse_env_bool(
            "API_METADATA_ENABLED",
            lookup("API_METADATA_ENABLED"),
            defaults.metadata.enabled,
        )?;
        let read_access_token = SecretString::from_raw(lookup("TMDB_READ_ACCESS_TOKEN"));
        let api_key = SecretString::from_raw(lookup("TMDB_API_KEY"));
        let metadata_max_films = parse_env_usize(
            "API_METADATA_MAX_FILMS",
            lookup("API_METADATA_MAX_FILMS"),
            defaults.metadata.max_films,
        )?;
        let metadata_batch_size = parse_env_usize(
            "API_METADATA_BATCH_SIZE",
            lookup("API_METADATA_BATCH_SIZE"),
            defaults.metadata.batch_size,
        )?;
        let metadata_concurrency = parse_env_usize(
            "API_METADATA_CONCURRENCY",
            lookup("API_METADATA_CONCURRENCY"),
            defaults.metadata.concurrency,
        )?;
        let metadata_upstream_timeout_seconds = parse_env_u64(
            "API_METADATA_UPSTREAM_TIMEOUT_SECONDS",
            lookup("API_METADATA_UPSTREAM_TIMEOUT_SECONDS"),
            defaults.metadata.upstream_timeout.as_secs(),
        )?;
        let config = Self {
            allowed_origins,
            request_timeout: Duration::from_secs(request_timeout_seconds),
            request_body_limit,
            max_concurrency,
            rate_limit_period_seconds,
            rate_limit_burst,
            trust_proxy,
            metadata: MetadataConfig {
                enabled: metadata_enabled,
                read_access_token,
                api_key,
                max_films: metadata_max_films,
                batch_size: metadata_batch_size,
                concurrency: metadata_concurrency,
                upstream_timeout: Duration::from_secs(metadata_upstream_timeout_seconds),
            },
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
        if self.metadata.max_films == 0 {
            return Err(ConfigError::new(
                "API_METADATA_MAX_FILMS must be greater than zero",
            ));
        }
        if self.metadata.batch_size == 0 {
            return Err(ConfigError::new(
                "API_METADATA_BATCH_SIZE must be greater than zero",
            ));
        }
        if self.metadata.concurrency == 0 {
            return Err(ConfigError::new(
                "API_METADATA_CONCURRENCY must be greater than zero",
            ));
        }
        if self.metadata.upstream_timeout.is_zero() {
            return Err(ConfigError::new(
                "API_METADATA_UPSTREAM_TIMEOUT_SECONDS must be greater than zero",
            ));
        }
        if self.metadata.enabled {
            if !self.metadata.has_credential() {
                return Err(ConfigError::new(
                    "API_METADATA_ENABLED requires TMDB_READ_ACCESS_TOKEN or TMDB_API_KEY",
                ));
            }
            if self.metadata.batch_size > self.metadata.max_films {
                return Err(ConfigError::new(
                    "API_METADATA_BATCH_SIZE must not exceed API_METADATA_MAX_FILMS",
                ));
            }
            if self.metadata.upstream_timeout >= self.request_timeout {
                return Err(ConfigError::new(
                    "API_METADATA_UPSTREAM_TIMEOUT_SECONDS must be less than API_REQUEST_TIMEOUT_SECONDS",
                ));
            }
        }
        Ok(())
    }
}

fn trimmed_env(raw: Option<String>) -> Option<String> {
    raw.map(|value| value.trim().to_owned())
        .filter(|value| !value.is_empty())
}

fn parse_env_u64(name: &str, raw: Option<String>, default: u64) -> Result<u64, ConfigError> {
    let Some(value) = trimmed_env(raw) else {
        return Ok(default);
    };
    value
        .parse::<u64>()
        .map_err(|_| ConfigError::new(format!("{name} must be an unsigned integer")))
}

fn parse_env_u32(name: &str, raw: Option<String>, default: u32) -> Result<u32, ConfigError> {
    let Some(value) = trimmed_env(raw) else {
        return Ok(default);
    };
    value
        .parse::<u32>()
        .map_err(|_| ConfigError::new(format!("{name} must be an unsigned integer")))
}

fn parse_env_usize(name: &str, raw: Option<String>, default: usize) -> Result<usize, ConfigError> {
    let Some(value) = trimmed_env(raw) else {
        return Ok(default);
    };
    value
        .parse::<usize>()
        .map_err(|_| ConfigError::new(format!("{name} must be a non-negative integer")))
}

fn parse_env_bool(name: &str, raw: Option<String>, default: bool) -> Result<bool, ConfigError> {
    let Some(value) = trimmed_env(raw) else {
        return Ok(default);
    };
    match value.to_ascii_lowercase().as_str() {
        "1" | "true" | "yes" => Ok(true),
        "0" | "false" | "no" => Ok(false),
        _ => Err(ConfigError::new(format!("{name} must be true or false"))),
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
    fn reads_operational_settings_from_the_environment() {
        let values = [
            ("API_ALLOWED_ORIGINS", "https://app.example.test"),
            ("API_REQUEST_TIMEOUT_SECONDS", "15"),
            ("API_REQUEST_BODY_LIMIT_BYTES", "4096"),
            ("API_MAX_CONCURRENCY", "4"),
            ("API_RATE_LIMIT_PERIOD_SECONDS", "3"),
            ("API_RATE_LIMIT_BURST", "7"),
            ("API_TRUST_PROXY", "yes"),
        ];
        let config = ApiConfig::from_lookup(|name| {
            values
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
        .expect("valid config");
        assert_eq!(config.allowed_origins, vec!["https://app.example.test"]);
        assert_eq!(config.request_timeout, Duration::from_secs(15));
        assert_eq!(config.request_body_limit, 4096);
        assert_eq!(config.max_concurrency, 4);
        assert_eq!(config.rate_limit_period_seconds, 3);
        assert_eq!(config.rate_limit_burst, 7);
        assert!(config.trust_proxy);
    }

    #[test]
    fn defaults_blank_env_values_and_rejects_invalid_settings() {
        let config = ApiConfig::from_lookup(|name| match name {
            "API_REQUEST_TIMEOUT_SECONDS" => Some("  ".to_owned()),
            "API_TRUST_PROXY" => Some("False".to_owned()),
            _ => None,
        })
        .expect("blank values use defaults");
        assert_eq!(config.request_timeout, DEFAULT_REQUEST_TIMEOUT);
        assert!(!config.trust_proxy);

        for (name, raw) in [
            ("API_REQUEST_TIMEOUT_SECONDS", "soon"),
            ("API_REQUEST_TIMEOUT_SECONDS", "0"),
            ("API_REQUEST_BODY_LIMIT_BYTES", "-1"),
            ("API_REQUEST_BODY_LIMIT_BYTES", "0"),
            ("API_MAX_CONCURRENCY", "0"),
            ("API_RATE_LIMIT_PERIOD_SECONDS", "0"),
            ("API_RATE_LIMIT_BURST", "many"),
            ("API_TRUST_PROXY", "maybe"),
        ] {
            let result = ApiConfig::from_lookup(|key| (key == name).then(|| raw.to_owned()));
            assert!(result.is_err(), "expected {name}={raw} to be rejected");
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

    #[test]
    fn metadata_defaults_are_disabled_and_env_parses_limits() {
        let defaults = ApiConfig::from_lookup(|_| None).expect("defaults");
        assert!(!defaults.metadata.enabled);
        assert!(defaults.metadata.read_access_token.is_empty());
        assert!(defaults.metadata.api_key.is_empty());
        assert_eq!(defaults.metadata.max_films, DEFAULT_METADATA_MAX_FILMS);
        assert_eq!(defaults.metadata.batch_size, DEFAULT_METADATA_BATCH_SIZE);
        assert_eq!(defaults.metadata.concurrency, DEFAULT_METADATA_CONCURRENCY);
        assert_eq!(
            defaults.metadata.upstream_timeout,
            Duration::from_secs(DEFAULT_METADATA_UPSTREAM_TIMEOUT_SECONDS)
        );

        let values = [
            ("API_METADATA_ENABLED", "true"),
            ("TMDB_READ_ACCESS_TOKEN", "top-secret-token-value"),
            ("API_METADATA_MAX_FILMS", "100"),
            ("API_METADATA_BATCH_SIZE", "10"),
            ("API_METADATA_CONCURRENCY", "2"),
            ("API_METADATA_UPSTREAM_TIMEOUT_SECONDS", "3"),
        ];
        let config = ApiConfig::from_lookup(|name| {
            values
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
        .expect("valid metadata config");
        assert!(config.metadata.enabled);
        assert_eq!(
            config.metadata.read_access_token.expose(),
            Some("top-secret-token-value")
        );
        assert_eq!(config.metadata.max_films, 100);
        assert_eq!(config.metadata.batch_size, 10);
        assert_eq!(config.metadata.concurrency, 2);
        assert_eq!(config.metadata.upstream_timeout, Duration::from_secs(3));

        let debug = format!("{config:?}");
        assert!(!debug.contains("top-secret-token-value"));
        assert!(debug.contains("<redacted>"));
    }

    #[test]
    fn metadata_enabled_validates_credentials_limits_and_timeout() {
        let missing_credential = ApiConfig::from_lookup(|name| {
            (name == "API_METADATA_ENABLED").then(|| "true".to_owned())
        })
        .expect_err("credential is required when enabled");
        assert!(
            missing_credential
                .to_string()
                .contains("TMDB_READ_ACCESS_TOKEN")
        );

        let api_key_values = [
            ("API_METADATA_ENABLED", "true"),
            ("TMDB_API_KEY", "api-key-secret-value"),
        ];
        let api_key_config = ApiConfig::from_lookup(|name| {
            api_key_values
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
        .expect("api key fallback is accepted");
        assert_eq!(
            api_key_config.metadata.api_key.expose(),
            Some("api-key-secret-value")
        );
        assert!(!format!("{api_key_config:?}").contains("api-key-secret-value"));

        let timeout_values = [
            ("API_METADATA_ENABLED", "true"),
            ("TMDB_READ_ACCESS_TOKEN", "bearer-secret-value"),
            ("API_REQUEST_TIMEOUT_SECONDS", "4"),
            ("API_METADATA_UPSTREAM_TIMEOUT_SECONDS", "4"),
        ];
        let timeout_error = ApiConfig::from_lookup(|name| {
            timeout_values
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_owned())
        })
        .expect_err("upstream timeout must be below request timeout");
        let message = timeout_error.to_string();
        assert!(message.contains("API_METADATA_UPSTREAM_TIMEOUT_SECONDS"));
        assert!(!message.contains("bearer-secret-value"));

        for (name, raw) in [
            ("API_METADATA_MAX_FILMS", "0"),
            ("API_METADATA_BATCH_SIZE", "0"),
            ("API_METADATA_CONCURRENCY", "0"),
            ("API_METADATA_UPSTREAM_TIMEOUT_SECONDS", "0"),
            ("API_METADATA_ENABLED", "maybe"),
        ] {
            let result = ApiConfig::from_lookup(|key| (key == name).then(|| raw.to_owned()));
            assert!(result.is_err(), "expected {name}={raw} to be rejected");
        }

        let batch_too_large = ApiConfig::from_lookup(|name| match name {
            "API_METADATA_ENABLED" => Some("true".to_owned()),
            "TMDB_READ_ACCESS_TOKEN" => Some("bearer-secret-value".to_owned()),
            "API_METADATA_MAX_FILMS" => Some("5".to_owned()),
            "API_METADATA_BATCH_SIZE" => Some("6".to_owned()),
            _ => None,
        });
        assert!(batch_too_large.is_err());
    }

    #[test]
    fn metadata_capabilities_report_disabled_shape_or_limits() {
        let disabled = MetadataConfig::default().capabilities();
        assert_eq!(
            serde_json::to_string(&disabled).unwrap(),
            r#"{"enabled":false}"#
        );
        let enabled = MetadataConfig {
            enabled: true,
            ..MetadataConfig::default()
        }
        .capabilities();
        let value = serde_json::to_value(&enabled).unwrap();
        assert_eq!(value["enabled"], true);
        assert_eq!(value["max_films"], 250);
        assert_eq!(value["batch_size"], 25);
        assert_eq!(value["concurrency"], 4);
        assert_eq!(value["upstream_timeout_seconds"], 4);
    }
}
