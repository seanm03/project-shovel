import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import RandomPage from '../../src/routes/random/RandomPage.svelte';
import {
  CoreError,
  FakeCoreClient,
  TMDB_API_BASE,
  TMDB_CONFIGURATION_URL,
  TMDB_SESSION_STORAGE_KEY,
  WATCHLIST_METADATA_STORAGE_KEY,
  addUtcMonths,
  loadStoredTmdbSession,
  loadStoredWatchlistMetadata,
  loadStoredWatchlistMetadataOverview,
  parseWatchlistCacheIdentity,
  saveStoredTmdbSession,
  saveStoredWatchlistMetadata,
  type CoreClient,
  type FakeMetadataConfig,
  type FilmMetadata,
  type Filters,
  type MetadataCandidateList,
  type MetadataEnrichRequest,
  type MetadataEnrichResponse,
  type MetadataMatchStatus,
  type RandomPickerOutput,
  type RandomRequestOptions,
  type TmdbItemResolution,
  type TmdbMatcher,
  type TmdbSearchDecision,
  type WatchlistFileInput,
} from '../../src/lib/core';
import { generateCsv } from '../helpers/csv';
import { byId, fixtureFile, makeFile, selectFiles, setInputValue } from './helpers';

const TOKEN = 'test-read-access-token';
const SEARCH_PREFIX = `${TMDB_API_BASE}search/movie?`;
const DETAILS_PREFIX = `${TMDB_API_BASE}movie/`;

function makeMetadata(overrides: Partial<FilmMetadata> = {}): FilmMetadata {
  return {
    tmdb_id: 101,
    runtime_minutes: 100,
    genres: [{ id: 28, name: 'Action' }],
    director: 'Jane Director',
    tagline: 'A memorable tagline.',
    overview: 'A memorable synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/first.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/first.jpg',
    ...overrides,
  };
}

function allMovieMetadata(): Record<string, FilmMetadata> {
  return {
    'First Light': makeMetadata({ tmdb_id: 1, runtime_minutes: 100, genres: [{ id: 28, name: 'Action' }] }),
    'Second Wind': makeMetadata({
      tmdb_id: 2,
      runtime_minutes: 130,
      genres: [{ id: 18, name: 'Drama' }],
      poster_url: 'https://image.tmdb.org/t/p/w500/second.jpg',
      poster_thumb_url: 'https://image.tmdb.org/t/p/w342/second.jpg',
    }),
    'Third Coast': makeMetadata({ tmdb_id: 3, runtime_minutes: 90, genres: [{ id: 28, name: 'Action' }] }),
    'Fourth Estate': makeMetadata({ tmdb_id: 4, runtime_minutes: 110, genres: [{ id: 35, name: 'Comedy' }] }),
    'Fifth Element': makeMetadata({
      tmdb_id: 5,
      runtime_minutes: 126,
      genres: [{ id: 878, name: 'Science Fiction' }],
    }),
  };
}

interface ByokEntry {
  status?: MetadataMatchStatus;
  metadata?: FilmMetadata;
}

