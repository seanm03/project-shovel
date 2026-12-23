//! Seed source abstraction and seed parsing/formatting.

use crate::error::CoreError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SeedError {
    pub message: String,
}

impl std::fmt::Display for SeedError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for SeedError {}

pub trait SeedSource {
    fn next_seed(&self) -> Result<u64, SeedError>;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct NativeSeedSource;

#[cfg(not(target_arch = "wasm32"))]
impl SeedSource for NativeSeedSource {
    fn next_seed(&self) -> Result<u64, SeedError> {
        getrandom::u64().map_err(|_| SeedError {
            message: "The operating system random source is unavailable.".to_owned(),
        })
    }
}

#[cfg(target_arch = "wasm32")]
impl SeedSource for NativeSeedSource {
    fn next_seed(&self) -> Result<u64, SeedError> {
        Err(SeedError {
            message: "Supply a seed source on this target.".to_owned(),
        })
    }
}

pub fn parse_seed(seed: Option<&str>) -> Result<Option<u64>, CoreError> {
    let Some(raw) = seed else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        return Err(CoreError::InvalidOptions(
            "seed must be a decimal unsigned 64-bit integer".to_owned(),
        ));
    }
    trimmed
        .parse::<u64>()
        .map(Some)
        .map_err(|_| {
            CoreError::InvalidOptions(
                "seed must be a decimal unsigned 64-bit integer".to_owned(),
            )
        })
}

pub fn format_seed(seed: u64) -> String {
    seed.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_rejects_seeds() {
        assert_eq!(parse_seed(None).unwrap(), None);
        assert_eq!(parse_seed(Some("42")).unwrap(), Some(42));
        assert_eq!(
            parse_seed(Some("18446744073709551615")).unwrap(),
            Some(u64::MAX)
        );
        assert_eq!(
            parse_seed(Some("18446744073709551616"))
                .unwrap_err()
                .code(),
            "INVALID_OPTIONS"
        );
        assert_eq!(
            parse_seed(Some("abc")).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
        assert_eq!(
            parse_seed(Some("")).unwrap_err().code(),
            "INVALID_OPTIONS"
        );
    }

    #[test]
    fn formats_canonical_decimal() {
        assert_eq!(format_seed(0), "0");
        assert_eq!(format_seed(u64::MAX), "18446744073709551615");
    }
}
