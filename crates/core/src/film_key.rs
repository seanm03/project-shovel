//! Canonical film identity: URI key with a title+year fallback across namespaces.

use unicode_normalization::UnicodeNormalization;
use url::Url;

#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum UriKey {
    Boxd(String),
    Film(String),
}

impl UriKey {
    pub fn namespace(&self) -> u8 {
        match self {
            Self::Boxd(_) => 0,
            Self::Film(_) => 1,
        }
    }

    pub fn to_key_string(&self) -> String {
        match self {
            Self::Boxd(code) => format!("boxd:{code}"),
            Self::Film(slug) => format!("film:{slug}"),
        }
    }
}

/// NFKC-normalized, whitespace-collapsed, Unicode-lowercased title.
///
/// Punctuation and symbols are kept exactly; there is no accent stripping and
/// no fuzzy matching. Normalization repeats until stable because lowercasing
/// can produce combining sequences that NFKC composes (for example `W` plus
/// U+030A) on the next pass.
pub fn normalize_title(title: &str) -> String {
    let mut current = normalize_title_once(title);
    for _ in 0..16 {
        let next = normalize_title_once(&current);
        if next == current {
            return current;
        }
        current = next;
    }
    current
}

fn normalize_title_once(title: &str) -> String {
    let trimmed = title.trim_matches(|c: char| c == '\u{feff}' || c.is_whitespace());
    let nfkc: String = trimmed.nfkc().collect();
    let mut out = String::with_capacity(nfkc.len());
    let mut pending_space = false;
    for ch in nfkc.chars() {
        if ch.is_whitespace() {
            pending_space = true;
        } else {
            if pending_space && !out.is_empty() {
                out.push(' ');
            }
            pending_space = false;
            for lower in ch.to_lowercase() {
                out.push(lower);
            }
        }
    }
    out
}

pub fn fallback_key(title: &str, year: Option<u16>) -> Option<String> {
    let normalized = normalize_title(title);
    let year = year?;
    if normalized.is_empty() {
        return None;
    }
    Some(format!("title:{normalized}|{year}"))
}

pub fn parse_uri_key(raw: &str) -> Option<UriKey> {
    let cleaned = raw.trim().trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return None;
    }
    let url = Url::parse(cleaned).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    if url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return None;
    }
    let host = url.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host).to_owned();
    let path = url.path().trim_end_matches('/');
    let segments: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
    match host.as_str() {
        "boxd.it" => {
            if segments.len() != 1 {
                return None;
            }
            let code = segments[0];
            if code.is_empty() || !code.chars().all(|c| c.is_ascii_alphanumeric()) {
                return None;
            }
            Some(UriKey::Boxd(code.to_owned()))
        }
        "letterboxd.com" => {
            if segments.len() < 2 || !segments[0].eq_ignore_ascii_case("film") {
                return None;
            }
            let slug = segments[1];
            if slug.is_empty() {
                return None;
            }
            Some(UriKey::Film(slug.to_lowercase()))
        }
        _ => None,
    }
}