function allEntries(overrides: Record<string, ByokEntry> = {}): Record<string, ByokEntry> {
  const entries: Record<string, ByokEntry> = {};
  for (const [title, metadata] of Object.entries(allMovieMetadata())) {
    entries[title] = { status: 'matched', metadata };
  }
  return { ...entries, ...overrides };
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

interface ByokFixture {
  entries?: Record<string, ByokEntry>;
  configurationResponses?: Array<{ status: number; headers?: Record<string, string> }>;
  searchStatus?: number;
  searchHeaders?: Record<string, string>;
  detailsStatus?: number;
  detailErrorIds?: Set<number>;
  gate?: (url: string, callIndex: number) => Promise<void> | void;
}

function createByokFetch(fixture: ByokFixture = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let configIndex = 0;
  const entries = fixture.entries ?? allEntries();
  const findMetadata = (id: number) =>
    Object.values(entries).find((entry) => entry.metadata?.tmdb_id === id)?.metadata ??
    makeMetadata({ tmdb_id: id });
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
      const responses = fixture.configurationResponses;
      const response =
        responses && responses.length > 0
          ? responses[Math.min(configIndex, responses.length - 1)]
          : { status: 200, headers: {} };
      configIndex += 1;
      return mockedResponse(response.status, '{}', response.headers);
    }
    if (fixture.searchStatus !== undefined) {
      return mockedResponse(fixture.searchStatus, '', fixture.searchHeaders);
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
      if (fixture.detailsStatus !== undefined) {
        return mockedResponse(fixture.detailsStatus);
      }
      if (fixture.detailErrorIds?.has(id)) {
        return mockedResponse(
          200,
          JSON.stringify({ resolution: { status: 'error', metadata: null } }),
        );
      }
      return mockedResponse(
        200,
        JSON.stringify({ resolution: { status: 'matched', metadata: findMetadata(id) } }),
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

class RecordingByokClient extends FakeCoreClient {
  candidateCalls: Array<Filters | undefined> = [];
  countCalls: Array<{ filters?: Filters; metadata?: Record<string, FilmMetadata> }> = [];
  pickCalls: Array<{ options: RandomRequestOptions; metadata?: Record<string, FilmMetadata> }> = [];

  constructor() {
    super({ tmdbMatcher: createFakeMatcher() });
  }

  override async listMetadataCandidates(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
  ): Promise<MetadataCandidateList> {
    this.candidateCalls.push(filters ? { ...filters } : undefined);
    return super.listMetadataCandidates(input, filters, signal);
  }

  override async countEligible(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
    metadata?: Record<string, FilmMetadata>,
  ): Promise<number> {
    this.countCalls.push({
      filters: filters ? { ...filters } : undefined,
      metadata: metadata ? { ...metadata } : undefined,
    });
    return super.countEligible(input, filters, signal, metadata);
  }

  override async pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
    signal?: AbortSignal,
    metadata?: Record<string, FilmMetadata>,
  ): Promise<RandomPickerOutput> {
    this.pickCalls.push({
      options: { ...options, filters: options.filters ? { ...options.filters } : undefined },
      metadata: metadata ? { ...metadata } : undefined,
    });
    return super.pickRandom(input, options, signal, metadata);
  }
}

function cloneRequest(request: MetadataEnrichRequest): MetadataEnrichRequest {
  return {
    ...request,
    keys: request.keys ? [...request.keys] : undefined,
    filters: request.filters ? { ...request.filters } : undefined,
  };
}

class RecordingMetadataClient extends FakeCoreClient {
  enrichCalls: MetadataEnrichRequest[] = [];
  completedEnrichCalls = 0;
  countCalls: Array<{ filters?: Filters; metadata?: Record<string, FilmMetadata> }> = [];
  pickCalls: Array<{ options: RandomRequestOptions; metadata?: Record<string, FilmMetadata> }> = [];

  constructor(options: { metadata: FakeMetadataConfig }) {
    super(options);
  }

  override async enrichMetadata(
    input: WatchlistFileInput,
    request: MetadataEnrichRequest,
    signal?: AbortSignal,
  ): Promise<MetadataEnrichResponse> {
    this.enrichCalls.push(cloneRequest(request));
    try {
      return await super.enrichMetadata(input, request, signal);
    } finally {
      this.completedEnrichCalls += 1;
    }
  }

  override async countEligible(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
    metadata?: Record<string, FilmMetadata>,
  ): Promise<number> {
    this.countCalls.push({
      filters: filters ? { ...filters } : undefined,
      metadata: metadata ? { ...metadata } : undefined,
    });
    return super.countEligible(input, filters, signal, metadata);
  }

  override async pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
    signal?: AbortSignal,
    metadata?: Record<string, FilmMetadata>,
  ): Promise<RandomPickerOutput> {
    this.pickCalls.push({
      options: { ...options, filters: options.filters ? { ...options.filters } : undefined },
      metadata: metadata ? { ...metadata } : undefined,
    });
    return super.pickRandom(input, options, signal, metadata);
  }
}

function createServerHarness(config: Partial<FakeMetadataConfig> = {}) {
  const recording = new RecordingMetadataClient({
    metadata: {
      enabled: true,
      batch_size: 25,
      films: Object.fromEntries(
        Object.entries(allMovieMetadata()).map(([title, metadata]) => [
          title,
          { metadata },
        ]),
      ),
      ...config,
    },
  });
  const client = new Proxy(recording, {
    get(target, property) {
      if (property === 'runsLocally') {
        return false;
      }
      const value = Reflect.get(target, property, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }) as CoreClient;
  return { client, recording };
}

function renderPage(client: CoreClient) {
  const result = render(RandomPage, { props: { client } });
  const input = () => byId<HTMLInputElement>(result.container, 'random-watchlist-file');
  const pickButton = () => byId<HTMLButtonElement>(result.container, 'pick-button');
  return { ...result, input, pickButton };
}

async function loadSmall(input: HTMLInputElement, container: HTMLElement) {
  await selectFiles(input, [fixtureFile('valid_small.csv', 'watchlist.csv')]);
  await waitFor(() => {
    expect(container.textContent).toContain('Found 5 film(s)');
  });
}

function openFilters(container: HTMLElement) {
  const summary = container.querySelector('#filters-section summary');
  expect(summary).not.toBeNull();
  return fireEvent.click(summary!);
}

async function activateByokKey(container: HTMLElement, token = TOKEN) {
  const input = byId<HTMLInputElement>(container, 'tmdb-key-input');
  await fireEvent.input(input, { target: { value: token } });
  await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
  await waitFor(() => {
    expect(container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
  });
}

function waitForServerMetadata(container: HTMLElement) {
  return waitFor(() => {
    expect(container.querySelector('#metadata-results-disclosure')).not.toBeNull();
  });
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('RandomPage metadata without a local matcher', () => {
  it('keeps default fake mode metadata-free with no controls and fallback posters', async () => {
    const { input, pickButton, container } = renderPage(new FakeCoreClient());
    await loadSmall(input(), container);
    await delay(0);
    expect(container.querySelector('#tmdb-key-panel')).toBeNull();
    expect(container.querySelector('#metadata-results-opt-in')).toBeNull();
    expect(container.querySelector('#metadata-filter-opt-in')).toBeNull();
    expect(container.querySelector('#runtime-min')).toBeNull();
    expect(container.querySelector('#genres-trigger')).toBeNull();
    expect(container.querySelector('#metadata-unavailable-notice')).toBeNull();
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.results img')).toBeNull();
    expect(
      container.querySelector('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).not.toBeNull();
  });

  it('shows a muted notice instead of metadata controls when HTTP metadata is disabled', async () => {
    const remoteClient = new Proxy(new FakeCoreClient(), {
      get(target, property) {
        if (property === 'runsLocally') {
          return false;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as CoreClient;
    const { input, pickButton, container } = renderPage(remoteClient);
    await loadSmall(input(), container);
    await openFilters(container);
    const notice = await waitFor(() => {
      const element = container.querySelector('#metadata-unavailable-notice');
      expect(element).not.toBeNull();
      return element!;
    });
    expect(notice.textContent).toContain('metadata service');
    expect(container.querySelector('#tmdb-key-panel')).toBeNull();
    expect(container.querySelector('#metadata-results-opt-in')).toBeNull();
    expect(container.querySelector('#metadata-filter-opt-in')).toBeNull();
    expect(container.querySelector('#runtime-min')).toBeNull();
    expect(pickButton().disabled).toBe(false);
  });
});

describe('RandomPage BYOK metadata (mocked TMDb transport)', () => {
  it('shows the key panel, disables runtime/genres, and makes zero requests without a key', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);

    const panel = byId<HTMLElement>(container, 'tmdb-key-panel');
    expect(panel).not.toBeNull();
    const keyInput = byId<HTMLInputElement>(container, 'tmdb-key-input');
    expect(keyInput.type).toBe('password');
    expect(keyInput.getAttribute('autocomplete')).toBe('off');
    expect(keyInput.value).toBe('');
    expect(container.querySelector('#metadata-results-opt-in')).toBeNull();
    expect(container.querySelector('#metadata-filter-opt-in')).toBeNull();
    expect(byId<HTMLElement>(container, 'metadata-results-prompt').textContent).toContain(
      'Add your TMDB token above',
    );
    expect(container.querySelector('#metadata-filter-disclosure')).toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(true);
    expect(byId<HTMLElement>(container, 'metadata-filter-unavailable').textContent).toContain(
      'Enter your TMDB API Read Access Token',
    );
    expect(container.querySelector('#metadata-results-disclosure')).toBeNull();

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.results img')).toBeNull();
    expect(container.querySelector('.result-card__director')).toBeNull();
    expect(container.querySelector('.result-card__tagline')).toBeNull();
    expect(container.querySelector('.result-card__overview')).toBeNull();
    expect(
      container.querySelector('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).not.toBeNull();
    expect(fetchMock.calls).toHaveLength(0);
    expect(keyInput.value).toBe('');
  });

  it('orders Filters above the TMDB key panel after upload and pairs range inputs in rows', async () => {
    const client = new RecordingByokClient();
    vi.stubGlobal('fetch', createByokFetch({ entries: allEntries() }).fetchImpl);
    const { input, container } = renderPage(client);
    await loadSmall(input(), container);

    const filters = byId<HTMLElement>(container, 'filters-section');
    const keyPanel = byId<HTMLElement>(container, 'tmdb-key-panel');
    expect(
      filters.compareDocumentPosition(keyPanel) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const yearRow = byId<HTMLElement>(container, 'year-from').closest('.ps-range');
    expect(yearRow).not.toBeNull();
    expect(yearRow?.contains(byId<HTMLElement>(container, 'year-to'))).toBe(true);

    await openFilters(container);
    const runtimeRow = byId<HTMLElement>(container, 'runtime-min').closest('.ps-range');
    expect(runtimeRow).not.toBeNull();
    expect(runtimeRow?.contains(byId<HTMLElement>(container, 'runtime-max'))).toBe(true);
  });

  it('rejects malformed tokens locally without requests or token echo', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container } = renderPage(client);
    const keyInput = byId<HTMLInputElement>(container, 'tmdb-key-input');
    const malformed = `secret-prefix-${'x'.repeat(1_024)}`;
    await fireEvent.input(keyInput, { target: { value: malformed } });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'too long to be a TMDB API Read Access Token',
      );
    });
    expect(fetchMock.calls).toHaveLength(0);
    expect(keyInput.value).toBe('');
    expect(container.textContent).not.toContain('secret-prefix');
    expect(byId<HTMLElement>(container, 'tmdb-key-error').textContent).not.toContain('secret-prefix');
  });

  it('validates a token, clears the input, auto-enriches an existing pick, and leaks no token', async () => {
    localStorage.clear();
    sessionStorage.clear();
    document.cookie = '';
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(fetchMock.calls).toHaveLength(0);
    expect(container.querySelector('.results img')).toBeNull();

    const keyInput = byId<HTMLInputElement>(container, 'tmdb-key-input');
    await fireEvent.input(keyInput, { target: { value: ` ${TOKEN} ` } });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
    await waitFor(() => {
      expect(container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
      expect(container.querySelector('.result-card .film-poster__image')).not.toBeNull();
      expect(container.querySelector('.result-card__director')?.textContent).toContain(
        'Directed by Jane Director',
      );
    });
    const overview = container.querySelector('.result-card__overview');
    const tagline = container.querySelector('.result-card__tagline');
    expect(overview).not.toBeNull();
    expect(overview?.getAttribute('dir')).toBe('auto');
    const overviewLabel = overview?.querySelector('.visually-hidden');
    expect(overviewLabel?.textContent).toBe('Synopsis: ');
    expect(overview?.firstElementChild).toBe(overviewLabel);
    expect(overview?.textContent).toContain('Synopsis:');
    expect(overview?.textContent).toContain('A memorable synopsis.');
    expect(tagline).not.toBeNull();
    expect(
      tagline!.compareDocumentPosition(overview!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(keyInput.value).toBe('');
    expect(container.textContent).not.toContain(TOKEN);
    expect(screen.getByRole('status').textContent).toContain('TMDB token accepted');
    expect(byId<HTMLElement>(container, 'metadata-results-disclosure').textContent).toContain(
      'directly from your browser to TMDB',
    );
    expect(container.querySelector('#tmdb-key-clear')).not.toBeNull();

    const configCall = fetchMock.calls[0];
    expect(configCall.url).toBe(TMDB_CONFIGURATION_URL);
    expect(configCall.init.method).toBe('GET');
    expect(configCall.init.credentials).toBe('omit');
    expect(configCall.init.cache).toBe('no-store');
    expect(configCall.init.redirect).toBe('error');
    expect(configCall.init.referrerPolicy).toBe('no-referrer');
    expect(configCall.init.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/json',
    });
    expect(fetchMock.calls.length).toBeGreaterThan(1);
    for (const call of fetchMock.calls) {
      expect(call.url.startsWith('https://api.themoviedb.org/3/')).toBe(true);
      expect(call.url).not.toContain(TOKEN);
      expect(call.url).not.toContain('api_key');
      expect(call.url).not.toContain('boxd.it');
      expect(call.url).not.toContain('Date%2CName');
      expect(call.init.method).toBe('GET');
      expect(call.init.body).toBeUndefined();
      expect(call.init.headers).toEqual({
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/json',
      });
    }
    expect(localStorage.getItem(TMDB_SESSION_STORAGE_KEY)).toBeNull();
    const storedValues = Array.from({ length: localStorage.length }, (_, index) =>
      localStorage.getItem(localStorage.key(index) ?? '') ?? '',
    ).join('\n');
    expect(storedValues).not.toContain(TOKEN);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');
  });

  it('omits the synopsis when the overview is blank while keeping other metadata', async () => {
    const client = new RecordingByokClient();
    const entries = allEntries(
      Object.fromEntries(
        Object.keys(allMovieMetadata()).map((title, index) => [
          title,
          {
            status: 'matched' as const,
            metadata: makeMetadata({
              tmdb_id: index + 1,
              tagline: 'Still a tagline.',
              overview: '   ',
            }),
          },
        ]),
      ),
    );
    const fetchMock = createByokFetch({ entries });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    await activateByokKey(container);
    await waitFor(() => {
      expect(container.querySelector('.result-card__director')?.textContent).toContain(
        'Directed by Jane Director',
      );
    });
    expect(container.querySelector('.result-card__tagline')?.textContent).toContain(
      'Still a tagline.',
    );
    expect(container.querySelector('.result-card__overview')).toBeNull();
  });

  it('ignores stale results metadata after roll again changes the pick', async () => {
    const gateControl: { release?: () => void } = {};
    const detailsUrl = `${TMDB_API_BASE}movie/1?language=en-US&append_to_response=credits`;
    const fetchMock = createByokFetch({
      detailErrorIds: new Set([1]),
      gate: (url) => {
        if (url === detailsUrl) {
          return new Promise<void>((resolve) => {
            gateControl.release = resolve;
          });
        }
        return undefined;
      },
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    class SequencedByokClient extends RecordingByokClient {
      picks = 0;

      override async pickRandom(
        input: WatchlistFileInput,
        options: RandomRequestOptions,
        signal?: AbortSignal,
        metadata?: Record<string, FilmMetadata>,
      ): Promise<RandomPickerOutput> {
        const real = await super.pickRandom(input, options, signal, metadata);
        this.picks += 1;
        if (this.picks === 1) {
          return {
            ...real,
            results: [
              {
                title: 'First Light',
                year: 2001,
                letterboxd_uri: 'https://boxd.it/aa01',
                key: 'boxd:aa01',
              },
            ],
          };
        }
        return {
          ...real,
          results: [
            {
              title: 'Second Wind',
              year: 2002,
              letterboxd_uri: 'https://boxd.it/bb02',
              key: 'boxd:bb02',
              metadata: makeMetadata({
                tmdb_id: 2,
                director: 'Second Director',
                tagline: 'Second tagline.',
                poster_url: 'https://image.tmdb.org/t/p/w500/second.jpg',
                poster_thumb_url: 'https://image.tmdb.org/t/p/w342/second.jpg',
              }),
            },
          ],
        };
      }
    }
    const { input, pickButton, container } = renderPage(new SequencedByokClient());
    await loadSmall(input(), container);
    await activateByokKey(container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#results-metadata-loading')).not.toBeNull();
      expect(pickButton().disabled).toBe(false);
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'roll-again-button'));
    await waitFor(() => {
      expect(container.textContent).toContain('Second Wind (2002)');
    });
    gateControl.release?.();
    await delay(20);
    expect(container.querySelector('#results-metadata-notice')).toBeNull();
    expect(container.querySelector('.result-card__director')?.textContent).toContain(
      'Second Director',
    );
  });

  it('shows a static invalid-token error on 401 and keeps CSV-only picking usable', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({
      entries: allEntries(),
      configurationResponses: [{ status: 401 }],
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await fireEvent.input(byId<HTMLInputElement>(container, 'tmdb-key-input'), {
      target: { value: TOKEN },
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'TMDB rejected this token',
      );
    });
    expect(fetchMock.calls).toHaveLength(1);
    expect(container.querySelector('.error-summary')?.textContent).not.toContain(TOKEN);
    expect(container.textContent).not.toContain(TOKEN);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(container.querySelector('#tmdb-key-clear')).not.toBeNull();
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.results img')).toBeNull();
    expect(fetchMock.calls).toHaveLength(1);
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-clear'));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('TMDB token cleared');
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it('retains a token for manual retry after a transient validation failure', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({
      entries: allEntries(),
      configurationResponses: [
        { status: 429, headers: { 'retry-after': '5' } },
        { status: 200 },
      ],
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container } = renderPage(client);
    await fireEvent.input(byId<HTMLInputElement>(container, 'tmdb-key-input'), {
      target: { value: TOKEN },
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
    await waitFor(() => {
      expect(byId<HTMLElement>(container, 'tmdb-key-notice').textContent).toContain(
        'rate limiting',
      );
      expect(byId<HTMLElement>(container, 'tmdb-key-notice').textContent).toContain('5 second');
    });
    expect(fetchMock.calls).toHaveLength(1);
    expect(container.querySelector('#tmdb-key-retry')).not.toBeNull();
    expect(container.querySelector('#tmdb-key-clear')).not.toBeNull();
    expect(byId<HTMLInputElement>(container, 'tmdb-key-input').value).toBe('');
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-retry'));
    await waitFor(() => {
      expect(container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
    });
    expect(fetchMock.calls).toHaveLength(2);
    expect(fetchMock.calls.every((call) => call.url === TMDB_CONFIGURATION_URL)).toBe(true);
  });

  it('checks candidates lazily during Pick and only exhausts when the filters need every candidate', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    const callsAfterKey = fetchMock.calls.length;
    expect(callsAfterKey).toBe(1);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2000');
    await delay(350);
    expect(client.candidateCalls).toHaveLength(0);
    expect(fetchMock.calls).toHaveLength(callsAfterKey);

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '95');
    await delay(350);
    expect(client.candidateCalls).toHaveLength(0);
    expect(fetchMock.calls).toHaveLength(callsAfterKey);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 1 of 1 checked candidate films/,
      );
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('Second Wind');
    });
    expect(client.candidateCalls[0]).toEqual({ year_from: 2000, year_to: 2004 });
    // One search and one details lookup for the first matching candidate only.
    expect(fetchMock.calls).toHaveLength(callsAfterKey + 2);
    expect(
      fetchMock.calls
        .filter((call) => call.url.startsWith(SEARCH_PREFIX))
        .map((call) => new URL(call.url).searchParams.get('query')),
    ).toEqual(['Second Wind']);
    expect(container.querySelector('#metadata-match-summary')?.getAttribute('role')).toBeNull();
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);
    });

    const genresTrigger = byId<HTMLButtonElement>(container, 'genres-trigger');
    expect(genresTrigger.disabled).toBe(false);
    await fireEvent.click(genresTrigger);
    expect(genresTrigger.getAttribute('aria-expanded')).toBe('true');
    const panel = byId<HTMLDivElement>(container, 'genres-panel');
    expect(panel.querySelectorAll('label span')).toHaveLength(19);
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-28'));
    expect(genresTrigger.textContent).toContain('1 genre selected');
    await fireEvent.keyDown(panel.querySelector('#genre-28')!, { key: 'Escape' });
    expect(genresTrigger.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(genresTrigger);
    await fireEvent.click(genresTrigger);
    await fireEvent.click(byId<HTMLButtonElement>(container, 'clear-genres-button'));
    expect(genresTrigger.textContent).toContain('All genres');

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '120');
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-28'));
    await waitFor(() => {
      expect(container.querySelector('#filter-match-count')?.textContent).toContain('4 of 5');
    });
    const partialCount = client.countCalls[client.countCalls.length - 1];
    expect(partialCount.filters).toEqual({ year_from: 2000, year_to: 2004 });
    expect(partialCount.metadata).toBeUndefined();

    await setInputValue(byId<HTMLInputElement>(container, 'sample-count'), '2');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'Only 1 matching film(s) are available, but 2 were requested.',
      );
    });
    await waitFor(() => {
      expect(container.querySelector('#filter-match-count')?.textContent).toContain('1 of 5');
    });
    const fullCount = client.countCalls[client.countCalls.length - 1];
    expect(fullCount.filters).toEqual({
      year_from: 2000,
      year_to: 2004,
      runtime_from: 95,
      runtime_to: 120,
      genres: [28],
    });
    expect(Object.keys(fullCount.metadata ?? {})).toHaveLength(4);

    await setInputValue(byId<HTMLInputElement>(container, 'sample-count'), '1');
    const callsBeforeCachedPick = fetchMock.calls.length;
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('First Light');
    });
    expect(fetchMock.calls).toHaveLength(callsBeforeCachedPick);
    const lastPick = client.pickCalls[client.pickCalls.length - 1];
    expect(lastPick.options.filters).toEqual({
      year_from: 2000,
      year_to: 2004,
      runtime_from: 95,
      runtime_to: 120,
      genres: [28],
    });
    await waitFor(() => {
      expect(container.querySelector('.result-card__director')?.textContent).toContain(
        'Jane Director',
      );
      expect(container.querySelector('.results img')).not.toBeNull();
    });
  });

  it('checks only the films needed to fill the requested sample and reports early-stop scope', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = new RecordingByokClient();
    const entries: Record<string, ByokEntry> = {};
    for (let index = 0; index < 30; index += 1) {
      entries[`Synthetic Film ${index}`] = {
        status: 'matched',
        metadata: makeMetadata({
          tmdb_id: 100 + index,
          runtime_minutes: 100,
          genres: [{ id: 28, name: 'Action' }],
        }),
      };
    }
    const fetchMock = createByokFetch({ entries });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await selectFiles(input(), [
      makeFile('watchlist.csv', new TextEncoder().encode(generateCsv(30))),
    ]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 30 film(s)');
    });
    await openFilters(container);
    await activateByokKey(container);
    expect(fetchMock.calls).toHaveLength(1);

    await setInputValue(byId<HTMLInputElement>(container, 'sample-count'), '4');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);
    expect(fetchMock.calls).toHaveLength(1);

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelectorAll('.result-card')).toHaveLength(4);
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 4 of 4 checked candidate films/,
      );
    });
    expect(client.candidateCalls).toHaveLength(1);
    expect(fetchMock.calls).toHaveLength(9);
    expect(fetchMock.calls.filter((call) => call.url.startsWith(SEARCH_PREFIX))).toHaveLength(4);
    expect(fetchMock.calls.filter((call) => call.url.startsWith(DETAILS_PREFIX))).toHaveLength(4);
    expect(screen.getByRole('status').textContent).toContain(
      'Picked 4 film(s) matching your Runtime/Genres filters (checked 4 of 30 candidate films).',
    );
    expect(container.querySelector('.result-card__meta')).toBeNull();
  });

  it('reuses cached lookups for this watchlist across rolls, filter edits, and same-slot re-uploads', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('Second Wind');
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 1 of 1 checked candidate films/,
      );
    });
    const callsAfterFirstPick = fetchMock.calls.length;
    expect(callsAfterFirstPick).toBe(3);
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);
    });

    const picksBeforeRoll = client.pickCalls.length;
    await fireEvent.click(byId<HTMLButtonElement>(container, 'roll-again-button'));
    await waitFor(() => {
      expect(client.pickCalls.length).toBeGreaterThan(picksBeforeRoll);
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('Second Wind');
    });
    await delay(50);
    expect(fetchMock.calls).toHaveLength(callsAfterFirstPick);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2002');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2002');
    await waitFor(() => {
      expect(container.querySelector('#filter-match-count')?.textContent).toContain('1 of 5');
    });
    const picksBeforeYearPick = client.pickCalls.length;
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(client.pickCalls.length).toBeGreaterThan(picksBeforeYearPick);
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('Second Wind');
    });
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);
    });
    await delay(50);
    expect(fetchMock.calls).toHaveLength(callsAfterFirstPick);

    const callsBeforeNewFile = fetchMock.calls.length;
    const replacement = new TextEncoder().encode(
      'Date,Name,Year,Letterboxd URI\n2024-01-06,Second Wind,2002,https://boxd.it/bb02\n',
    );
    await selectFiles(input(), [makeFile('new-watchlist.csv', replacement)]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 1 film(s)');
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('Second Wind');
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 1 of 1 checked candidate films/,
      );
    });
    const newFileSearches = fetchMock.calls
      .slice(callsBeforeNewFile)
      .filter((call) => call.url.startsWith(SEARCH_PREFIX))
      .map((call) => new URL(call.url).searchParams.get('query'));
    expect(newFileSearches).toEqual([]);
  });

  it('never sends candidate requests until Pick, even after clearing Runtime/Genres or editing years', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    const callsAfterKey = fetchMock.calls.length;
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '95');
    await delay(350);
    expect(client.candidateCalls).toHaveLength(0);
    expect(fetchMock.calls).toHaveLength(callsAfterKey);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '');
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2000');
    await delay(350);
    expect(client.candidateCalls).toHaveLength(0);
    expect(fetchMock.calls).toHaveLength(callsAfterKey);

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(client.candidateCalls).toHaveLength(0);
  });

  it('does not search candidates after re-entering a token until Pick', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '95');
    await delay(350);
    expect(client.candidateCalls).toHaveLength(0);

    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-clear'));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('TMDB token cleared');
    });
    await activateByokKey(container);
    const fetchCallsAfterKey = fetchMock.calls.length;
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '95');
    await delay(350);
    expect(client.candidateCalls).toHaveLength(0);
    expect(fetchMock.calls).toHaveLength(fetchCallsAfterKey);

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(client.candidateCalls).toHaveLength(1);
  });

  it('surfaces Retry-After on candidate 429 after Pick and blocks Retry until it elapses', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({
      searchStatus: 429,
      searchHeaders: { 'retry-after': '2' },
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '95');
    const callsBeforePick = fetchMock.calls.length;
    await delay(200);
    expect(fetchMock.calls).toHaveLength(callsBeforePick);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
        'Try again in 2 second(s).',
      );
    });
    const callsAfterFailure = fetchMock.calls.length;
    expect(callsAfterFailure).toBeGreaterThan(callsBeforePick);
    expect(container.querySelector('.result-card')).toBeNull();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-retry'));
    await delay(20);
    expect(fetchMock.calls).toHaveLength(callsAfterFailure);
    expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
      'Try again in',
    );
  });

  it('checks more than 250 candidates lazily without a candidate-count gate', async () => {
    const client = new RecordingByokClient();
    const entries: Record<string, ByokEntry> = {};
    for (const index of [50, 126, 202]) {
      const title = `Synthetic Film ${index}`;
      entries[title] = {
        status: 'matched',
        metadata: makeMetadata({
          tmdb_id: 1000 + index,
          runtime_minutes: 110,
          genres: [{ id: 18, name: 'Drama' }],
          poster_url: null,
          poster_thumb_url: null,
        }),
      };
    }
    const fetchMock = createByokFetch({ entries });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await selectFiles(input(), [makeFile('watchlist.csv', new TextEncoder().encode(generateCsv(260)))]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 260 film(s)');
    });
    await openFilters(container);
    await activateByokKey(container);
    expect(fetchMock.calls).toHaveLength(1);

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(250);
    expect(container.querySelector('#metadata-enrich-notice')).toBeNull();
    expect(client.candidateCalls).toHaveLength(0);
    expect(fetchMock.calls).toHaveLength(1);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    const disclosure = byId<HTMLElement>(container, 'metadata-filter-disclosure').textContent ?? '';
    expect(disclosure).toContain('at most 400 unchecked films');
    expect(disclosure).toContain('about 1,200 TMDB requests');
    expect(disclosure).not.toContain('250');

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 1 of \d+ checked candidate films/,
      );
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(client.candidateCalls).toHaveLength(1);
    expect(fetchMock.calls.length).toBeGreaterThan(1);
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('90');
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(container.querySelector('#metadata-enrich-notice')).toBeNull();
    expect(fetchMock.calls.length).toBeLessThanOrEqual(1 + 260 * 2);
  });

  it('stops at the per-pick request budget notice and retries with cached lookups', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: {} });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await selectFiles(input(), [
      makeFile('watchlist.csv', new TextEncoder().encode(generateCsv(401))),
    ]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 401 film(s)');
    });
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);
    expect(fetchMock.calls).toHaveLength(1);

    await fireEvent.click(pickButton());
    const notice = await waitFor(() => {
      const element = container.querySelector('#metadata-enrich-notice');
      expect(element).not.toBeNull();
      return element!;
    });
    expect(notice.textContent).toContain('Checked 400 of 401 candidate films');
    expect(notice.textContent).toContain('limit of 400 unchecked films');
    expect(notice.textContent).toContain('about 1,200 TMDB requests');
    expect(notice.textContent).toContain('0 match your filters');
    expect(notice.textContent).toContain('Choose Retry');
    expect(fetchMock.calls).toHaveLength(401);
    expect(container.querySelector('.result-card')).toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);

    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-retry'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toContain(
        'Matched 0 of 401 checked candidate films',
      );
    });
    const candidateSearches = fetchMock.calls.filter((call) =>
      call.url.startsWith(SEARCH_PREFIX),
    ).length;
    expect(candidateSearches).toBeGreaterThanOrEqual(401);
    expect(candidateSearches).toBeLessThanOrEqual(402);
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    expect(container.querySelector('#metadata-enrich-notice')).toBeNull();
  });

  it('shows zero-candidate metadata state without external requests', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2000');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2000');
    await delay(150);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);
    expect(client.candidateCalls).toHaveLength(0);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toContain(
        'Matched 0 of 0 checked candidate films',
      );
    });
    expect(client.candidateCalls.at(-1)).toEqual({ year_from: 2000, year_to: 2000 });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(fetchMock.calls).toHaveLength(1);
  });

  it('shows zero-matched metadata state and clears runtime selections', async () => {
    const client = new RecordingByokClient();
    const entries = Object.fromEntries(
      Object.keys(allEntries()).map((title) => [title, { status: 'unmatched' as const }]),
    );
    const fetchMock = createByokFetch({ entries });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);
    expect(client.candidateCalls).toHaveLength(0);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(
        container.querySelector('#metadata-match-summary')?.textContent?.replace(/\s+/g, ' '),
      ).toMatch(
        /Matched 0 of 5 checked candidate films; ambiguous 0, year mismatch 0, unmatched 5, errors 0/,
      );
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(
      fetchMock.calls.filter((call) => call.url.startsWith(SEARCH_PREFIX)).length,
    ).toBeGreaterThanOrEqual(5);
    expect(fetchMock.calls.filter((call) => call.url.startsWith(DETAILS_PREFIX))).toHaveLength(0);
  });

  it('clears token and metadata on Clear key while keeping the file, output, and fallback posters', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await activateByokKey(container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card .film-poster__image')).not.toBeNull();
      expect(container.querySelector('.result-card__director')).not.toBeNull();
    });
    await waitFor(() => {
      expect(client.countCalls.length).toBeGreaterThan(0);
    });
    const callsBeforeClear = fetchMock.calls.length;
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-clear'));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('TMDB token cleared from this page.');
    });
    await delay(250);
    expect(screen.getByRole('status').textContent).toContain('TMDB token cleared from this page.');
    expect(screen.getByRole('status').textContent).not.toContain('match your filters');
    expect(container.querySelector('#tmdb-key-clear')).toBeNull();
    expect(byId<HTMLInputElement>(container, 'tmdb-key-input').value).toBe('');
    expect(container.querySelector('.results img')).toBeNull();
    expect(container.querySelector('.result-card__director')).toBeNull();
    expect(container.querySelector('.result-card__tagline')).toBeNull();
    expect(container.querySelector('.result-card__overview')).toBeNull();
    expect(
      container.querySelector('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).not.toBeNull();
    expect(byId<HTMLElement>(container, 'metadata-results-prompt')).toBeTruthy();
    expect(container.querySelector('#metadata-results-disclosure')).toBeNull();
    expect(container.querySelector('.result-card')).not.toBeNull();
    expect(container.querySelector('#export-random-csv')).not.toBeNull();

    await fireEvent.click(byId<HTMLButtonElement>(container, 'roll-again-button'));
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(fetchMock.calls).toHaveLength(callsBeforeClear);
    expect(container.querySelector('.results img')).toBeNull();
  });

  it('handles a mid-session 401 by clearing the token, metadata, and reverting to fallback posters', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({
      entries: allEntries(),
      searchStatus: 401,
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'TMDB rejected this token',
      );
    });
    expect(container.querySelector('.error-summary')?.textContent).not.toContain(TOKEN);
    expect(container.textContent).not.toContain(TOKEN);
    expect(container.querySelector('#tmdb-key-clear')).not.toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(true);
    expect(container.querySelector('.results img')).toBeNull();
    expect(container.querySelector('.result-card__director')).toBeNull();
    expect(
      container.querySelector('.result-card .film-poster[data-poster-placeholder="true"]'),
    ).not.toBeNull();
    const callsAfterFailure = fetchMock.calls.length;
    expect(callsAfterFailure).toBe(2);
    await fireEvent.click(byId<HTMLButtonElement>(container, 'roll-again-button'));
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(fetchMock.calls).toHaveLength(callsAfterFailure);
  });

  it('cancels and retries candidate enrichment on the same candidate set', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    let held = false;
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({
      entries: allEntries(),
      gate: async (url) => {
        if (!held && url.startsWith(SEARCH_PREFIX)) {
          held = true;
          await new Promise<never>(() => undefined);
        }
      },
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);
    expect(fetchMock.calls).toHaveLength(1);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(fetchMock.calls.some((call) => call.url.startsWith(SEARCH_PREFIX))).toBe(true);
      expect(container.querySelector('#metadata-enrich-progress')).not.toBeNull();
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-cancel'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain('cancelled');
    });
    expect(container.querySelector('#metadata-enrich-retry')).not.toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('90');
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-retry'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 1 of 1 checked candidate films/,
      );
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('Second Wind');
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('90');
  });

  it('preserves Runtime/Genres selections across CSV-native filter changes and enriches on Pick', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '95');
    await delay(200);
    expect(client.candidateCalls).toHaveLength(0);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2001');
    await delay(350);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(client.candidateCalls).toHaveLength(0);
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('95');
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 1 of 1 checked candidate films/,
      );
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('Second Wind');
    });
    expect(client.candidateCalls[client.candidateCalls.length - 1]).toEqual({
      year_from: 2001,
      year_to: 2004,
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('95');
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);
    });
  });

  it('renders malicious mocked TMDb metadata literally without injecting markup', async () => {
    const client = new RecordingByokClient();
    const malicious = Object.fromEntries(
      Object.keys(allMovieMetadata()).map((title, index) => [
        title,
        {
          status: 'matched' as const,
          metadata: makeMetadata({
            tmdb_id: index + 1,
            director: '<script>window.__metadataXss=1</script>',
            tagline: '<img src=x onerror=alert(1)>',
            overview: '<img src=y onerror=alert(2)>',
            poster_url: null,
            poster_thumb_url: null,
          }),
        },
      ]),
    );
    const entries = allEntries(malicious);
    const fetchMock = createByokFetch({ entries });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await activateByokKey(container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card__director')?.textContent).toContain(
        '<script>window.__metadataXss=1</script>',
      );
    });
    expect(container.querySelector('.result-card__tagline')?.textContent).toContain(
      '<img src=x onerror=alert(1)>',
    );
    expect(container.querySelector('.result-card__overview')?.textContent).toContain(
      '<img src=y onerror=alert(2)>',
    );
    expect(container.querySelector('.results script')).toBeNull();
    expect(container.querySelector('.results img')).toBeNull();
    expect((window as unknown as { __metadataXss?: unknown }).__metadataXss).toBeUndefined();
    expect(container.textContent).not.toContain(TOKEN);
  });

  it('treats per-item details errors as partial and retries only the failed lookup', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = new RecordingByokClient();
    const detailErrorIds = new Set([5]);
    const fetchMock = createByokFetch({
      entries: allEntries(),
      detailErrorIds,
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-878'));
    await delay(200);
    expect(fetchMock.calls).toHaveLength(1);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
        'Some film details could not be loaded',
      );
    });
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(false);
    expect(byId<HTMLInputElement>(container, 'genre-878').matches(':disabled')).toBe(false);
    expect(container.querySelector('.error-summary')).toBeNull();
    detailErrorIds.clear();
    const searchCallsBeforeRetry = fetchMock.calls.filter((call) =>
      call.url.startsWith(SEARCH_PREFIX),
    ).length;
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-retry'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 5 of 5 checked candidate films/,
      );
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('Fifth Element');
    });
    const retrySearches = fetchMock.calls
      .filter((call) => call.url.startsWith(SEARCH_PREFIX))
      .slice(searchCallsBeforeRetry)
      .map((call) => new URL(call.url).searchParams.get('query'));
    expect(retrySearches).toEqual(['Fifth Element']);
  });
});

