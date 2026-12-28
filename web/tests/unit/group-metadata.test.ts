import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import GroupPage from '../../src/routes/group/GroupPage.svelte';
import {
  CoreError,
  FakeCoreClient,
  TMDB_API_BASE,
  TMDB_CONFIGURATION_URL,
  loadStoredTmdbSession,
  type CoreClient,
  type FakeMetadataConfig,
  type FilmMetadata,
  type MetadataCandidate,
  type MetadataEnrichItemsRequest,
  type MetadataEnrichResponse,
  type TmdbItemResolution,
  type TmdbMatcher,
  type TmdbSearchDecision,
} from '../../src/lib/core';
import { byId, fixtureFile, selectFiles, setInputValue, textFile } from './helpers';

const TOKEN = 'test-read-access-token';
const SEARCH_PREFIX = `${TMDB_API_BASE}search/movie?`;
const DETAILS_PREFIX = `${TMDB_API_BASE}movie/`;

function makeMetadata(overrides: Partial<FilmMetadata> = {}): FilmMetadata {
  return {
    tmdb_id: 301,
    runtime_minutes: 120,
    genres: [{ id: 18, name: 'Drama' }],
    director: 'Shared Director',
    tagline: 'A shared tagline.',
    overview: 'A shared synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/shared.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/shared.jpg',
    ...overrides,
  };
}

function movieMetadataByTitle(): Record<string, FilmMetadata> {
  return {
    'Charlie Meridian': makeMetadata({
      tmdb_id: 301,
      runtime_minutes: 105,
      genres: [{ id: 18, name: 'Drama' }],
      director: 'Charlie Director',
      tagline: 'Charlie tagline.',
      overview: 'Charlie synopsis.',
      poster_url: 'https://image.tmdb.org/t/p/w500/charlie.jpg',
      poster_thumb_url: 'https://image.tmdb.org/t/p/w342/charlie.jpg',
    }),
    'Delta Orchard': makeMetadata({
      tmdb_id: 302,
      runtime_minutes: 110,
      genres: [{ id: 18, name: 'Drama' }],
      director: 'Delta Director',
      tagline: 'Delta tagline.',
      overview: 'Delta synopsis.',
      poster_url: 'https://image.tmdb.org/t/p/w500/delta.jpg',
      poster_thumb_url: 'https://image.tmdb.org/t/p/w342/delta.jpg',
    }),
    'Bravo Junction': makeMetadata({
      tmdb_id: 303,
      runtime_minutes: 98,
      genres: [{ id: 35, name: 'Comedy' }],
      director: 'Bravo Director',
      tagline: 'Bravo tagline.',
      overview: 'Bravo synopsis.',
      poster_url: 'https://image.tmdb.org/t/p/w500/bravo.jpg',
      poster_thumb_url: 'https://image.tmdb.org/t/p/w342/bravo.jpg',
    }),
  };
}

interface ByokEntry {
  status?: 'matched' | 'unmatched' | 'ambiguous' | 'year_mismatch' | 'error';
  metadata?: FilmMetadata;
}

interface ByokFixture {
  entries?: Record<string, ByokEntry>;
  detailErrorIds?: Set<number>;
  gate?: (url: string, callIndex: number) => Promise<void> | void;
}

function mockedResponse(
  status: number,
  body = '',
  headers: Record<string, string> = {},
): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
    text: async () => body,
  } as unknown as Response;
}

function createFakeMatcher(): TmdbMatcher {
  return {
    prepareLookup: async (title, year) => {
      const trimmed = title.trim();
      if (!trimmed) {
        return { kind: 'done', status: 'unmatched' };
      }
      const query = encodeURIComponent(trimmed);
      const yearPart = year === null ? '' : `&year=${year}`;
      return {
        kind: 'search',
        url: `${TMDB_API_BASE}search/movie?query=${query}&include_adult=false&language=en-US&page=1${yearPart}`,
      };
    },
    resolveSearch: async (searchJson) => {
      const parsed = JSON.parse(searchJson) as { decision?: TmdbSearchDecision };
      return parsed.decision ?? { kind: 'done', status: 'unmatched' };
    },
    resolveDetails: async (detailsJson) => {
      const parsed = JSON.parse(detailsJson) as { resolution?: TmdbItemResolution };
      return parsed.resolution ?? { status: 'error', metadata: null };
    },
  };
}

