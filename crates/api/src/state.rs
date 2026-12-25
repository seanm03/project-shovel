//! Shared application state for the Axum API adapter.

use std::sync::Arc;

use toolboxd_core::{NativeSeedSource, SeedError, SeedSource};

/// Configured request body limit shared with handlers for 413 envelope messages.
#[derive(Clone, Copy, Debug)]
pub struct RequestBodyLimit(pub usize);

#[derive(Clone)]
pub struct AppState {
    pub seed_source: Arc<dyn SeedSource + Send + Sync>,
}

impl AppState {
    pub fn new<S>(seed_source: S) -> Self
    where
        S: SeedSource + Send + Sync + 'static,
    {
        Self {
            seed_source: Arc::new(seed_source),
        }
    }

    pub fn from_shared(seed_source: Arc<dyn SeedSource + Send + Sync>) -> Self {
        Self { seed_source }
    }

    pub fn shared_seed_source(&self) -> SharedSeedSource {
        SharedSeedSource(self.seed_source.clone())
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            seed_source: Arc::new(NativeSeedSource),
        }
    }
}

#[derive(Clone)]
pub struct SharedSeedSource(Arc<dyn SeedSource + Send + Sync>);

impl SeedSource for SharedSeedSource {
    fn next_seed(&self) -> Result<u64, SeedError> {
        self.0.next_seed()
    }
}