describe('RandomPage server/HTTP metadata mode', () => {
  it('runs automatic results enrichment without a key panel or opt-in checkboxes', async () => {
    const { client, recording } = createServerHarness();
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    expect(container.querySelector('#tmdb-key-panel')).toBeNull();
    expect(container.querySelector('#metadata-results-opt-in')).toBeNull();
    expect(container.querySelector('#metadata-filter-opt-in')).toBeNull();
    expect(byId<HTMLElement>(container, 'metadata-results-disclosure').textContent).toContain(
      "through this site's API to TMDB",
    );
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
      expect(container.querySelector('.result-card .film-poster__image')).not.toBeNull();
      expect(container.querySelector('.result-card__director')?.textContent).toContain(
        'Directed by Jane Director',
      );
    });
    expect(recording.enrichCalls[0].keys?.length).toBe(1);
    expect(recording.enrichCalls[0].keys?.[0]).toMatch(/^boxd:/);
    expect(document.activeElement).toBe(container.querySelector('#result-heading-0'));
    expect(screen.getByRole('status').textContent).toContain('Picked 1 film(s)');
    const img = container.querySelector<HTMLImageElement>('.result-card .film-poster__image');
    expect(img?.getAttribute('alt')).toBe('');
    expect(img?.getAttribute('loading')).toBe('eager');
    expect(container.querySelector('.results script')).toBeNull();
  });

  it('surfaces a server-mode 429 Retry-After on results enrichment and blocks Retry', async () => {
    const { client, recording } = createServerHarness();
    const enrichSpy = vi
      .spyOn(recording, 'enrichMetadata')
      .mockRejectedValue(new CoreError('RATE_LIMITED', 'Too many requests.', ['retry_after=2']));
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#results-metadata-notice')?.textContent).toContain(
        'Try again in 2 second(s).',
      );
    });
    const callsAfterFailure = enrichSpy.mock.calls.length;
    await fireEvent.click(byId<HTMLButtonElement>(container, 'results-metadata-retry'));
    await delay(20);
    expect(enrichSpy).toHaveBeenCalledTimes(callsAfterFailure);
    expect(container.querySelector('#results-metadata-notice')?.textContent).toContain(
      'Try again in',
    );
  });

  it('surfaces a server-mode 429 Retry-After on candidate enrichment after Pick and blocks Retry', async () => {
    const { client, recording } = createServerHarness();
    const enrichSpy = vi
      .spyOn(recording, 'enrichMetadata')
      .mockRejectedValue(new CoreError('RATE_LIMITED', 'Too many requests.', ['retry_after=2']));
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await openFilters(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '95');
    await delay(200);
    expect(enrichSpy).not.toHaveBeenCalled();
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
        'Try again in 2 second(s).',
      );
    });
    const callsAfterFailure = enrichSpy.mock.calls.length;
    expect(callsAfterFailure).toBe(1);
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-retry'));
    await delay(20);
    expect(enrichSpy).toHaveBeenCalledTimes(callsAfterFailure);
    expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
      'Try again in',
    );
  });

  it('defers server candidate enrichment until Pick and then filters with runtime/genres', async () => {
    const { client, recording } = createServerHarness({
      batch_size: 2,
      films: {
        ...Object.fromEntries(
          Object.entries(allMovieMetadata()).map(([title, metadata]) => [title, { metadata }]),
        ),
        'Fourth Estate': { status: 'year_mismatch' },
        'Fifth Element': { status: 'unmatched' },
      },
    });
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await openFilters(container);
    expect(container.querySelector('#tmdb-key-panel')).toBeNull();
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '1');
    await delay(250);
    expect(recording.enrichCalls).toHaveLength(0);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);

    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    expect(recording.enrichCalls.map((call) => call.offset)).toEqual([0, 2, 4]);
    expect(recording.enrichCalls.every((call) => call.limit === 2)).toBe(true);
    const summary = container.querySelector('#metadata-match-summary')!;
    expect(summary.textContent).toMatch(/Matched 3 of 5 candidate films/);
    expect(summary.textContent).toMatch(/year mismatch\s+1/);
    expect(summary.textContent).toMatch(/unmatched\s+1/);
    expect(summary.textContent).toMatch(/errors\s+0/);

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '95');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '120');
    await fireEvent.click(byId<HTMLButtonElement>(container, 'genres-trigger'));
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-28'));
    await waitFor(() => {
      expect(container.querySelector('#filter-match-count')?.textContent).toContain('1 of 5');
    });
    const lastCount = recording.countCalls[recording.countCalls.length - 1];
    expect(lastCount.filters).toEqual({
      year_from: 1997,
      year_to: 2004,
      runtime_from: 95,
      runtime_to: 120,
      genres: [28],
    });
    expect(Object.keys(lastCount.metadata ?? {})).toEqual(['boxd:aa01', 'boxd:bb02', 'boxd:cc03']);

    const picksBefore = recording.pickCalls.length;
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(recording.pickCalls.length).toBeGreaterThan(picksBefore);
      expect(container.querySelector('#result-heading-0')?.textContent).toContain('First Light');
    });
    const lastPick = recording.pickCalls[recording.pickCalls.length - 1];
    expect(lastPick.options.filters).toEqual({
      year_from: 1997,
      year_to: 2004,
      runtime_from: 95,
      runtime_to: 120,
      genres: [28],
    });
    expect(container.querySelector('.result-card__director')?.textContent).toContain(
      'Jane Director',
    );
  });

  it('validates runtime fields, treats cleared number inputs as blank, and shows error anchors', async () => {
    const { client } = createServerHarness({ batch_size: 25 });
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await openFilters(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '130');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '100');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain(
        'The runtime "from" value must not be greater than the "to" value.',
      );
    });
    expect(container.querySelector('.error-summary a')?.getAttribute('href')).toBe('#runtime-min');
    expect(byId<HTMLInputElement>(container, 'runtime-min').getAttribute('aria-invalid')).toBe('true');
    expect(container.querySelector('#runtime-min-error')?.textContent).toContain('runtime');

    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '0');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.error-summary')?.textContent).toContain('between 1 and 1440');
    });
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    expect(container.querySelector('.error-summary')).toBeNull();
  });

  it('cancels progressive enrichment, shows retry, and resumes from the failed offset', async () => {
    class CancelOnceClient extends RecordingMetadataClient {
      private blocked = false;

      override async enrichMetadata(
        input: WatchlistFileInput,
        request: MetadataEnrichRequest,
        signal?: AbortSignal,
      ) {
        this.enrichCalls.push(cloneRequest(request));
        if (!this.blocked && this.enrichCalls.length === 2) {
          this.blocked = true;
          return new Promise<never>((_resolve, reject) => {
            signal?.addEventListener(
              'abort',
              () => reject(new CoreError('CANCELLED', 'The operation was cancelled.')),
              { once: true },
            );
          });
        }
        try {
          return await FakeCoreClient.prototype.enrichMetadata!.call(this, input, request, signal);
        } finally {
          this.completedEnrichCalls += 1;
        }
      }
    }
    const recording = new CancelOnceClient({
      metadata: {
        enabled: true,
        batch_size: 2,
        films: Object.fromEntries(
          Object.entries(allMovieMetadata()).map(([title, metadata]) => [title, { metadata }]),
        ),
      },
    });
    const client = new Proxy(recording, {
      get(target, property) {
        if (property === 'runsLocally') {
          return false;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as CoreClient;
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await openFilters(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '1');
    await delay(200);
    expect(recording.enrichCalls).toHaveLength(0);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-progress')?.textContent).toContain('2 of 5');
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-cancel'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain('cancelled');
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-retry'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    expect(recording.enrichCalls.map((call) => call.offset)).toEqual([0, 2, 2, 4]);
    expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
      /Matched 5 of 5 candidate films/,
    );
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
  });

  it('shows limit guidance on METADATA_LIMIT_EXCEEDED after Pick and re-enriches after narrowing CSV filters', async () => {
    const { client, recording } = createServerHarness({ max_films: 2 });
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await openFilters(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '1');
    await delay(200);
    expect(recording.enrichCalls).toHaveLength(0);
    expect(container.querySelector('#metadata-enrich-notice')).toBeNull();
    await fireEvent.click(pickButton());
    const notice = await waitFor(() => {
      const element = container.querySelector('#metadata-enrich-notice');
      expect(element).not.toBeNull();
      return element!;
    });
    expect(notice.textContent).toContain('limited to 2 candidate films');
    expect(notice.textContent).toContain('Narrow your filters');
    expect(notice.textContent).toContain('5 match your filters');
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2004');
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')).toBeNull();
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    const callsAfterNarrow = recording.enrichCalls.length;
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 2 of 2 candidate films/,
      );
    });
    expect(recording.enrichCalls.length).toBeGreaterThan(callsAfterNarrow);
    expect(recording.enrichCalls[recording.enrichCalls.length - 1].filters).toEqual({
      year_from: 2003,
      year_to: 2004,
    });
  });

  it('invalidates on CSV filter changes, retains selections on failures, and preserves metadata on Clear filters', async () => {
    class FailAfterFirstClient extends RecordingMetadataClient {
      private candidateCalls = 0;
      private failed = false;

      override async enrichMetadata(
        input: WatchlistFileInput,
        request: MetadataEnrichRequest,
        signal?: AbortSignal,
      ) {
        this.enrichCalls.push(cloneRequest(request));
        if (request.filters) {
          this.candidateCalls += 1;
          if (this.candidateCalls > 1 && !this.failed) {
            this.failed = true;
            throw new CoreError('METADATA_UNAVAILABLE', 'Metadata service is unavailable.');
          }
        }
        try {
          return await FakeCoreClient.prototype.enrichMetadata!.call(this, input, request, signal);
        } finally {
          this.completedEnrichCalls += 1;
        }
      }
    }
    const recording = new FailAfterFirstClient({
      metadata: {
        enabled: true,
        batch_size: 25,
        films: Object.fromEntries(
          Object.entries(allMovieMetadata()).map(([title, metadata]) => [title, { metadata }]),
        ),
      },
    });
    const client = new Proxy(recording, {
      get(target, property) {
        if (property === 'runsLocally') {
          return false;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as CoreClient;
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await openFilters(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '1');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '120');
    await fireEvent.click(byId<HTMLInputElement>(container, 'genre-28'));
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('90');
    expect(byId<HTMLInputElement>(container, 'genre-28').checked).toBe(true);

    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2000');
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).toBeNull();
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
        'could not be reached',
      );
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('90');
    expect(byId<HTMLInputElement>(container, 'runtime-max').value).toBe('120');
    expect(byId<HTMLInputElement>(container, 'genre-28').checked).toBe(true);
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(container.querySelector('#metadata-enrich-retry')).not.toBeNull();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'metadata-enrich-retry'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
      expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('90');
    expect(byId<HTMLInputElement>(container, 'genre-28').checked).toBe(true);
  });

  it('treats per-item errors as partial, retains filters, and retries from the failed batch', async () => {
    const { client, recording } = createServerHarness({
      batch_size: 2,
      films: {
        ...Object.fromEntries(
          Object.entries(allMovieMetadata()).map(([title, metadata]) => [title, { metadata }]),
        ),
        'Fifth Element': { status: 'error' },
      },
    });
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await openFilters(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '1');
    await delay(200);
    expect(recording.enrichCalls).toHaveLength(0);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
        'Some film details could not be loaded',
      );
    });
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(false);
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('1');
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(recording.enrichCalls.map((call) => call.offset)).toEqual([0, 2, 4]);
  });

  it('ignores a stale gated candidate response after CSV filters change', async () => {
    class GatedServerClient extends RecordingMetadataClient {
      calls = 0;
      releaseFirst: (() => void) | null = null;

      override async enrichMetadata(
        input: WatchlistFileInput,
        request: MetadataEnrichRequest,
        signal?: AbortSignal,
      ): Promise<MetadataEnrichResponse> {
        this.enrichCalls.push(cloneRequest(request));
        const response = await FakeCoreClient.prototype.enrichMetadata!.call(
          this,
          input,
          request,
          signal,
        );
        this.completedEnrichCalls += 1;
        this.calls += 1;
        if (this.calls === 1) {
          await new Promise<void>((resolve) => {
            this.releaseFirst = resolve;
          });
        }
        return response;
      }
    }
    const recording = new GatedServerClient({
      metadata: {
        enabled: true,
        batch_size: 25,
        films: Object.fromEntries(
          Object.entries(allMovieMetadata()).map(([title, metadata]) => [title, { metadata }]),
        ),
      },
    });
    const client = new Proxy(recording, {
      get(target, property) {
        if (property === 'runsLocally') {
          return false;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as CoreClient;
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await openFilters(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '1');
    await delay(200);
    expect(recording.releaseFirst).toBeNull();
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(recording.releaseFirst).not.toBeNull();
    });
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await setInputValue(byId<HTMLInputElement>(container, 'year-to'), '2004');
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).toBeNull();
    });
    recording.releaseFirst?.();
    await delay(20);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('1');
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(container, 'pick-button').disabled).toBe(false);
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')?.textContent).toMatch(
        /Matched 2 of 2 candidate films/,
      );
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('1');
  });

  it('keeps metadata on Clear filters when CSV filters are unchanged and supports zero-match recovery', async () => {
    const { client, recording } = createServerHarness({ batch_size: 25 });
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await openFilters(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '1');
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '500');
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-max'), '600');
    await waitFor(() => {
      expect(container.querySelector('#zero-filter-state')).not.toBeNull();
    });
    expect(container.querySelector('#filter-match-count')?.textContent).toContain('0 of 5');
    const callsBefore = recording.enrichCalls.length;
    await fireEvent.click(byId<HTMLButtonElement>(container, 'clear-filters-button'));
    await waitFor(() => {
      expect(container.querySelector('#zero-filter-state')).toBeNull();
      expect(container.querySelector('#filter-match-count')?.textContent).toContain('5 of 5');
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(false);
    expect(recording.enrichCalls.length).toBe(callsBefore);
  });

  it('clears metadata when the file changes and shows one retryable results error notice', async () => {
    class FlakyResultsClient extends RecordingMetadataClient {
      private failed = false;

      override async enrichMetadata(
        input: WatchlistFileInput,
        request: MetadataEnrichRequest,
        signal?: AbortSignal,
      ) {
        this.enrichCalls.push(cloneRequest(request));
        if (request.keys && !this.failed) {
          this.failed = true;
          throw new CoreError('METADATA_UNAVAILABLE', 'Metadata service is unavailable.');
        }
        try {
          return await FakeCoreClient.prototype.enrichMetadata!.call(this, input, request, signal);
        } finally {
          this.completedEnrichCalls += 1;
        }
      }
    }
    const recording = new FlakyResultsClient({
      metadata: {
        enabled: true,
        batch_size: 25,
        films: Object.fromEntries(
          Object.entries(allMovieMetadata()).map(([title, metadata]) => [title, { metadata }]),
        ),
      },
    });
    const client = new Proxy(recording, {
      get(target, property) {
        if (property === 'runsLocally') {
          return false;
        }
        const value = Reflect.get(target, property, target);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    }) as CoreClient;
    const { input, pickButton, container } = renderPage(client);
    await waitForServerMetadata(container);
    await loadSmall(input(), container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#results-metadata-notice')).not.toBeNull();
    });
    expect(container.querySelector('#results-metadata-notice')?.textContent).toContain('Retry');
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(document.activeElement).toBe(container.querySelector('#result-heading-0'));
    expect(container.querySelector('.results img')).toBeNull();
    await fireEvent.click(byId<HTMLButtonElement>(container, 'results-metadata-retry'));
    await waitFor(() => {
      expect(container.querySelector('#results-metadata-notice')).toBeNull();
      expect(container.querySelector('.result-card__director')).not.toBeNull();
      expect(container.querySelector('.results img')).not.toBeNull();
    });
    await openFilters(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '1');
    await delay(200);
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-match-summary')).not.toBeNull();
    });
    await selectFiles(input(), [fixtureFile('missing_year.csv', 'watchlist.csv')]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 3 film(s)');
    });
    expect(container.querySelector('#metadata-match-summary')).toBeNull();
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    expect(container.querySelector('.error-summary')).toBeNull();
  });
});