function createByokFetch(fixture: ByokFixture = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const entries: Record<string, ByokEntry> =
    fixture.entries ??
    Object.fromEntries(
      Object.entries(movieMetadataByTitle()).map(([title, metadata]) => [
        title,
        { status: 'matched' as const, metadata },
      ]),
    );
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const requestInit = init ?? {};
    const callIndex = calls.length;
    calls.push({ url, init: requestInit });
    if (fixture.gate) {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const signal = requestInit.signal;
        const onAbort = () => {
          if (!settled) {
            settled = true;
            reject(new DOMException('Aborted', 'AbortError'));
          }
        };
        if (signal?.aborted) {
          onAbort();
          return;
        }
        signal?.addEventListener('abort', onAbort, { once: true });
        Promise.resolve(fixture.gate!(url, callIndex))
          .then(() => {
            if (!settled) {
              settled = true;
              resolve();
            }
          })
          .catch((error) => {
            if (!settled) {
              settled = true;
              reject(error);
            }
          });
      });
    }
    if (url === TMDB_CONFIGURATION_URL) {
      return mockedResponse(200, '{}');
    }
    if (url.startsWith(SEARCH_PREFIX)) {
      const parsed = new URL(url);
      const title = parsed.searchParams.get('query') ?? '';
      const year = parsed.searchParams.get('year');
      const entry = entries[title] ?? { status: 'unmatched' as const };
      if (entry.status === undefined || entry.status === 'matched') {
        const metadata = entry.metadata ?? makeMetadata();
        return mockedResponse(
          200,
          JSON.stringify({
            decision: {
              kind: 'details',
              tmdb_id: metadata.tmdb_id,
              details_url: `${TMDB_API_BASE}movie/${metadata.tmdb_id}?language=en-US&append_to_response=credits`,
              expected_year: year === null ? null : Number(year),
            },
          }),
        );
      }
      return mockedResponse(
        200,
        JSON.stringify({ decision: { kind: 'done', status: entry.status } }),
      );
    }
    if (url.startsWith(DETAILS_PREFIX)) {
      const id = Number(new URL(url).pathname.split('/').pop());
      if (fixture.detailErrorIds?.has(id)) {
        return mockedResponse(
          200,
          JSON.stringify({ resolution: { status: 'error', metadata: null } }),
        );
      }
      const metadata =
        Object.values(entries).find((entry) => entry.metadata?.tmdb_id === id)?.metadata ??
        makeMetadata({ tmdb_id: id });
      return mockedResponse(
        200,
        JSON.stringify({ resolution: { status: 'matched', metadata } }),
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

class RecordingByokGroupClient extends FakeCoreClient {
  constructor() {
    super({ tmdbMatcher: createFakeMatcher() });
  }
}

class RecordingServerGroupClient extends FakeCoreClient {
  itemsCalls: Array<{ count: number; request: MetadataEnrichItemsRequest }> = [];

  constructor(config: Partial<FakeMetadataConfig> = {}) {
    super({
      metadata: {
        enabled: true,
        batch_size: 2,
        films: Object.fromEntries(
          Object.entries(movieMetadataByTitle()).map(([title, metadata]) => [
            title,
            { metadata },
          ]),
        ),
        ...config,
      },
    });
  }

  override async enrichMetadataItems(
    items: MetadataCandidate[],
    request: MetadataEnrichItemsRequest = {},
    signal?: AbortSignal,
  ): Promise<MetadataEnrichResponse> {
    this.itemsCalls.push({ count: items.length, request: { ...request } });
    return super.enrichMetadataItems(items, request, signal);
  }
}

function asServerClient(recording: RecordingServerGroupClient): CoreClient {
  return new Proxy(recording, {
    get(target, property) {
      if (property === 'runsLocally') {
        return false;
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as CoreClient;
}

function renderPage(client: CoreClient = new RecordingByokGroupClient()) {
  const result = render(GroupPage, { props: { client } });
  const compareButton = () => byId<HTMLButtonElement>(result.container, 'compare-button');
  const rowFileInput = (id: number) =>
    byId<HTMLInputElement>(result.container, `participant-file-${id}`);
  return { ...result, compareButton, rowFileInput };
}

async function uploadParticipants(
  rowFileInput: (id: number) => HTMLInputElement,
  container: HTMLElement,
) {
  await selectFiles(rowFileInput(1), [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
  await selectFiles(rowFileInput(2), [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
  await waitFor(() => {
    expect(container.querySelectorAll('.participant-row').length).toBe(2);
    expect(byId<HTMLButtonElement>(container, 'compare-button').disabled).toBe(false);
  });
}

async function runCompare(container: HTMLElement, rowFileInput: (id: number) => HTMLInputElement) {
  await uploadParticipants(rowFileInput, container);
  await fireEvent.click(byId<HTMLButtonElement>(container, 'compare-button'));
  await waitFor(() => {
    expect(container.textContent).toContain('3 film(s) appear in at least');
  });
}

async function activateKey(container: HTMLElement) {
  const input = byId<HTMLInputElement>(container, 'tmdb-key-input');
  await fireEvent.input(input, { target: { value: TOKEN } });
  await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
  await waitFor(() => {
    expect(container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
  });
}

function waitForServerMetadata(container: HTMLElement) {
  return waitFor(() => {
    expect(container.querySelector('#group-controls')).not.toBeNull();
    expect(container.querySelector('#tmdb-key-panel')).toBeNull();
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
  document.cookie = '';
});

describe('GroupPage BYOK metadata', () => {
  it('shows the key panel, makes zero requests without a key, and keeps deterministic placeholders', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { container, rowFileInput } = renderPage();
    expect(container.querySelector('#tmdb-key-panel')).not.toBeNull();
    await runCompare(container, rowFileInput);
    expect(container.querySelector('#group-metadata-results-prompt')?.textContent).toContain(
      'Add your TMDB token',
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(container.querySelectorAll('.film-poster[data-poster-placeholder="true"]').length).toBe(3);
    expect(container.querySelector('.results img')).toBeNull();
    expect(container.querySelector('.ps-film-cell .result-card__director')).toBeNull();
    expect(container.querySelector('.ps-film-cell .result-card__overview')).toBeNull();
  });

  it('validates the token, auto-enriches an existing comparison, and clears metadata on Clear key', async () => {
    const client = new RecordingByokGroupClient();
    const fetchMock = createByokFetch();
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container, rowFileInput } = renderPage(client);
    await runCompare(container, rowFileInput);
    expect(fetchMock.calls).toHaveLength(0);
    const callsBeforeKey = fetchMock.calls.length;

    await activateKey(container);
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    expect(fetchMock.calls.length).toBeGreaterThan(callsBeforeKey);
    expect(fetchMock.calls[0].url).toBe(TMDB_CONFIGURATION_URL);
    expect(container.querySelectorAll('.ps-film-cell .result-card__director').length).toBe(3);
    expect(container.querySelectorAll('.ps-film-cell .result-card__overview').length).toBe(3);
    expect(container.textContent).toContain('Directed by Charlie Director');
    expect(container.textContent).toContain('Charlie tagline.');
    expect(container.textContent).toContain('Charlie synopsis.');
    const synopsisRows = Array.from(
      container.querySelectorAll<HTMLDetailsElement>('.ps-film-cell details.ps-synopsis'),
    );
    expect(synopsisRows).toHaveLength(3);
    expect(synopsisRows.every((details) => details.open === false)).toBe(true);
    expect(synopsisRows.map((details) => details.querySelector('summary')?.textContent)).toEqual([
      'Synopsis',
      'Synopsis',
      'Synopsis',
    ]);
    const synopsisTexts = synopsisRows.map(
      (details) => details.querySelector('.result-card__overview')?.textContent?.trim() ?? '',
    );
    expect(synopsisTexts).toContain('Charlie synopsis.');
    expect(synopsisTexts.every((text) => !text.includes('Synopsis:'))).toBe(true);
    expect(
      synopsisRows.every(
        (details) => details.querySelector('.result-card__overview')?.getAttribute('dir') === 'auto',
      ),
    ).toBe(true);
    expect(container.querySelectorAll('.results img.film-poster__image').length).toBe(3);
    expect(
      (container.querySelector('#group-metadata-disclosure')?.textContent ?? '').replace(/\s+/g, ' '),
    ).toContain('directly from your browser to TMDB');
    for (const call of fetchMock.calls) {
      expect(call.url.startsWith('https://api.themoviedb.org/3/')).toBe(true);
      expect(call.url).not.toContain(TOKEN);
      expect(call.url).not.toContain('watchlist');
      expect(call.url).not.toContain('alice');
      expect(call.init.method).toBe('GET');
      expect(call.init.credentials).toBe('omit');
      expect(call.init.headers).toEqual({
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/json',
      });
    }
    expect(container.textContent).not.toContain(TOKEN);
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');

    expect(container.querySelector('#export-group-csv')).not.toBeNull();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-clear'));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('TMDB token cleared from this page.');
    });
    expect(container.querySelector('#group-metadata-summary')).toBeNull();
    expect(container.querySelector('.ps-film-cell .result-card__director')).toBeNull();
    expect(container.querySelector('.ps-film-cell .result-card__overview')).toBeNull();
    expect(container.querySelectorAll('.film-poster[data-poster-placeholder="true"]').length).toBe(3);
    expect(container.querySelector('#group-metadata-results-prompt')).not.toBeNull();
    expect(container.querySelector('#export-group-csv')).not.toBeNull();
  });

  it('marks per-item errors as partial and retries the failed chunk', async () => {
    const client = new RecordingByokGroupClient();
    const detailErrorIds = new Set([301]);
    const fetchMock = createByokFetch({ detailErrorIds });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container, rowFileInput } = renderPage(client);
    await activateKey(container);
    await runCompare(container, rowFileInput);
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-notice')?.textContent).toContain(
        'Some film details could not be loaded.',
      );
    });
    expect(container.querySelector('#group-metadata-summary')).toBeNull();
    expect(container.querySelector('#group-metadata-retry')).not.toBeNull();
    expect(container.querySelectorAll('.film-poster[data-poster-placeholder="true"]').length).toBe(3);
    expect(byId<HTMLElement>(container, 'metadata-filter-unavailable').textContent).toContain(
      'Runtime and genre filters are disabled until TMDB metadata loading completes; retry to load the remaining film details.',
    );
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);

    detailErrorIds.clear();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'group-metadata-retry'));
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    expect(container.querySelector('#group-metadata-notice')).toBeNull();
    expect(container.querySelectorAll('.ps-film-cell .result-card__director').length).toBe(3);
  });

  it('keeps the disabled explanation copy while cancelled loading is retried', async () => {
    const client = new RecordingByokGroupClient();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gated = false;
    const fetchMock = createByokFetch({
      gate: (url) => {
        if (!gated && url.startsWith(SEARCH_PREFIX)) {
          gated = true;
          return gate;
        }
        return undefined;
      },
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container, rowFileInput } = renderPage(client);
    await activateKey(container);
    await uploadParticipants(rowFileInput, container);
    await fireEvent.click(byId<HTMLButtonElement>(container, 'compare-button'));
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-cancel')).not.toBeNull();
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'group-metadata-cancel'));
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-notice')?.textContent).toContain(
        'Metadata loading was cancelled.',
      );
    });
    expect(byId<HTMLElement>(container, 'metadata-filter-unavailable').textContent).toContain(
      'Runtime and genre filters are disabled until TMDB metadata loading completes; retry to load the remaining film details.',
    );
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(true);
    release();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'group-metadata-retry'));
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
  });

  it('clears selection and metadata when re-enrichment is rejected with an auth failure', async () => {
    const client = new RecordingByokGroupClient();
    const fetchMock = createByokFetch();
    let rejectSearch = false;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (rejectSearch && String(input).startsWith(SEARCH_PREFIX)) {
        return mockedResponse(401, '');
      }
      return fetchMock.fetchImpl(input, init);
    }) as typeof fetch;
    vi.stubGlobal('fetch', fetchImpl);
    const { container, rowFileInput } = renderPage(client);
    await runCompare(container, rowFileInput);
    await activateKey(container);
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-35'));
    await waitFor(() => expect(container.querySelectorAll('tbody tr')).toHaveLength(1));

    rejectSearch = true;
    await fireEvent.change(byId<HTMLInputElement>(container, 'overlap-threshold'), {
      target: { value: '2' },
    });
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'TMDB metadata is now off because the token was rejected.',
      );
    });
    expect(container.querySelector('.error-summary')?.textContent).toContain('TMDB rejected this token');
    expect(byId<HTMLInputElement>(container, 'genre-35').checked).toBe(false);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(byId<HTMLElement>(container, 'metadata-filter-unavailable').textContent).toContain(
      'Enter your TMDB API Read Access Token to use runtime and genre filters.',
    );
    expect(container.querySelector('#group-metadata-summary')).toBeNull();
    expect(container.querySelectorAll('.ps-film-cell .result-card__director').length).toBe(0);
    expect(container.querySelectorAll('.film-poster[data-poster-placeholder="true"]').length).toBe(3);
    expect(container.querySelector('#tmdb-key-status')).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it('clears a retained runtime/genre selection when re-enrichment matches no metadata', async () => {
    const client = new RecordingByokGroupClient();
    const entries: Record<string, ByokEntry> = Object.fromEntries(
      Object.entries(movieMetadataByTitle()).map(([title, metadata]) => [
        title,
        { status: 'matched' as const, metadata },
      ]),
    );
    const fetchMock = createByokFetch({ entries });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container, rowFileInput } = renderPage(client);
    await runCompare(container, rowFileInput);
    await activateKey(container);
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-35'));
    await waitFor(() => expect(container.querySelectorAll('tbody tr')).toHaveLength(1));

    for (const title of Object.keys(entries)) {
      entries[title] = { status: 'unmatched' };
    }
    await fireEvent.change(byId<HTMLInputElement>(container, 'overlap-threshold'), {
      target: { value: '2' },
    });
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 0 of 3 matched films/);
    });
    expect(byId<HTMLInputElement>(container, 'genre-35').checked).toBe(false);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(byId<HTMLElement>(container, 'metadata-filter-unavailable').textContent).toContain(
      'No matched films have TMDB metadata; runtime and genre filters are unavailable.',
    );
    expect(container.querySelectorAll('tbody tr')).toHaveLength(3);
  });

  it('cancels loading, keeps completed metadata, and resumes on Retry', async () => {
    const client = new RecordingByokGroupClient();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gated = false;
    const fetchMock = createByokFetch({
      gate: (url) => {
        if (!gated && url.startsWith(SEARCH_PREFIX)) {
          gated = true;
          return gate;
        }
        return undefined;
      },
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container, rowFileInput } = renderPage(client);
    await activateKey(container);
    await uploadParticipants(rowFileInput, container);
    await fireEvent.click(byId<HTMLButtonElement>(container, 'compare-button'));
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-cancel')).not.toBeNull();
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'group-metadata-cancel'));
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-notice')?.textContent).toContain(
        'Metadata loading was cancelled.',
      );
    });
    expect(container.querySelector('#group-metadata-retry')).not.toBeNull();
    expect(screen.getByRole('status').textContent).toContain('TMDB metadata loading cancelled.');
    release();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'group-metadata-retry'));
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    expect(container.querySelectorAll('.ps-film-cell .result-card__director').length).toBe(3);
  });
});

