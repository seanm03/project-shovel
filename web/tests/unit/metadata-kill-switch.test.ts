import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, waitFor } from '@testing-library/svelte';
import RandomPage from '../../src/routes/random/RandomPage.svelte';
import GroupPage from '../../src/routes/group/GroupPage.svelte';
import {
  FakeCoreClient,
  createMetadataRuntime,
  type Capabilities,
  type CoreClient,
  type TmdbMatcher,
} from '../../src/lib/core';
import {
  isMetadataFeatureEnabled,
  METADATA_DISABLED_NOTICE,
} from '../../src/lib/metadata/availability';

const stubMatcher: TmdbMatcher = {
  prepareLookup: async () => ({ kind: 'done', status: 'unmatched' }),
  resolveSearch: async () => ({ kind: 'done', status: 'unmatched' }),
  resolveDetails: async () => ({ status: 'unmatched', metadata: null }),
};

function byokClient(): CoreClient {
  return new FakeCoreClient({ tmdbMatcher: stubMatcher });
}

function serverClient(): CoreClient {
  return {
    runsLocally: false,
    capabilities: vi.fn(),
    parseWatchlist: vi.fn(),
    countEligible: vi.fn(),
    pickRandom: vi.fn(),
    compareWatchlists: vi.fn(),
    enrichMetadata: vi.fn(),
  } as unknown as CoreClient;
}

const serverCapabilities = {
  metadata: {
    enabled: true,
    max_films: 250,
    batch_size: 25,
    concurrency: 4,
    upstream_timeout_seconds: 4,
  },
} as unknown as Capabilities;

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('metadata kill switch (VITE_METADATA_ENABLED)', () => {
  it('keeps metadata enabled by default and for truthy values', () => {
    expect(isMetadataFeatureEnabled()).toBe(true);
    expect(createMetadataRuntime(byokClient()).mode).toBe('byok');
    expect(createMetadataRuntime(serverClient(), serverCapabilities).mode).toBe('server');

    vi.stubEnv('VITE_METADATA_ENABLED', 'true');
    expect(isMetadataFeatureEnabled()).toBe(true);
  });

  it('renders the BYOK key panel and metadata controls when enabled', async () => {
    const { container } = render(RandomPage, { props: { client: byokClient() } });
    await waitFor(() => {
      expect(container.querySelector('#tmdb-key-panel')).not.toBeNull();
    });
    expect(container.querySelector('#metadata-disabled-notice')).toBeNull();
  });

  it.each(['false', 'FALSE', '0', 'off', 'no'])(
    'disables all metadata runtimes when VITE_METADATA_ENABLED=%s',
    (value) => {
      vi.stubEnv('VITE_METADATA_ENABLED', value);
      expect(isMetadataFeatureEnabled()).toBe(false);
      expect(createMetadataRuntime(byokClient())).toEqual({ mode: 'none', capabilities: undefined });
      expect(createMetadataRuntime(serverClient(), serverCapabilities)).toEqual({
        mode: 'none',
        capabilities: undefined,
      });
    },
  );

  it('hides the BYOK key panel and shows the unavailable notice on Random when disabled', async () => {
    vi.stubEnv('VITE_METADATA_ENABLED', 'false');
    const { container } = render(RandomPage, { props: { client: byokClient() } });

    await waitFor(() => {
      expect(container.querySelector('#metadata-disabled-notice')?.textContent).toContain(
        METADATA_DISABLED_NOTICE,
      );
    });
    expect(container.querySelector('#tmdb-key-panel')).toBeNull();
    expect(container.querySelector('#metadata-unavailable-notice')).toBeNull();
  });

  it('hides the BYOK key panel and shows the unavailable notice on Group when disabled', async () => {
    vi.stubEnv('VITE_METADATA_ENABLED', 'false');
    const { container } = render(GroupPage, { props: { client: byokClient() } });

    await waitFor(() => {
      expect(container.querySelector('#group-metadata-disabled-notice')?.textContent).toContain(
        METADATA_DISABLED_NOTICE,
      );
    });
    expect(container.querySelector('#tmdb-key-panel')).toBeNull();
  });
});
