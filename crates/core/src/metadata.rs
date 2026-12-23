//! Dormant extension hook for future metadata enrichment. V1 is CSV-only.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct MediaMetadata {
    pub synopsis: Option<String>,
    pub poster_url: Option<String>,
    pub director: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum MetadataStatus {
    #[default]
    Unavailable,
    Partial,
    Complete,
}

pub trait MetadataProvider {
    fn status(&self) -> MetadataStatus;

    fn fetch(&self, letterboxd_uri: &str) -> Option<MediaMetadata>;
}

#[derive(Debug, Clone, Copy, Default)]
pub struct NoneMetadataProvider;

impl MetadataProvider for NoneMetadataProvider {
    fn status(&self) -> MetadataStatus {
        MetadataStatus::Unavailable
    }

    fn fetch(&self, _letterboxd_uri: &str) -> Option<MediaMetadata> {
        None
    }
}