describe('GroupPage server metadata mode', () => {
  it('enriches matches through items mode paging without a key panel', async () => {
    const recording = new RecordingServerGroupClient({ max_films: 250, batch_size: 2 });
    const client = asServerClient(recording);
    const { container, rowFileInput } = renderPage(client);
    await waitForServerMetadata(container);
    await runCompare(container, rowFileInput);
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    expect(recording.itemsCalls).toEqual([
      { count: 3, request: { offset: 0, limit: 2 } },
      { count: 3, request: { offset: 2, limit: 2 } },
    ]);
    expect(container.querySelectorAll('.ps-film-cell .result-card__director').length).toBe(3);
    expect(
      (container.querySelector('#group-metadata-disclosure')?.textContent ?? '').replace(/\s+/g, ' '),
    ).toContain("through this site's API to TMDB");
    expect(container.querySelectorAll('.results img.film-poster__image').length).toBe(3);
  });

  it('shows limit guidance with zero items requests above the configured cap', async () => {
    const recording = new RecordingServerGroupClient({ max_films: 2, batch_size: 2 });
    const client = asServerClient(recording);
    const { container, rowFileInput } = renderPage(client);
    await waitForServerMetadata(container);
    await runCompare(container, rowFileInput);
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-limit')?.textContent).toContain(
        'limited to 2 matched films (3 match your threshold)',
      );
    });
    expect(recording.itemsCalls).toHaveLength(0);
    expect(container.querySelectorAll('.film-poster[data-poster-placeholder="true"]').length).toBe(3);
    expect(container.querySelector('#group-metadata-retry')).toBeNull();
    expect(container.querySelector('#group-metadata-summary')).toBeNull();
  });

  it('shows an unavailable notice when server metadata is disabled', async () => {
    const base = new FakeCoreClient();
    const client = new Proxy(base, {
      get(target, property) {
        if (property === 'runsLocally') {
          return false;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as CoreClient;
    const { container, rowFileInput } = renderPage(client);
    await waitForServerMetadata(container);
    await runCompare(container, rowFileInput);
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-unavailable')?.textContent).toContain(
        'not enabled on this server',
      );
    });
    expect(container.querySelectorAll('.film-poster[data-poster-placeholder="true"]').length).toBe(3);
  });

  it('marks server partial errors and retries from the failed offset', async () => {
    class PartialClient extends RecordingServerGroupClient {
      failFirst = true;

      override async enrichMetadataItems(
        items: MetadataCandidate[],
        request: MetadataEnrichItemsRequest = {},
        signal?: AbortSignal,
      ): Promise<MetadataEnrichResponse> {
        if (this.failFirst && request.offset === 2) {
          this.failFirst = false;
          this.itemsCalls.push({ count: items.length, request: { ...request } });
          throw new CoreError('METADATA_UNAVAILABLE', 'Metadata service is unavailable.');
        }
        return super.enrichMetadataItems(items, request, signal);
      }
    }
    const recording = new PartialClient({ max_films: 250, batch_size: 2 });
    const client = asServerClient(recording);
    const { container, rowFileInput } = renderPage(client);
    await waitForServerMetadata(container);
    await runCompare(container, rowFileInput);
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-notice')?.textContent).toContain(
        'could not be reached',
      );
    });
    expect(recording.itemsCalls).toEqual([
      { count: 3, request: { offset: 0, limit: 2 } },
      { count: 3, request: { offset: 2, limit: 2 } },
    ]);
    expect(container.querySelector('#group-metadata-retry')).not.toBeNull();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'group-metadata-retry'));
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    expect(recording.itemsCalls.at(-1)).toEqual({ count: 3, request: { offset: 2, limit: 2 } });
    expect(container.querySelectorAll('.ps-film-cell .result-card__director').length).toBe(3);
  });
});