describe('RandomPage BYOK remembered token and request counter', () => {
  it('persists an opted-in token, restores it on mount with its request count, and clears both with Clear key', async () => {
    vi.stubGlobal('fetch', createByokFetch({ entries: allEntries() }).fetchImpl);
    const first = renderPage(new RecordingByokClient());
    const remember = byId<HTMLInputElement>(first.container, 'tmdb-key-remember');
    expect(remember.checked).toBe(false);
    await fireEvent.click(remember);
    expect(remember.checked).toBe(true);
    await fireEvent.input(byId<HTMLInputElement>(first.container, 'tmdb-key-input'), {
      target: { value: TOKEN },
    });
    await fireEvent.click(byId<HTMLButtonElement>(first.container, 'tmdb-key-submit'));
    await waitFor(() => {
      expect(first.container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
    });
    const session = loadStoredTmdbSession();
    expect(session?.token).toBe(TOKEN);
    expect(session?.requestCount).toBe(1);
    expect(first.container.querySelector('#tmdb-key-request-count')?.textContent).toContain('1');
    expect(first.container.querySelector('#tmdb-key-remember-hint')?.textContent).toContain(
      'Saved in this browser until',
    );
    expect(first.container.textContent).not.toContain(TOKEN);
    first.unmount();

    const secondFetch = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', secondFetch.fetchImpl);
    const second = renderPage(new RecordingByokClient());
    await waitFor(() => {
      expect(second.container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
    });
    expect(secondFetch.calls.some((call) => call.url === TMDB_CONFIGURATION_URL)).toBe(true);
    expect(loadStoredTmdbSession()?.requestCount).toBe(2);
    expect(second.container.querySelector('#tmdb-key-request-count')?.textContent).toContain('2');
    expect(byId<HTMLInputElement>(second.container, 'tmdb-key-input').value).toBe('');
    expect(byId<HTMLInputElement>(second.container, 'tmdb-key-remember').checked).toBe(true);
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);

    await fireEvent.click(byId<HTMLButtonElement>(second.container, 'tmdb-key-clear'));
    expect(loadStoredTmdbSession()).toBeNull();
    expect(second.container.querySelector('#tmdb-key-request-count')).toBeNull();
    expect(second.container.textContent).not.toContain(TOKEN);
  });

  it('forgets the saved copy when remember is unchecked while active, keeping the session token', async () => {
    vi.stubGlobal('fetch', createByokFetch({ entries: allEntries() }).fetchImpl);
    const { container } = renderPage(new RecordingByokClient());
    await fireEvent.click(byId<HTMLInputElement>(container, 'tmdb-key-remember'));
    await fireEvent.input(byId<HTMLInputElement>(container, 'tmdb-key-input'), {
      target: { value: TOKEN },
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
    await waitFor(() => {
      expect(container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
    });
    expect(loadStoredTmdbSession()).not.toBeNull();

    const remember = byId<HTMLInputElement>(container, 'tmdb-key-remember');
    expect(remember.disabled).toBe(false);
    await fireEvent.click(remember);
    expect(loadStoredTmdbSession()).toBeNull();
    expect(container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
    expect(screen.getByRole('status').textContent).toContain(
      'Saved TMDB token removed from this device.',
    );
    expect(byId<HTMLInputElement>(container, 'tmdb-key-remember').disabled).toBe(true);
  });

  it('deletes and ignores an expired saved token on mount without making a request', async () => {
    const past = addUtcMonths(Date.now(), -7);
    localStorage.setItem(
      TMDB_SESSION_STORAGE_KEY,
      JSON.stringify({ v: 1, token: TOKEN, savedAt: past, requestCount: 10 }),
    );
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { container } = renderPage(new RecordingByokClient());
    await waitFor(() => {
      expect(localStorage.getItem(TMDB_SESSION_STORAGE_KEY)).toBeNull();
    });
    expect(fetchMock.calls).toHaveLength(0);
    expect(container.querySelector('#tmdb-key-status')).toBeNull();
    expect(container.querySelector('#tmdb-key-request-count')).toBeNull();
  });

  it('removes a saved token rejected on restore and shows an idle notice without an error summary', async () => {
    saveStoredTmdbSession(TOKEN, { savedAt: Date.now(), requestCount: 5 });
    vi.stubGlobal(
      'fetch',
      createByokFetch({ configurationResponses: [{ status: 401 }] }).fetchImpl,
    );
    const { container } = renderPage(new RecordingByokClient());
    await waitFor(() => {
      expect(container.querySelector('#tmdb-key-notice')?.textContent).toContain(
        'rejected and was removed from this device',
      );
    });
    expect(container.querySelector('.error-summary')).toBeNull();
    expect(localStorage.getItem(TMDB_SESSION_STORAGE_KEY)).toBeNull();
    expect(container.querySelector('#tmdb-key-remember')?.hasAttribute('disabled')).toBe(false);
    expect(container.querySelector('#tmdb-key-request-count')).toBeNull();
  });

  it('shows the request count and reflects actual 429 headers in the panel warning, then clears after retry', async () => {
    vi.stubGlobal(
      'fetch',
      createByokFetch({
        entries: allEntries(),
        configurationResponses: [
          {
            status: 429,
            headers: {
              'retry-after': '7',
              'x-ratelimit-limit': '40',
              'x-ratelimit-remaining': '0',
            },
          },
          { status: 200 },
        ],
      }).fetchImpl,
    );
    const { container } = renderPage(new RecordingByokClient());
    await fireEvent.input(byId<HTMLInputElement>(container, 'tmdb-key-input'), {
      target: { value: TOKEN },
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
    await waitFor(() => {
      expect(container.querySelector('#tmdb-key-request-warning')?.textContent).toContain(
        'HTTP 429',
      );
    });
    const warning = container.querySelector('#tmdb-key-request-warning')?.textContent ?? '';
    expect(warning).toContain('Retry-After: 7 second(s)');
    expect(warning).toContain('0 of 40 requests remaining');
    expect(container.querySelector('#tmdb-key-request-count')?.textContent).toContain('1');
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
    expect(container.querySelector('#tmdb-key-notice')?.textContent).toContain(
      'Try again in 7 second(s).',
    );

    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-retry'));
    await waitFor(() => {
      expect(container.querySelector('#tmdb-key-status')?.textContent).toContain('active');
    });
    expect(container.querySelector('#tmdb-key-request-warning')).toBeNull();
    expect(container.querySelector('#tmdb-key-request-count')?.textContent).toContain('2');
  });
});

describe('RandomPage status-region and metadata-error recovery regressions', () => {
  it('does not let an unchanged filter summary overwrite "Validating TMDB token…"', async () => {
    const fetchMock = createByokFetch({ entries: allEntries() });
    let delayConfiguration = false;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (delayConfiguration && String(input) === TMDB_CONFIGURATION_URL) {
        await delay(300);
      }
      return fetchMock.fetchImpl(input, init);
    }) as typeof fetch;
    vi.stubGlobal('fetch', fetchImpl);
    const { input, container } = renderPage(new RecordingByokClient());
    await loadSmall(input(), container);
    await activateByokKey(container);
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('TMDB token accepted');
    });
    delayConfiguration = true;
    await activateByokKeyExpectValidation(container);
    await delay(200);
    expect(screen.getByRole('status').textContent).toContain('Validating TMDB token…');
    expect(screen.getByRole('status').textContent).not.toContain('match your filters');
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('TMDB token accepted');
    });
  });

  it('keeps the TMDB request-rate warning during candidate batches', async () => {
    let held = false;
    let release = () => {};
    const fetchMock = createByokFetch({
      entries: {},
      gate: async (_url, callIndex) => {
        if (!held && callIndex >= 31) {
          held = true;
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
      },
    });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(new RecordingByokClient());
    await selectFiles(input(), [makeFile('watchlist.csv', new TextEncoder().encode(generateCsv(35)))]);
    await waitFor(() => {
      expect(container.textContent).toContain('Found 35 film(s)');
    });
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);
    expect(fetchMock.calls).toHaveLength(1);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('High request rate');
    });
    const panelWarning = container.querySelector('#tmdb-key-request-warning')?.textContent ?? '';
    expect(panelWarning).toContain('High request rate');
    release();
    await delay(100);
    expect(container.querySelector('#tmdb-key-request-warning')?.textContent).toContain(
      'High request rate',
    );
  });

  it('ignores an in-flight filter count after Clear key so the cleared announcement survives', async () => {
    class DeferredCountClient extends RecordingByokClient {
      pendingResolve: (() => void) | null = null;
      private deferOnce = true;

      override async countEligible(
        input: WatchlistFileInput,
        filters?: Filters,
        signal?: AbortSignal,
        metadata?: Record<string, FilmMetadata>,
      ): Promise<number> {
        if (this.deferOnce && filters?.year_from !== undefined) {
          this.deferOnce = false;
          await new Promise<void>((resolve) => {
            this.pendingResolve = resolve;
          });
        }
        return super.countEligible(input, filters, signal, metadata);
      }
    }
    vi.stubGlobal('fetch', createByokFetch({ entries: allEntries() }).fetchImpl);
    const client = new DeferredCountClient();
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card')).not.toBeNull();
    });
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2003');
    await waitFor(() => {
      expect(client.pendingResolve).not.toBeNull();
    });
    await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-clear'));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('TMDB token cleared from this page.');
    });
    client.pendingResolve?.();
    await delay(300);
    expect(screen.getByRole('status').textContent).toContain('TMDB token cleared from this page.');
    expect(screen.getByRole('status').textContent).not.toContain('match your filters');
  });

  it('keeps Runtime/Genres controls editable after a metadata error and clears the notice when cleared', async () => {
    vi.stubGlobal('fetch', createByokFetch({ entries: allEntries(), searchStatus: 503 }).fetchImpl);
    const { input, pickButton, container } = renderPage(new RecordingByokClient());
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);
    expect(container.querySelector('#metadata-enrich-notice')).toBeNull();
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')?.textContent).toContain(
        'could not be reached',
      );
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('90');
    expect(container.querySelector('#clear-metadata-filters-button')).toBeNull();
    await waitFor(() => {
      expect(pickButton().disabled).toBe(false);
    });
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '');
    await waitFor(() => {
      expect(container.querySelector('#metadata-enrich-notice')).toBeNull();
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    expect(byId<HTMLInputElement>(container, 'runtime-min').matches(':disabled')).toBe(false);
    expect(byId<HTMLButtonElement>(container, 'genres-trigger').disabled).toBe(false);
  });

  it('turns TMDB metadata off and back on for the session without clearing the active token', async () => {
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await waitFor(() => {
      expect(container.querySelector('#tmdb-key-session-toggle')).not.toBeNull();
    });
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(container.querySelector('.result-card .film-poster__image')).not.toBeNull();
    });
    await fireEvent.click(byId<HTMLInputElement>(container, 'tmdb-key-session-toggle'));
    await waitFor(() => {
      expect(container.querySelector('#metadata-results-session-off')).not.toBeNull();
    });
    expect(container.querySelector('.result-card .film-poster__image')).toBeNull();
    expect(container.querySelector('.result-card__director')).toBeNull();
    expect(container.querySelector('#tmdb-key-clear')).not.toBeNull();
    expect(container.querySelector('#tmdb-key-session-status')?.textContent).toContain(
      'disabled for this session',
    );
    expect(container.querySelector('#metadata-filter-unavailable')?.textContent).toContain(
      'turned off for this session',
    );
    expect(screen.getByRole('status').textContent).toContain('turned off for this session');
    expect(container.querySelector('#metadata-results-prompt')).toBeNull();

    const callsWhileOff = fetchMock.calls.length;
    await fireEvent.click(byId<HTMLButtonElement>(container, 'roll-again-button'));
    await waitFor(() => {
      expect(client.pickCalls.length).toBeGreaterThanOrEqual(2);
    });
    await delay(150);
    expect(fetchMock.calls).toHaveLength(callsWhileOff);
    expect(container.querySelector('.result-card .film-poster__image')).toBeNull();

    await fireEvent.click(byId<HTMLInputElement>(container, 'tmdb-key-session-toggle'));
    await waitFor(() => {
      expect(container.querySelector('.result-card .film-poster__image')).not.toBeNull();
    });
    expect(container.querySelector('#tmdb-key-session-status')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('turned back on for this session');
    expect(fetchMock.calls.length).toBeGreaterThan(callsWhileOff);
  });

  it('announces a remember save failure in the status region without losing the active token', async () => {
    vi.stubGlobal('fetch', createByokFetch({ entries: allEntries() }).fetchImpl);
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const { input, container } = renderPage(new RecordingByokClient());
    await loadSmall(input(), container);
    await fireEvent.click(byId<HTMLInputElement>(container, 'tmdb-key-remember'));
    await activateByokKey(container);
    const notice = byId<HTMLElement>(container, 'tmdb-key-remember-notice').textContent ?? '';
    expect(notice).toContain('could not be saved in this browser');
    expect(screen.getByRole('status').textContent).toContain('TMDB token accepted');
    expect(screen.getByRole('status').textContent).toContain('could not be saved in this browser');
    expect(loadStoredTmdbSession()).toBeNull();
    setItem.mockRestore();
  });

  it('resets candidate wants after zero-match cleanup so later year edits do not auto-enrich', async () => {
    const client = new RecordingByokClient();
    const entries = Object.fromEntries(
      Object.keys(allEntries()).map((title) => [title, { status: 'unmatched' as const }]),
    );
    const fetchMock = createByokFetch({ entries });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const { input, pickButton, container } = renderPage(client);
    await loadSmall(input(), container);
    await openFilters(container);
    await activateByokKey(container);
    await setInputValue(byId<HTMLInputElement>(container, 'runtime-min'), '90');
    await delay(200);
    await fireEvent.click(pickButton());
    await waitFor(() => {
      expect(
        container.querySelector('#metadata-match-summary')?.textContent?.replace(/\s+/g, ' '),
      ).toMatch(/Matched 0 of 5 checked candidate films/);
    });
    expect(byId<HTMLInputElement>(container, 'runtime-min').value).toBe('');
    const candidateCallsAfterZero = client.candidateCalls.length;
    await setInputValue(byId<HTMLInputElement>(container, 'year-from'), '2000');
    await delay(400);
    expect(client.candidateCalls).toHaveLength(candidateCallsAfterZero);
  });
});

