import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/svelte';
import { createRawSnippet } from 'svelte';
import RandomPage from '../../src/routes/random/RandomPage.svelte';
import GroupPage from '../../src/routes/group/GroupPage.svelte';
import AppShell from '../../src/lib/components/AppShell.svelte';
import { byId, fixtureFile, selectFiles } from './helpers';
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

function metadataOffServerClient(): CoreClient {
  const fake = new FakeCoreClient();
  return {
    runsLocally: false,
    capabilities: async () => {
      const caps = await fake.capabilities();
      return { ...caps, metadata: undefined };
    },
    parseWatchlist: (input, signal) => fake.parseWatchlist(input, signal),
    countEligible: (input, filters, signal) => fake.countEligible(input, filters, signal),
    pickRandom: (input, options, signal) => fake.pickRandom(input, options, signal),
    compareWatchlists: (participants, options, signal) =>
      fake.compareWatchlists(participants, options, signal),
  } as CoreClient;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

  it('explains unavailable runtime/genre filters in Random when the server has metadata disabled', async () => {
    const { container } = render(RandomPage, { props: { client: metadataOffServerClient() } });
    await selectFiles(byId<HTMLInputElement>(container, 'random-watchlist-file'), [
      fixtureFile('valid_small.csv', 'watchlist.csv'),
    ]);
    await waitFor(() => {
      expect(container.querySelector('#metadata-unavailable-notice')?.textContent).toContain(
        'Runtime and genre filters require the optional metadata service, which is not enabled on this server.',
      );
    });
    expect(container.querySelector('#metadata-disabled-notice')).toBeNull();
    expect(container.querySelector('#runtime-min')).toBeNull();
  });

  it('explains unavailable runtime/genre filters in Group when the server has metadata disabled', async () => {
    const { container } = render(GroupPage, { props: { client: metadataOffServerClient() } });
    await selectFiles(byId<HTMLInputElement>(container, 'participant-file-1'), [
      fixtureFile('group_alice.csv', 'watchlist-alice.csv'),
    ]);
    await selectFiles(byId<HTMLInputElement>(container, 'participant-file-2'), [
      fixtureFile('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    const compare = byId<HTMLButtonElement>(container, 'compare-button');
    await waitFor(() => {
      expect(compare.disabled).toBe(false);
    });
    await fireEvent.click(compare);
    await waitFor(() => {
      expect(container.querySelector('#metadata-unavailable-notice')?.textContent).toContain(
        'Runtime and genre filters require the optional metadata service, which is not enabled on this server.',
      );
    });
    expect(container.querySelector('#group-metadata-disabled-notice')).toBeNull();
    expect(container.querySelector('#group-metadata-unavailable')?.textContent).toContain(
      'not enabled on this server',
    );
    expect(container.querySelector('#runtime-min')).toBeNull();
  });

  it('renders kill-switch copy in the AppShell privacy strip and footer', () => {
    vi.stubEnv('VITE_METADATA_ENABLED', 'false');
    const children = createRawSnippet(() => ({ render: () => '<p>content</p>' }));
    const disabled = render(AppShell, {
      props: { client: byokClient(), current: 'random', children },
    });
    expect(disabled.container.textContent).toContain(METADATA_DISABLED_NOTICE);
    expect(disabled.container.querySelector('.privacy-strip')?.textContent).toContain(
      METADATA_DISABLED_NOTICE,
    );
    expect(disabled.container.querySelector('.site-footer')?.textContent).toContain(
      METADATA_DISABLED_NOTICE,
    );
    expect(disabled.container.textContent).not.toContain('Optional TMDB metadata');
    disabled.unmount();
    vi.unstubAllEnvs();

    const enabled = render(AppShell, {
      props: { client: byokClient(), current: 'random', children },
    });
    expect(enabled.container.querySelector('.privacy-strip')?.textContent).toContain(
      'Optional TMDB metadata',
    );
    expect(enabled.container.textContent).not.toContain(METADATA_DISABLED_NOTICE);
  });

  it('keeps Random upload, filters, and pick working with zero metadata requests when disabled', async () => {
    vi.stubEnv('VITE_METADATA_ENABLED', 'false');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const client = new FakeCoreClient({ tmdbMatcher: stubMatcher });
    const prepare = vi.spyOn(stubMatcher, 'prepareLookup');
    const enrichItems = vi.spyOn(client, 'enrichMetadataItems');
    const listCandidates = vi.spyOn(client, 'listMetadataCandidates');
    const { container } = render(RandomPage, { props: { client } });

    await selectFiles(byId<HTMLInputElement>(container, 'random-watchlist-file'), [
      fixtureFile('valid_small.csv', 'watchlist.csv'),
    ]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 5 film(s)');
    });
    expect(container.querySelectorAll('#metadata-disabled-notice')).toHaveLength(1);
    expect(container.querySelector('#metadata-unavailable-notice')).toBeNull();
    expect(container.querySelector('#runtime-min')).toBeNull();

    await fireEvent.click(byId<HTMLButtonElement>(container, 'pick-button'));
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.result-card #metadata-results-prompt')).toBeNull();
    expect(container.querySelector('#metadata-results-status')).toBeNull();
    expect(prepare).not.toHaveBeenCalled();
    expect(enrichItems).not.toHaveBeenCalled();
    expect(listCandidates).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('keeps Group compare, sorting, and filters working with zero metadata requests when disabled', async () => {
    vi.stubEnv('VITE_METADATA_ENABLED', 'false');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const client = new FakeCoreClient({ tmdbMatcher: stubMatcher });
    const prepare = vi.spyOn(stubMatcher, 'prepareLookup');
    const enrichItems = vi.spyOn(client, 'enrichMetadataItems');
    const { container } = render(GroupPage, { props: { client } });

    await selectFiles(byId<HTMLInputElement>(container, 'participant-file-1'), [
      fixtureFile('group_alice.csv', 'watchlist-alice.csv'),
    ]);
    await selectFiles(byId<HTMLInputElement>(container, 'participant-file-2'), [
      fixtureFile('group_bob.csv', 'watchlist-bob.csv'),
    ]);
    const compare = byId<HTMLButtonElement>(container, 'compare-button');
    await waitFor(() => {
      expect(compare.disabled).toBe(false);
    });
    await fireEvent.click(compare);
    await waitFor(() => {
      expect(container.querySelector('table')).not.toBeNull();
    });
    expect(container.querySelectorAll('#group-metadata-disabled-notice')).toHaveLength(1);
    expect(container.querySelector('#group-metadata-unavailable')).toBeNull();
    expect(container.querySelector('#runtime-min')).toBeNull();
    expect(container.querySelector('#group-metadata-status')).toBeNull();

    const sortButton = container.querySelector<HTMLButtonElement>('table th button');
    expect(sortButton).not.toBeNull();
    await fireEvent.click(sortButton!);
    expect(container.querySelectorAll('tbody tr')).toHaveLength(3);
    expect(prepare).not.toHaveBeenCalled();
    expect(enrichItems).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