describe('GroupPage filters with metadata', () => {
  it('gates runtime and genre controls on readiness, filters rows, and makes no new requests', async () => {
    const client = new RecordingByokGroupClient();
    const fetchMock = createByokFetch();
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container, rowFileInput } = renderPage(client);
    await runCompare(container, rowFileInput);

    expect(container.querySelector('#filters-section')).not.toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(true);
    expect(byId<HTMLElement>(container, 'metadata-filter-unavailable').textContent).toContain(
      'Enter your TMDB API Read Access Token to use runtime and genre filters.',
    );
    expect(container.querySelector('#metadata-filter-disclosure')).toBeNull();

    await activateKey(container);
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(false);
    expect(container.querySelector('#metadata-filter-unavailable')).toBeNull();
    expect(byId<HTMLElement>(container, 'metadata-filter-disclosure').textContent).toContain(
      'no new TMDb requests',
    );
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    const callsAfterEnrichment = fetchMock.calls.length;
    const rows = () => Array.from(container.querySelectorAll('tbody tr'));
    const rowText = () => rows().map((row) => row.textContent ?? '').join('\n');

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '100');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '120');
    await waitFor(() => {
      expect(rows()).toHaveLength(2);
      expect(rowText()).toContain('Charlie Meridian');
      expect(rowText()).toContain('Delta Orchard');
    });
    expect(rowText()).not.toContain('Bravo Junction');
    expect(byId<HTMLElement>(container, 'filter-match-count').textContent).toContain(
      '2 of 3 matched film(s) match your filters.',
    );
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe(
        '2 of 3 matched film(s) match your filters.',
      );
    });
    expect(fetchMock.calls.length).toBe(callsAfterEnrichment);

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '0');
    await waitFor(() => {
      expect(byId<HTMLElement>(container, 'runtime-min-error').textContent).toContain(
        'between 1 and 1440',
      );
    });
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(rows()).toHaveLength(3);

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '');
    await waitFor(() => expect(rows()).toHaveLength(3));
    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-35'));
    await waitFor(() => {
      expect(rows()).toHaveLength(1);
      expect(rows()[0].textContent).toContain('Bravo Junction');
    });
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-18'));
    await waitFor(() => expect(rows()).toHaveLength(3));
    await fireEvent.click(byId<HTMLButtonElement>(container, 'clear-genres-button'));
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(fetchMock.calls.length).toBe(callsAfterEnrichment);

    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-35'));
    await waitFor(() => expect(rows()).toHaveLength(1));
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-clear'));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('TMDB token cleared from this page.');
    });
    await new Promise((resolve) => setTimeout(resolve, 220));
    expect(screen.getByRole('status').textContent).toBe('TMDB token cleared from this page.');
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(byId<HTMLInputElement>(container, 'genre-35').checked).toBe(false);
    expect(rows()).toHaveLength(3);
  });

  it('keeps valid year filtering when runtime is invalid and handles zero state and reset (server)', async () => {
    const recording = new RecordingServerGroupClient({ max_films: 250, batch_size: 2 });
    const client = asServerClient(recording);
    const { container, rowFileInput } = renderPage(client);
    await waitForServerMetadata(container);
    await runCompare(container, rowFileInput);
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    const rows = () => Array.from(container.querySelectorAll('tbody tr'));
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2003');
    await waitFor(() => expect(rows()).toHaveLength(1));
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '0');
    await waitFor(() => {
      expect(byId<HTMLElement>(container, 'runtime-min-error').textContent).toContain(
        'between 1 and 1440',
      );
    });
    expect(rows()).toHaveLength(1);
    expect(rows()[0].textContent).toContain('Charlie Meridian');
    expect(container.querySelector('.error-summary')).toBeNull();

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '');
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2004');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2004');
    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-35'));
    await waitFor(() => {
      expect(container.querySelector('#group-zero-filter-state')?.textContent).toContain(
        'No matched films match these filters.',
      );
    });
    expect(container.querySelector('table')).toBeNull();
    expect(container.querySelector('#export-group-csv')).toBeNull();
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('No matched films match these filters.');
    });

    await fireEvent.click(byId<HTMLButtonElement>(container, 'group-clear-filters-button'));
    await waitFor(() => {
      expect(rows()).toHaveLength(3);
      expect(container.querySelector('#export-group-csv')).not.toBeNull();
    });
    expect(byId<HTMLInputElement>(container, 'year-from').value).toBe('');
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    expect(byId<HTMLInputElement>(container, 'genre-35').checked).toBe(false);
    expect(screen.getByRole('status').textContent).toBe('Filters cleared.');
  });

  it('disables runtime and genre filters above the metadata limit while year filtering works', async () => {
    const recording = new RecordingServerGroupClient({ max_films: 2, batch_size: 2 });
    const client = asServerClient(recording);
    const { container, rowFileInput } = renderPage(client);
    await waitForServerMetadata(container);
    await runCompare(container, rowFileInput);
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-limit')?.textContent).toContain(
        'limited to 2 matched films (3 match your threshold)',
      );
    });
    expect(recording.itemsCalls).toHaveLength(0);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(true);
    expect(byId<HTMLElement>(container, 'metadata-filter-unavailable').textContent).toContain(
      'unavailable above the 2-matched-film metadata limit',
    );
    const rows = () => Array.from(container.querySelectorAll('tbody tr'));
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2003');
    await waitFor(() => {
      expect(rows()).toHaveLength(1);
      expect(rows()[0].textContent).toContain('Charlie Meridian');
    });
    expect(byId<HTMLElement>(container, 'filter-match-count').textContent).toContain(
      '1 of 3 matched film(s) match your filters.',
    );
  });

  it('clears selections and disables runtime and genre filters when no metadata matches', async () => {
    const client = new RecordingByokGroupClient();
    const entries = Object.fromEntries(
      Object.keys(movieMetadataByTitle()).map((title) => [title, { status: 'unmatched' as const }]),
    );
    const fetchMock = createByokFetch({ entries });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container, rowFileInput } = renderPage(client);
    await runCompare(container, rowFileInput);
    await activateKey(container);
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 0 of 3 matched films/);
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(byId<HTMLElement>(container, 'metadata-filter-unavailable').textContent).toContain(
      'No matched films have TMDB metadata; runtime and genre filters are unavailable.',
    );
  });

  it('clears runtime/genre selections on invalidation and start over and keeps focus on edited controls', async () => {
    const recording = new RecordingServerGroupClient({ max_films: 250, batch_size: 2 });
    const client = asServerClient(recording);
    const { container, rowFileInput } = renderPage(client);
    await waitForServerMetadata(container);
    await runCompare(container, rowFileInput);
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });

    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    const genre = byId<HTMLInputElement>(container, 'genre-35');
    genre.focus();
    await fireEvent.click(genre);
    await waitFor(() => expect(container.querySelectorAll('tbody tr')).toHaveLength(1));
    expect(document.activeElement).toBe(genre);

    const runtime = byId<HTMLInputElement>(container, 'runtime-min');
    runtime.focus();
    await setInputValue(runtime, '100');
    await waitFor(() => expect(runtime.value).toBe('100'));
    expect(document.activeElement).toBe(runtime);

    await setInputValue(byId<HTMLInputElement>(container, 'participant-label-1'), 'Alice Prime');
    await waitFor(() => expect(container.querySelector('#filters-section')).toBeNull());
    expect(screen.getByRole('status').textContent).toContain('Results cleared');
    await fireEvent.click(byId<HTMLButtonElement>(container, 'compare-button'));
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    expect(byId<HTMLInputElement>(container, 'genre-35').checked).toBe(false);
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');

    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-35'));
    await waitFor(() => expect(container.querySelectorAll('tbody tr')).toHaveLength(1));
    await fireEvent.click(byId<HTMLButtonElement>(container, 'start-over-button'));
    await waitFor(() => expect(container.querySelector('#filters-section')).toBeNull());
    const freshInputs = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[id^="participant-file-"]'),
    );
    await selectFiles(freshInputs[0], [fixtureFile('group_alice.csv', 'watchlist-alice.csv')]);
    await selectFiles(freshInputs[1], [fixtureFile('group_bob.csv', 'watchlist-bob.csv')]);
    const compare = byId<HTMLButtonElement>(container, 'compare-button');
    await waitFor(() => expect(compare.disabled).toBe(false));
    await fireEvent.click(compare);
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    expect(byId<HTMLInputElement>(container, 'genre-35').checked).toBe(false);
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
  });

  it('excludes a shared film missing metadata while runtime/genre filters are active and restores it on reset', async () => {
    const recording = new RecordingServerGroupClient({
      max_films: 250,
      batch_size: 2,
      films: {
        ...Object.fromEntries(
          Object.entries(movieMetadataByTitle()).map(([title, metadata]) => [title, { metadata }]),
        ),
        'Foxtrot Lantern': { status: 'unmatched' },
      },
    });
    const client = asServerClient(recording);
    const { container, rowFileInput } = renderPage(client);
    await waitForServerMetadata(container);
    const aliceCsv =
      'Date,Name,Year,Letterboxd URI\n' +
      '2024-01-01,Alpha Harbor,2001,https://boxd.it/aaAA\n' +
      '2024-01-02,Bravo Junction,2002,https://boxd.it/bbBB\n' +
      '2024-01-03,Charlie Meridian,2003,https://boxd.it/ccCC\n' +
      '2024-01-04,Delta Orchard,2004,https://boxd.it/ddDD\n' +
      '2024-01-06,Foxtrot Lantern,2006,https://boxd.it/ffFF\n';
    const bobCsv =
      'Date,Name,Year,Letterboxd URI\n' +
      '2024-01-02,Bravo Junction,2002,https://boxd.it/bbBB\n' +
      '2024-01-03,Charlie Meridian,2003,https://boxd.it/ccCC\n' +
      '2024-01-04,Delta Orchard,2004,https://boxd.it/ddDD\n' +
      '2024-01-05,Echo Summit,2005,https://boxd.it/eeEE\n' +
      '2024-01-06,Foxtrot Lantern,2006,https://boxd.it/ffFF\n';
    await selectFiles(rowFileInput(1), [textFile('watchlist-alice.csv', aliceCsv)]);
    await selectFiles(rowFileInput(2), [textFile('watchlist-bob.csv', bobCsv)]);
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(container, 'compare-button').disabled).toBe(false);
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'compare-button'));
    await waitFor(() => expect(container.querySelectorAll('tbody tr')).toHaveLength(4));
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 4 matched films; ambiguous 0, year mismatch 0, unmatched 1, errors 0/);
    });
    const rows = () => Array.from(container.querySelectorAll('tbody tr'));
    const foxtrot = () => rows().find((row) => row.textContent?.includes('Foxtrot Lantern'));
    expect(foxtrot()).toBeTruthy();
    expect(foxtrot()?.querySelector('.result-card__director')).toBeNull();
    expect(foxtrot()?.querySelector('.result-card__tagline')).toBeNull();
    expect(foxtrot()?.querySelector('details.ps-synopsis')).toBeNull();
    expect(
      container.querySelectorAll('.film-poster[data-poster-placeholder="true"]').length,
    ).toBe(1);
    const callsAfterLoad = recording.itemsCalls.length;
    expect(callsAfterLoad).toBeGreaterThan(0);

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '100');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '120');
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((row) => row.textContent ?? '').join('\n')).not.toContain('Foxtrot Lantern');
    expect(rows().map((row) => row.textContent ?? '').join('\n')).toContain('Charlie Meridian');
    expect(rows().map((row) => row.textContent ?? '').join('\n')).toContain('Delta Orchard');

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '');
    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-35'));
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(rows()[0].textContent).toContain('Bravo Junction');
    expect(rows().map((row) => row.textContent ?? '').join('\n')).not.toContain('Foxtrot Lantern');
    expect(recording.itemsCalls).toHaveLength(callsAfterLoad);

    await fireEvent.click(byId<HTMLButtonElement>(container, 'reset-filters-button'));
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(foxtrot()).toBeTruthy();
    expect(recording.itemsCalls).toHaveLength(callsAfterLoad);
  });

  class GatedServerGroupClient extends RecordingServerGroupClient {
    gateNextRun = false;
    releaseGate: (() => void) | null = null;

    override async enrichMetadataItems(
      items: MetadataCandidate[],
      request: MetadataEnrichItemsRequest = {},
      signal?: AbortSignal,
    ): Promise<MetadataEnrichResponse> {
      if (this.gateNextRun) {
        this.gateNextRun = false;
        await new Promise<void>((resolve) => {
          this.releaseGate = resolve;
        });
      }
      return super.enrichMetadataItems(items, request, signal);
    }
  }

  it('keeps selections inactive while re-enrichment loads and reapplies them after completion', async () => {
    const recording = new GatedServerGroupClient({ max_films: 250, batch_size: 2 });
    const client = asServerClient(recording);
    const { container } = renderPage(client);
    await waitForServerMetadata(container);
    const multi = byId<HTMLInputElement>(container, 'group-multi-files');
    await selectFiles(multi, [
      fixtureFile('group_alice.csv', 'watchlist-alice.csv'),
      fixtureFile('group_bob.csv', 'watchlist-bob.csv'),
      fixtureFile('group_carol.csv', 'watchlist-carol.csv'),
    ]);
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(container, 'compare-button').disabled).toBe(false);
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'compare-button'));
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 3 of 3 matched films/);
    });
    const rows = () => Array.from(container.querySelectorAll('tbody tr'));
    expect(rows()).toHaveLength(3);

    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-35'));
    await waitFor(() => {
      expect(rows()).toHaveLength(1);
      expect(rows()[0].textContent).toContain('Bravo Junction');
    });

    recording.gateNextRun = true;
    await setInputValue(byId<HTMLInputElement>(container, 'overlap-threshold'), '3');
    await waitFor(() => {
      expect(recording.releaseGate).not.toBeNull();
      expect(container.querySelector('#group-metadata-progress')).not.toBeNull();
    });
    expect(byId<HTMLInputElement>(container, 'genre-35').checked).toBe(true);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(byId<HTMLElement>(container, 'metadata-filter-unavailable').textContent).toContain(
      'will become available when TMDB metadata loading completes',
    );
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((row) => row.textContent ?? '').join('\n')).toContain('Charlie Meridian');
    expect(rows().map((row) => row.textContent ?? '').join('\n')).toContain('Delta Orchard');

    recording.releaseGate?.();
    await waitFor(() => {
      expect(
        (container.querySelector('#group-metadata-summary')?.textContent ?? '').replace(/\s+/g, ' '),
      ).toMatch(/Matched 2 of 2 matched films/);
    });
    await waitFor(() => {
      expect(container.querySelector('#group-zero-filter-state')).not.toBeNull();
    });
    expect(container.querySelector('table')).toBeNull();
    expect(byId<HTMLInputElement>(container, 'genre-35').checked).toBe(true);
  });
});