async function activateByokKeyExpectValidation(container: HTMLElement, token = TOKEN) {
  const input = byId<HTMLInputElement>(container, 'tmdb-key-input');
  await fireEvent.input(input, { target: { value: token } });
  await fireEvent.click(byId<HTMLButtonElement>(container, 'tmdb-key-submit'));
  await waitFor(() => {
    expect(container.querySelector('#tmdb-key-status')?.textContent).toContain('Validating');
  });
}

function searchQueries(calls: Array<{ url: string }>): string[] {
  return calls
    .filter((call) => call.url.startsWith(SEARCH_PREFIX))
    .map((call) => new URL(call.url).searchParams.get('query') ?? '');
}

async function loadNamedWatchlist(
  input: HTMLInputElement,
  container: HTMLElement,
  fixtureName: string,
  asName: string,
) {
  await selectFiles(input, [fixtureFile(fixtureName, asName)]);
  await waitFor(() => {
    expect(container.textContent).toMatch(/Found \d+ film\(s\)/);
  });
  const confirm = container.querySelector<HTMLInputElement>('#random-watchlist-file-confirm');
  if (confirm) {
    await fireEvent.click(confirm);
    await waitFor(() => {
      expect(confirm.checked).toBe(true);
    });
  }
}

async function pickWithRuntime(
  page: ReturnType<typeof renderPage>,
  runtimeMin: string,
) {
  await openFilters(page.container);
  await activateByokKey(page.container);
  await setInputValue(byId<HTMLInputElement>(page.container, 'runtime-min'), runtimeMin);
  await delay(200);
  await fireEvent.click(page.pickButton());
}