/// Strict Letterboxd film URI check used only when verifying renamed files.
pub fn is_strict_watchlist_uri(raw: &str) -> bool {
    let cleaned = raw.trim();
    let Ok(url) = Url::parse(cleaned) else {
        return false;
    };
    if url.scheme() != "https" {
        return false;
    }
    if url.port().is_some() || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host.trim_end_matches('.').to_ascii_lowercase();
    let segments: Vec<&str> = url.path().split('/').filter(|s| !s.is_empty()).collect();
    match host.as_str() {
        "boxd.it" => {
            segments.len() == 1
                && !segments[0].is_empty()
                && segments[0].chars().all(|c| c.is_ascii_alphanumeric())
        }
        "letterboxd.com" | "www.letterboxd.com" => {
            segments.len() >= 2
                && segments[0].eq_ignore_ascii_case("film")
                && !segments[1].is_empty()
        }
        _ => false,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FilmKey {
    pub uri_key: Option<UriKey>,
    pub fallback_key: Option<String>,
    /// Key used for dedupe within one file and for deterministic ordering.
    pub dedupe_key: String,
}

impl FilmKey {
    pub fn new(uri: Option<&str>, title: &str, year: Option<u16>) -> Self {
        let uri_key = uri.and_then(parse_uri_key);
        let fallback_key = fallback_key(title, year);
        let dedupe_key = match &uri_key {
            Some(key) => key.to_key_string(),
            None => fallback_key.clone().unwrap_or_default(),
        };
        Self {
            uri_key,
            fallback_key,
            dedupe_key,
        }
    }

    pub fn matches(&self, other: &Self) -> bool {
        match (&self.uri_key, &other.uri_key) {
            (Some(a), Some(b)) if a.namespace() == b.namespace() => a == b,
            _ => fallback_matches(&self.fallback_key, &other.fallback_key),
        }
    }
}

fn fallback_matches(a: &Option<String>, b: &Option<String>) -> bool {
    a.is_some() && a == b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn boxd_codes_preserve_case() {
        let upper = parse_uri_key("https://boxd.it/1JzG").expect("valid");
        let lower = parse_uri_key("https://boxd.it/1jzg").expect("valid");
        assert_eq!(upper, UriKey::Boxd("1JzG".to_owned()));
        assert_eq!(lower, UriKey::Boxd("1jzg".to_owned()));
        assert_ne!(upper, lower);
    }

    #[test]
    fn slug_is_lowercased_and_trailing_paths_ignored() {
        assert_eq!(
            parse_uri_key("https://www.letterboxd.com/film/Parasite-2019/reviews/"),
            Some(UriKey::Film("parasite-2019".to_owned()))
        );
    }

    #[test]
    fn uri_variants_normalize() {
        assert_eq!(
            parse_uri_key(" http://boxd.it/25ds/ "),
            Some(UriKey::Boxd("25ds".to_owned()))
        );
        assert_eq!(
            parse_uri_key("HTTPS://BOXD.IT/25dS"),
            Some(UriKey::Boxd("25dS".to_owned()))
        );
        assert_eq!(
            parse_uri_key("https://boxd.it/qf04?x=1#frag"),
            Some(UriKey::Boxd("qf04".to_owned()))
        );
    }

    #[test]
    fn non_letterboxd_uris_are_invalid() {
        assert_eq!(parse_uri_key("https://example.com/x"), None);
        assert_eq!(parse_uri_key("javascript:alert(1)"), None);
        assert_eq!(parse_uri_key(""), None);
    }

    #[test]
    fn middle_dot_title_fallback() {
        assert_eq!(
            FilmKey::new(None, "WALL·E", Some(2008)).dedupe_key,
            "title:wall·e|2008"
        );
        assert_eq!(normalize_title("  WALL·E  "), "wall·e");
    }

    #[test]
    fn normalization_is_idempotent() {
        for sample in [
            "  Amélie ",
            "WALL·E",
            "Ｆｕｌｌ　Ｗｉｄｔｈ",
            "A\u{00A0}B",
            "https:xn--erHboTTPSqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq:/Mu/B.0xX\u{0}W\u{030A}DXSd000com/",
        ] {
            let once = normalize_title(sample);
            assert_eq!(once, normalize_title(&once));
        }
    }

    #[test]
    fn cross_namespace_falls_back_only_when_keys_differ() {
        let slug = FilmKey::new(
            Some("https://letterboxd.com/film/parasite-2019/"),
            "Parasite",
            Some(2019),
        );
        let code = FilmKey::new(Some("https://boxd.it/para19"), "Parasite", Some(2019));
        assert!(slug.matches(&code));

        let a = FilmKey::new(Some("https://boxd.it/aaa1"), "Same", Some(2000));
        let b = FilmKey::new(Some("https://boxd.it/bbb2"), "Same", Some(2000));
        assert!(
            !a.matches(&b),
            "distinct codes in same namespace never match"
        );
    }

    #[test]
    fn missing_uri_uses_fallback() {
        let missing = FilmKey::new(None, "Parasite", Some(2019));
        let slug = FilmKey::new(
            Some("https://letterboxd.com/film/parasite-2019/"),
            "Parasite",
            Some(2019),
        );
        assert_eq!(missing.dedupe_key, "title:parasite|2019");
        assert!(missing.matches(&slug));
    }

    #[test]
    fn strict_watchlist_uri_rules() {
        assert!(is_strict_watchlist_uri("https://boxd.it/25ds"));
        assert!(is_strict_watchlist_uri(
            "https://letterboxd.com/film/another-slug/"
        ));
        assert!(!is_strict_watchlist_uri("http://boxd.it/25ds"));
        assert!(!is_strict_watchlist_uri("https://example.com/x"));
        assert!(!is_strict_watchlist_uri("javascript:alert(1)"));
    }
}