describe('GroupPage BYOK remembered token and request counter', () => {
  it('persists, restores with its request count, and clears the saved session', async () => {
    vi.stubGlobal('fetch', createByokFetch().fetchImpl);
    const first = renderPage();
    await fireEvent.click(byId<HTMLInputElement>(first.container, 'tmdb-key-remember'));
    await fireEvent.input(byId<HTMLInputElement>(first.container, 'tmdb-key-input'), {
      target: { value: TOKEN },
    });
    await fireEvent.click(byId<HTMLButtonElement>(first.container, 'tmdb-key-submit'));
    await waitFor(() => {
      expect(first.container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
    });
    expect(loadStoredTmdbSession()?.requestCount).toBe(1);
    expect(first.container.querySelector('#tmdb-key-request-count')?.textContent).toContain('1');
    first.unmount();

    const secondFetch = createByokFetch();
    vi.stubGlobal('fetch', secondFetch.fetchImpl);
    const second = renderPage(new RecordingByokGroupClient());
    await waitFor(() => {
      expect(second.container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
    });
    expect(loadStoredTmdbSession()?.requestCount).toBe(2);
    expect(second.container.querySelector('#tmdb-key-request-count')?.textContent).toContain('2');
    expect(byId<HTMLInputElement>(second.container, 'tmdb-key-remember').checked).toBe(true);
    await fireEvent.click(byId<HTMLButtonElement>(second.container, 'tmdb-key-clear'));
    expect(loadStoredTmdbSession()).toBeNull();
    expect(second.container.querySelector('#tmdb-key-request-count')).toBeNull();
    expect(second.container.textContent).not.toContain(TOKEN);
  });

  it('turns TMDB metadata off and back on for the session without clearing the active token', async () => {
    const client = new RecordingByokGroupClient();
    const fetchMock = createByokFetch();
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container, rowFileInput } = renderPage(client);
    await runCompare(container, rowFileInput);
    await activateKey(container);
    await waitFor(() => {
      expect(container.querySelectorAll('.ps-film-cell .result-card__director').length).toBe(3);
    });
    await fireEvent.click(byId<HTMLInputElement>(container, 'tmdb-key-session-toggle'));
    await waitFor(() => {
      expect(container.querySelector('#group-metadata-session-off')).not.toBeNull();
    });
    expect(container.querySelectorAll('.ps-film-cell .result-card__director').length).toBe(0);
    expect(container.querySelector('#tmdb-key-clear')).not.toBeNull();
    expect(container.querySelector('#tmdb-key-session-status')?.textContent).toContain(
      'disabled for this session',
    );
    expect(container.querySelector('#metadata-filter-unavailable')?.textContent).toContain(
      'turned off for this session',
    );
    expect(container.querySelector('#group-metadata-results-prompt')).toBeNull();
    const callsWhileOff = fetchMock.calls.length;
    expect(callsWhileOff).toBeGreaterThan(0);
    expect(container.querySelectorAll('.film-poster[data-poster-placeholder="true"]').length).toBe(3);

    await fireEvent.click(byId<HTMLInputElement>(container, 'tmdb-key-session-toggle'));
    await waitFor(() => {
      expect(container.querySelectorAll('.ps-film-cell .result-card__director').length).toBe(3);
    });
    expect(container.querySelector('#tmdb-key-session-status')).toBeNull();
    expect(container.querySelector('#group-metadata-session-off')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('turned back on for this session');
    expect(fetchMock.calls.length).toBeGreaterThan(callsWhileOff);
  });

  it('announces a remember save failure in the status region without losing the active token', async () => {
    vi.stubGlobal('fetch', createByokFetch().fetchImpl);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const { container } = renderPage();
    await fireEvent.click(byId<HTMLInputElement>(container, 'tmdb-key-remember'));
    await fireEvent.input(byId<HTMLInputElement>(container, 'tmdb-key-input'), {
      target: { value: TOKEN },
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
    await waitFor(() => {
      expect(container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
    });
    const notice = byId<HTMLElement>(container, 'tmdb-key-remember-notice').textContent ?? '';
    expect(notice).toContain('could not be saved in this browser');
    expect(screen.getByRole('status').textContent).toContain('TMDB token accepted');
    expect(screen.getByRole('status').textContent).toContain('could not be saved in this browser');
    expect(loadStoredTmdbSession()).toBeNull();
    setItem.mockRestore();
  });
});