describe('RandomPage saved watchlist metadata cache', () => {
  const aliceFile = 'letterboxd-alice-2026-12-29-13.50.00.csv';

  it('saves lazy lookups per username, reuses them after reload and updated exports, and keeps usernames separate', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const entries = allEntries({
      'Sixth Sense': {
        status: 'matched',
        metadata: makeMetadata({
          tmdb_id: 6,
          runtime_minutes: 120,
          overview: 'Sixth synopsis.',
        }),
      },
    });
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const firstPage = renderPage(client);
    await loadNamedWatchlist(firstPage.input(), firstPage.container, 'valid_small.csv', aliceFile);
    await pickWithRuntime(firstPage, '90');
    await waitFor(() => {
      expect(firstPage.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(firstPage.container, 'pick-button').disabled).toBe(false);
    });
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind']);
    const aliceIdentity = parseWatchlistCacheIdentity(aliceFile);
    const storedAfterFirst = loadStoredWatchlistMetadata(aliceIdentity);
    expect(Object.keys(storedAfterFirst?.entries ?? {})).toEqual(['boxd:bb02']);
    expect(storedAfterFirst?.entries['boxd:bb02']?.metadata?.tmdb_id).toBe(2);
    const firstHint = byId<HTMLElement>(firstPage.container, 'random-metadata-cache-status')
      .textContent ?? '';
    expect(firstHint).toContain('Saved TMDB metadata for this watchlist (1 checked film');
    expect(firstHint).toContain('1 watchlist metadata cache stored in this browser');
    expect(localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY) ?? '').not.toContain(TOKEN);

    firstPage.unmount();
    const secondPage = renderPage(client);
    await waitFor(() => {
      expect(secondPage.container.textContent).toContain('Found 5 film(s)');
    });
    const restoredConfirm = await waitFor(() =>
      byId<HTMLInputElement>(secondPage.container, 'random-watchlist-file-confirm'),
    );
    await fireEvent.click(restoredConfirm);
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(secondPage.container, 'pick-button').disabled).toBe(false);
    });
    await pickWithRuntime(secondPage, '90');
    await waitFor(() => {
      expect(secondPage.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(secondPage.container, 'pick-button').disabled).toBe(false);
    });
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind']);
    expect(secondPage.container.querySelector('.result-card__director')?.textContent).toContain(
      'Directed by Jane Director',
    );

    await selectFiles(secondPage.input(), [
      makeFile(
        'letterboxd-alice-2027-01-15-09.10.11.csv',
        new TextEncoder().encode(
          'Date,Name,Year,Letterboxd URI\n2024-01-06,Second Wind,2002,https://boxd.it/bb02\n2024-01-10,Sixth Sense,2005,https://boxd.it/ff06\n',
        ),
      ),
    ]);
    await waitFor(() => {
      expect(secondPage.container.textContent).toContain('Found 2 film(s)');
    });
    const updatedConfirm = await waitFor(() =>
      byId<HTMLInputElement>(secondPage.container, 'random-watchlist-file-confirm'),
    );
    await fireEvent.click(updatedConfirm);
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(secondPage.container, 'pick-button').disabled).toBe(false);
    });
    await setInputValue(byId<HTMLInputElement>(secondPage.container, 'runtime-min'), '90');
    await delay(200);
    await fireEvent.click(secondPage.pickButton());
    await waitFor(() => {
      expect(secondPage.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Sixth Sense',
      );
    });
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(secondPage.container, 'pick-button').disabled).toBe(false);
    });
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind', 'Sixth Sense']);
    const storedAfterUpdate = loadStoredWatchlistMetadata(aliceIdentity);
    expect(Object.keys(storedAfterUpdate?.entries ?? {}).sort()).toEqual([
      'boxd:bb02',
      'boxd:ff06',
    ]);
    expect(
      byId<HTMLElement>(secondPage.container, 'random-metadata-cache-status').textContent,
    ).toContain('(2 checked films');

    await loadNamedWatchlist(
      secondPage.input(),
      secondPage.container,
      'valid_small.csv',
      'letterboxd-bob-2026-12-29-13.50.00.csv',
    );
    await setInputValue(byId<HTMLInputElement>(secondPage.container, 'runtime-min'), '90');
    await delay(200);
    await fireEvent.click(secondPage.pickButton());
    await waitFor(() => {
      expect(secondPage.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(secondPage.container, 'pick-button').disabled).toBe(false);
    });
    expect(searchQueries(fetchMock.calls)).toEqual([
      'Second Wind',
      'Sixth Sense',
      'Second Wind',
    ]);
    expect(loadStoredWatchlistMetadataOverview().caches.map((cache) => cache.id).sort()).toEqual([
      'username:alice',
      'username:bob',
    ]);
  });

  it('clears saved watchlist metadata from the Random page control and announces it', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const page = renderPage(client);
    await loadSmall(page.input(), page.container);
    await pickWithRuntime(page, '90');
    await waitFor(() => {
      expect(page.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(page.container, 'pick-button').disabled).toBe(false);
    });
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind']);
    expect(loadStoredWatchlistMetadataOverview().totalEntries).toBe(1);

    await fireEvent.click(byId<HTMLButtonElement>(page.container, 'clear-saved-metadata-button'));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'Saved watchlist metadata cleared from this browser.',
      );
    });
    expect(localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY)).toBeNull();
    expect(loadStoredWatchlistMetadataOverview()).toEqual({ caches: [], totalEntries: 0 });
    expect(page.container.querySelector('#clear-saved-metadata-button')).toBeNull();
    expect(
      byId<HTMLElement>(page.container, 'random-metadata-cache-status').textContent,
    ).toContain('Saved watchlist metadata cleared from this browser.');
    expect(document.activeElement?.id).toBe('random-metadata-cache-status');

    const picksBeforeRoll = client.pickCalls.length;
    await fireEvent.click(byId<HTMLButtonElement>(page.container, 'roll-again-button'));
    await waitFor(() => {
      expect(client.pickCalls.length).toBeGreaterThan(picksBeforeRoll);
      expect(page.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    await delay(50);
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind']);
  });

  it('offers to also clear saved metadata when clearing the key and rehydrates when the key returns', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const page = renderPage(client);
    await loadSmall(page.input(), page.container);
    await pickWithRuntime(page, '90');
    await waitFor(() => {
      expect(page.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(page.container, 'pick-button').disabled).toBe(false);
    });
    expect(page.container.querySelector('.result-card .film-poster__image')).not.toBeNull();
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind']);
    const clearOption = byId<HTMLInputElement>(page.container, 'tmdb-key-clear-metadata');
    expect(clearOption.checked).toBe(false);

    await fireEvent.click(byId<HTMLButtonElement>(page.container, 'tmdb-key-clear'));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'TMDB token cleared from this page.',
      );
    });
    expect(screen.getByRole('status').textContent).not.toContain(
      'Saved watchlist metadata was also cleared',
    );
    expect(loadStoredWatchlistMetadataOverview().totalEntries).toBe(1);
    expect(page.container.querySelector('#random-metadata-cache-status')?.textContent).toContain(
      'Saved TMDB metadata for this watchlist',
    );
    expect(page.container.querySelector('.result-card .film-poster__image')).toBeNull();

    await activateByokKey(page.container);
    await setInputValue(byId<HTMLInputElement>(page.container, 'runtime-min'), '90');
    await delay(200);
    await fireEvent.click(page.pickButton());
    await waitFor(() => {
      expect(page.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(page.container, 'pick-button').disabled).toBe(false);
    });
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind']);
    expect(page.container.querySelector('.result-card .film-poster__image')).not.toBeNull();

    await fireEvent.click(byId<HTMLInputElement>(page.container, 'tmdb-key-clear-metadata'));
    await waitFor(() => {
      expect(byId<HTMLInputElement>(page.container, 'tmdb-key-clear-metadata').checked).toBe(true);
    });
    await fireEvent.click(byId<HTMLButtonElement>(page.container, 'tmdb-key-clear'));
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'TMDB token cleared from this page. Saved watchlist metadata was also cleared from this browser.',
      );
    });
    expect(localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY)).toBeNull();
    expect(loadStoredWatchlistMetadataOverview()).toEqual({ caches: [], totalEntries: 0 });
    expect(page.container.querySelector('#random-metadata-cache-status')).toBeNull();
    expect(page.container.querySelector('#clear-saved-metadata-button')).toBeNull();
  });

  it('shows a non-blocking hint and keeps the in-memory cache when saving metadata fails', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const page = renderPage(client);
    await loadSmall(page.input(), page.container);
    await openFilters(page.container);
    await activateByokKey(page.container);
    await setInputValue(byId<HTMLInputElement>(page.container, 'runtime-min'), '90');
    await delay(200);
    const originalSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === WATCHLIST_METADATA_STORAGE_KEY) {
        throw new DOMException('full', 'QuotaExceededError');
      }
      originalSetItem.call(this, key, value);
    });
    await fireEvent.click(page.pickButton());
    await waitFor(() => {
      expect(page.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    await waitFor(() => {
      expect(byId<HTMLButtonElement>(page.container, 'pick-button').disabled).toBe(false);
    });
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind']);
    expect(
      byId<HTMLElement>(page.container, 'random-metadata-cache-status').textContent,
    ).toContain('TMDB metadata could not be saved in this browser');
    expect(localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY)).toBeNull();
    expect(byId<HTMLButtonElement>(page.container, 'pick-button').disabled).toBe(false);

    const picksBeforeRoll = client.pickCalls.length;
    await fireEvent.click(byId<HTMLButtonElement>(page.container, 'roll-again-button'));
    await waitFor(() => {
      expect(client.pickCalls.length).toBeGreaterThan(picksBeforeRoll);
      expect(page.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    await delay(50);
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind']);
  });

  it('does not reuse expired saved metadata after six months of no updates', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const old = Date.now() - 200 * 24 * 60 * 60 * 1000;
    const saved = saveStoredWatchlistMetadata(
      parseWatchlistCacheIdentity('watchlist.csv'),
      [
        {
          key: 'boxd:bb02',
          status: 'matched',
          metadata: makeMetadata({ tmdb_id: 2, runtime_minutes: 130 }),
        },
      ],
      old,
    );
    expect(saved.ok).toBe(true);
    const client = new RecordingByokClient();
    const fetchMock = createByokFetch({ entries: allEntries() });
    vi.stubGlobal('fetch', fetchMock.fetchImpl);
    const page = renderPage(client);
    await loadSmall(page.input(), page.container);
    expect(localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY)).toBeNull();
    await pickWithRuntime(page, '90');
    await waitFor(() => {
      expect(page.container.querySelector('#result-heading-0')?.textContent).toContain(
        'Second Wind',
      );
    });
    expect(searchQueries(fetchMock.calls)).toEqual(['Second Wind']);
    const refreshed = loadStoredWatchlistMetadata(parseWatchlistCacheIdentity('watchlist.csv'));
    expect(refreshed?.updatedAt).toBeGreaterThan(old);
    expect(Object.keys(refreshed?.entries ?? {})).toEqual(['boxd:bb02']);
  });
});
