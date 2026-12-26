//! Shared application state for the Axum API adapter.

use std::sync::Arc;

use toolboxd_core::{MetadataCapabilities, NativeSeedSource, SeedError, SeedSource};

use crate::config::MetadataConfig;
use crate::metadata::{MetadataService, TmdbTransport};

/// Configured request body limit shared with handlers for 413 envelope messages.
#[derive(Clone, Copy, Debug)]
pub struct RequestBodyLimit(pub usize);

#[derive(Clone)]
pub struct AppState {
    pub seed_source: Arc<dyn SeedSource + Send + Sync>,
    /// Optional TMDb metadata service. `None` (the default) keeps metadata
    /// disabled; tests inject a mock transport instead of live HTTP.
    pub metadata: Option<Arc<MetadataService>>,
}

impl AppState {
    pub fn new<S>(seed_source: S) -> Self
    where
        S: SeedSource + Send + Sync + 'static,
    {
        Self {
            seed_source: Arc::new(seed_source),
            metadata: None,
        }
    }

    pub fn from_shared(seed_source: Arc<dyn SeedSource + Send + Sync>) -> Self {
        Self {
            seed_source,
            metadata: None,
        }
    }

    pub fn with_metadata_service(mut self, service: Arc<MetadataService>) -> Self {
        self.metadata = Some(service);
        self
    }

    pub fn with_metadata_transport(
        mut self,
        config: MetadataConfig,
        transport: Arc<dyn TmdbTransport>,
    ) -> Self {
        self.metadata = Some(Arc::new(MetadataService::new(config, transport)));
        self
    }

    /// Builds the production TMDb service when metadata is enabled and no
    /// service was injected (for example by a test).
    pub fn with_default_metadata(mut self, config: &MetadataConfig) -> Self {
        if self.metadata.is_none()
            && config.enabled
            && let Some(service) = MetadataService::from_config(config)
        {
            self.metadata = Some(service);
        }
        self
    }

    pub fn metadata_capabilities(&self) -> MetadataCapabilities {
        self.metadata
            .as_ref()
            .map_or_else(MetadataCapabilities::default, |service| {
                service.capabilities()
            })
    }

    pub fn shared_seed_source(&self) -> SharedSeedSource {
        SharedSeedSource(self.seed_source.clone())
    }
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            seed_source: Arc::new(NativeSeedSource),
            metadata: None,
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
