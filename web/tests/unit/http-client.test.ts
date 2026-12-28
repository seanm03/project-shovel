import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CoreError,
  createCoreClient,
  FakeCoreClient,
  HttpCoreClient,
  resolveApiUrl,
  WasmCoreClient,
  type ParsedWatchlistSummary,
} from '../../src/lib/core';
import { serializeMetadataMap } from '../../src/lib/core/metadata-json';

interface CapturedCall {
  url: string;
  init: RequestInit;
}

function responseFor(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as Response;
}

function createFetch(body: unknown = {}, status = 200) {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return responseFor(body, status);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const summary: ParsedWatchlistSummary = {
  row_count: 2,
  valid_row_count: 2,
  unique_film_count: 2,
  duplicates_removed: 0,
  skipped_rows: 0,
  invalid_uri_rows: 0,
  missing_year_rows: 0,
  year_min: 2000,
  year_max: 2001,
  requires_confirmation: false,
  filename_display: 'watchlist.csv',
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('HttpCoreClient', () => {
  it('resolves API URLs from empty, relative, and absolute bases', () => {
    expect(resolveApiUrl('', '/api/v1/health')).toBe('/api/v1/health');
    expect(resolveApiUrl('/project-shovel/', '/api/v1/health')).toBe(
      '/project-shovel/api/v1/health',
    );
    expect(resolveApiUrl('http://127.0.0.1:3000/', 'api/v1/health')).toBe(
      'http://127.0.0.1:3000/api/v1/health',
    );
  });

  it('parseWatchlist posts multipart watchlist bytes without manual content type', async () => {
    const { calls, fetchImpl } = createFetch(summary);
    const client = new HttpCoreClient('http://127.0.0.1:3000', fetchImpl);
    expect(client.runsLocally).toBe(false);
    const bytes = new TextEncoder().encode('Date,Name,Year,Letterboxd URI\n');
    const result = await client.parseWatchlist({ filename: 'watchlist.csv', bytes });
    expect(result).toEqual(summary);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://127.0.0.1:3000/api/v1/watchlist/parse');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.credentials).toBe('omit');
    expect(calls[0].init.cache).toBe('no-store');
    expect(calls[0].init.mode).toBe('cors');
    expect(new Headers(calls[0].init.headers).has('content-type')).toBe(false);
    const form = calls[0].init.body as FormData;
    expect([...form.keys()]).toEqual(['watchlist']);
    const file = form.get('watchlist') as File;
    expect(file.name).toBe('watchlist.csv');
    expect(file.type).toBe('text/csv');
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual(Array.from(bytes));
  });

  it('countEligible includes options only when filters are supplied', async () => {
    const { calls, fetchImpl } = createFetch(3);
    const client = new HttpCoreClient('', fetchImpl);
    const bytes = new Uint8Array([1, 2, 3]);
    await expect(client.countEligible({ filename: 'a.csv', bytes })).resolves.toBe(3);
    const firstForm = calls[0].init.body as FormData;
    expect([...firstForm.keys()]).toEqual(['watchlist']);

    // The removed title_contains filter is no longer part of the client contract.
    await expect(
      client.countEligible({ filename: 'a.csv', bytes }, { year_from: 2000 }),
    ).resolves.toBe(3);
    const secondForm = calls[1].init.body as FormData;
    expect([...secondForm.keys()]).toEqual(['watchlist', 'options']);
    expect(JSON.parse(String(secondForm.get('options')))).toEqual({
      filters: { year_from: 2000 },
    });
    expect(calls[1].url).toBe('/api/v1/watchlist/count-eligible');
  });

  it('pickRandom and compareWatchlists send ordered multipart fields', async () => {
    const { calls, fetchImpl } = createFetch({});
    const client = new HttpCoreClient('https://api.example.test/prefix', fetchImpl);
    await client.pickRandom(
      { filename: 'a.csv', bytes: new Uint8Array(1) },
      { sample_count: 2, seed: 's' },
    );
    const pickForm = calls[0].init.body as FormData;
    expect([...pickForm.keys()]).toEqual(['watchlist', 'options']);
    expect(JSON.parse(String(pickForm.get('options')))).toEqual({ sample_count: 2, seed: 's' });
    expect(calls[0].url).toBe('https://api.example.test/prefix/api/v1/random-picker');

    await client.compareWatchlists(
      [
        { filename: 'a.csv', label: 'Alice', bytes: new Uint8Array(1) },
        { filename: 'b.csv', label: 'Bob', bytes: new Uint8Array(2) },
      ],
      { threshold: 2 },
    );
    const groupForm = calls[1].init.body as FormData;
    expect([...groupForm.keys()]).toEqual(['watchlist', 'label', 'watchlist', 'label', 'options']);
    expect(groupForm.getAll('label')).toEqual(['Alice', 'Bob']);
    const files = groupForm.getAll('watchlist') as File[];
    expect(files.map((file) => file.name)).toEqual(['a.csv', 'b.csv']);
    expect(JSON.parse(String(groupForm.get('options')))).toEqual({ threshold: 2 });
    expect(calls[1].url).toBe('https://api.example.test/prefix/api/v1/group-watchlist');
  });

  it('capabilities performs a GET and maps core error envelopes', async () => {
    const { calls, fetchImpl } = createFetch(
      { error: { code: 'EMPTY_WATCHLIST', message: 'The file is empty.', details: ['d'] } },
      400,
    );
    const client = new HttpCoreClient('', fetchImpl);
    await expect(client.capabilities()).rejects.toMatchObject({
      name: 'CoreError',
      code: 'EMPTY_WATCHLIST',
      message: 'The file is empty.',
      details: ['d'],
    });
    expect(calls[0].url).toBe('/api/v1/capabilities');
    expect(calls[0].init.method).toBe('GET');
  });

  it('maps non-JSON responses, network failures, and aborts', async () => {
    const malformed = createFetch('not json', 500);
    const client = new HttpCoreClient('', malformed.fetchImpl);
    await expect(client.capabilities()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'The API returned an error.',
    });

    const malformedOk = createFetch('not json', 200);
    const okClient = new HttpCoreClient('', malformedOk.fetchImpl);
    await expect(okClient.capabilities()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'The API returned an error.',
    });

    const networkFailure = (async () => {
      throw new TypeError('network down');
    }) as typeof fetch;
    const offline = new HttpCoreClient('', networkFailure);
    await expect(offline.capabilities()).rejects.toMatchObject({ code: 'API_UNAVAILABLE' });

    const preAborted = new AbortController();
    preAborted.abort();
    const neverCalled = vi.fn() as unknown as typeof fetch;
    const abortedClient = new HttpCoreClient('', neverCalled);
    await expect(
      abortedClient.parseWatchlist({ filename: 'a.csv', bytes: new Uint8Array() }, preAborted.signal),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(neverCalled).not.toHaveBeenCalled();

    const abortingFetch = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('Aborted');
          error.name = 'AbortError';
          reject(error);
        });
      })) as typeof fetch;
    const controller = new AbortController();
    const aborting = new HttpCoreClient('', abortingFetch);
    const pending = aborting.parseWatchlist(
      { filename: 'a.csv', bytes: new Uint8Array() },
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(CoreError);
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('classifies an abort during the response body read as CANCELLED', async () => {
    const controller = new AbortController();
    const abortingBody = (async () =>
      ({
        ok: true,
        status: 200,
        text: async () => {
          controller.abort();
          const error = new Error('Aborted');
          error.name = 'AbortError';
          throw error;
        },
      }) as unknown as Response) as typeof fetch;
    const client = new HttpCoreClient('', abortingBody);
    await expect(
      client.parseWatchlist({ filename: 'a.csv', bytes: new Uint8Array() }, controller.signal),
    ).rejects.toMatchObject({ code: 'CANCELLED' });

    const failedBody = (async () =>
      ({
        ok: true,
        status: 200,
        text: async () => {
          throw new Error('stream reset');
        },
      }) as unknown as Response) as typeof fetch;
    const failing = new HttpCoreClient('', failedBody);
    await expect(
      failing.parseWatchlist({ filename: 'a.csv', bytes: new Uint8Array() }),
    ).rejects.toMatchObject({ code: 'API_UNAVAILABLE' });
  });

  it('times out stalled requests as API_UNAVAILABLE without retrying', async () => {
    let calls = 0;
    const stalled = ((_: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('Aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    }) as typeof fetch;
    const client = new HttpCoreClient('', stalled, 10);
    await expect(
      client.parseWatchlist({ filename: 'a.csv', bytes: new Uint8Array() }),
    ).rejects.toMatchObject({
      code: 'API_UNAVAILABLE',
      message: 'The API did not respond in time.',
    });
    expect(calls).toBe(1);
  });

  it('invokes fetch with the global receiver for browser compatibility', async () => {
    let receiver: unknown = null;
    const fetchImpl = function (this: unknown) {
      receiver = this;
      return Promise.resolve(responseFor(1));
    } as unknown as typeof fetch;
    const client = new HttpCoreClient('', fetchImpl);
    await expect(client.capabilities()).resolves.toBe(1);
    expect(receiver).toBe(globalThis);
  });

  it('enrichMetadata posts watchlist then deterministic options for keys mode', async () => {
    const body = {
      total_candidates: 1,
      offset: 0,
      limit: 1,
      next_offset: null,
      max_films: 250,
      films: [
        {
          key: 'boxd:aa01',
          title: 'First Light',
          year: 2001,
          status: 'matched',
          metadata: {
            tmdb_id: 1,
            runtime_minutes: 100,
            genres: [{ id: 28, name: 'Action' }],
            director: 'Jane Director',
            tagline: null,
            overview: 'A synopsis.',
            poster_url: 'https://image.tmdb.org/t/p/w500/a.jpg',
            poster_thumb_url: null,
          },
        },
      ],
      summary: { matched: 1, ambiguous: 0, year_mismatch: 0, unmatched: 0, error: 0 },
    };
    const { calls, fetchImpl } = createFetch(body);
    const client = new HttpCoreClient('', fetchImpl);
    const result = await client.enrichMetadata(
      { filename: 'watchlist.csv', bytes: new Uint8Array([1, 2]) },
      { keys: ['boxd:aa01', 'boxd:bb02'] },
    );
    expect(result).toEqual(body);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/v1/metadata/enrich');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.credentials).toBe('omit');
    expect(calls[0].init.cache).toBe('no-store');
    expect(calls[0].init.mode).toBe('cors');
    expect(new Headers(calls[0].init.headers).has('content-type')).toBe(false);
    const form = calls[0].init.body as FormData;
    expect([...form.keys()]).toEqual(['watchlist', 'options']);
    expect(JSON.parse(String(form.get('options')))).toEqual({ keys: ['boxd:aa01', 'boxd:bb02'] });
  });

  it('enrichMetadata serializes filter mode options in deterministic field order', async () => {
    const { calls, fetchImpl } = createFetch({
      total_candidates: 0,
      offset: 5,
      limit: 10,
      next_offset: null,
      max_films: 250,
      films: [],
      summary: { matched: 0, ambiguous: 0, year_mismatch: 0, unmatched: 0, error: 0 },
    });
    const client = new HttpCoreClient('', fetchImpl);
    await client.enrichMetadata(
      { filename: 'watchlist.csv', bytes: new Uint8Array([1]) },
      { filters: { year_to: 1999, year_from: 1990, decades: [1990] }, offset: 5, limit: 10 },
    );
    const options = String((calls[0].init.body as FormData).get('options'));
    expect(options).toBe(
      '{"filters":{"year_from":1990,"year_to":1999,"decades":[1990]},"offset":5,"limit":10}',
    );
  });

  it('enrichMetadataItems posts options-only multipart items mode without a watchlist', async () => {
    const { calls, fetchImpl } = createFetch({
      total_candidates: 2,
      offset: 2,
      limit: 25,
      next_offset: null,
      max_films: 250,
      films: [],
      summary: { matched: 0, ambiguous: 0, year_mismatch: 0, unmatched: 0, error: 0 },
    });
    const client = new HttpCoreClient('', fetchImpl);
    await expect(
      client.enrichMetadataItems(
        [
          { key: 'boxd:aa01', title: 'First Light', year: 2001 },
          { key: 'boxd:bb02', title: 'Second Wind', year: null },
        ],
        { offset: 2, limit: 25 },
      ),
    ).resolves.toMatchObject({ total_candidates: 2 });
    expect(calls[0].url).toBe('/api/v1/metadata/enrich');
    const form = calls[0].init.body as FormData;
    expect([...form.keys()]).toEqual(['options']);
    expect(JSON.parse(String(form.get('options')))).toEqual({
      items: [
        { key: 'boxd:aa01', title: 'First Light', year: 2001 },
        { key: 'boxd:bb02', title: 'Second Wind', year: null },
      ],
      offset: 2,
      limit: 25,
    });
  });

  it('appends metadata multipart JSON with sorted keys to count and pick', async () => {
    const { calls, fetchImpl } = createFetch(2);
    const client = new HttpCoreClient('', fetchImpl);
    const metadata = {
      'boxd:zz99': {
        tmdb_id: 9,
        runtime_minutes: 90,
        genres: [{ id: 28, name: 'Action' }],
        director: 'Director Z',
        tagline: null,
        overview: null,
        poster_url: 'https://image.tmdb.org/t/p/w500/z.jpg',
        poster_thumb_url: 'https://image.tmdb.org/t/p/w342/z.jpg',
      },
      'boxd:aa01': {
        tmdb_id: 1,
        runtime_minutes: null,
        genres: [],
        director: null,
        tagline: 'A tagline',
        overview: 'A synopsis',
        poster_url: null,
        poster_thumb_url: null,
      },
    };
    await client.countEligible(
      { filename: 'a.csv', bytes: new Uint8Array([1]) },
      { runtime_from: 80, runtime_to: 120, genres: [28] },
      undefined,
      metadata,
    );
    const countForm = calls[0].init.body as FormData;
    expect([...countForm.keys()]).toEqual(['watchlist', 'options', 'metadata']);
    expect(String(countForm.get('metadata'))).toBe(
      '{"boxd:aa01":{"tmdb_id":1,"runtime_minutes":null,"genres":[],"director":null,"tagline":"A tagline","overview":"A synopsis","poster_url":null,"poster_thumb_url":null},' +
        '"boxd:zz99":{"tmdb_id":9,"runtime_minutes":90,"genres":[{"id":28,"name":"Action"}],"director":"Director Z","tagline":null,"overview":null,"poster_url":"https://image.tmdb.org/t/p/w500/z.jpg","poster_thumb_url":"https://image.tmdb.org/t/p/w342/z.jpg"}}',
    );

    const pickFetch = createFetch({});
    const pickClient = new HttpCoreClient('', pickFetch.fetchImpl);
    await pickClient.pickRandom(
      { filename: 'a.csv', bytes: new Uint8Array([1]) },
      { sample_count: 1 },
      undefined,
      { 'boxd:aa01': metadata['boxd:aa01'] },
    );
    const pickForm = pickFetch.calls[0].init.body as FormData;
    expect([...pickForm.keys()]).toEqual(['watchlist', 'options', 'metadata']);
    expect(JSON.parse(String(pickForm.get('metadata')))['boxd:aa01'].tmdb_id).toBe(1);

    const plainFetch = createFetch({});
    const plainClient = new HttpCoreClient('', plainFetch.fetchImpl);
    await plainClient.countEligible({ filename: 'a.csv', bytes: new Uint8Array([1]) });
    expect([...(plainFetch.calls[0].init.body as FormData).keys()]).toEqual(['watchlist']);
  });

  it('maps metadata error envelopes including limit details and rate limits', async () => {
    const limit = createFetch(
      {
        error: {
          code: 'METADATA_LIMIT_EXCEEDED',
          message: 'Metadata enrichment is limited to 250 candidate films.',
          details: ['limit=250', 'candidates=300'],
        },
      },
      422,
    );
    const client = new HttpCoreClient('', limit.fetchImpl);
    await expect(
      client.enrichMetadata(
        { filename: 'a.csv', bytes: new Uint8Array([1]) },
        { filters: {} },
      ),
    ).rejects.toMatchObject({
      code: 'METADATA_LIMIT_EXCEEDED',
      details: ['limit=250', 'candidates=300'],
    });

    const rate = createFetch(
      { error: { code: 'RATE_LIMITED', message: 'Too many requests.', details: [] } },
      429,
    );
    const rateClient = new HttpCoreClient('', rate.fetchImpl);
    await expect(
      rateClient.enrichMetadata(
        { filename: 'a.csv', bytes: new Uint8Array([1]) },
        { keys: ['boxd:aa01'] },
      ),
    ).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      message: 'Too many requests.',
      details: [],
    });
  });

  it('serializes an omitted overview as null after tagline in the metadata map JSON', () => {
    const withoutOverview = {
      tmdb_id: 5,
      runtime_minutes: 95,
      genres: [{ id: 28, name: 'Action' }],
      director: 'Director',
      tagline: 'Tagline',
    };
    const withOverview = {
      ...withoutOverview,
      tmdb_id: 6,
      overview: 'Kept synopsis.',
    };
    const serialized = serializeMetadataMap({
      'boxd:bb02': withOverview,
      'boxd:aa01': withoutOverview,
    } as unknown as Parameters<typeof serializeMetadataMap>[0]);
    expect(serialized).toBe(
      '{"boxd:aa01":{"tmdb_id":5,"runtime_minutes":95,"genres":[{"id":28,"name":"Action"}],"director":"Director","tagline":"Tagline","overview":null,"poster_url":null,"poster_thumb_url":null},' +
        '"boxd:bb02":{"tmdb_id":6,"runtime_minutes":95,"genres":[{"id":28,"name":"Action"}],"director":"Director","tagline":"Tagline","overview":"Kept synopsis.","poster_url":null,"poster_thumb_url":null}}',
    );
    expect(serialized.indexOf('"overview":null')).toBeLessThan(
      serialized.indexOf('"poster_url":null'),
    );
  });

  it('propagates the 429 Retry-After header into the CoreError retry_after detail', async () => {
    const envelope = { error: { code: 'RATE_LIMITED', message: 'Too many requests.', details: [] } };
    const secondsFetch = (async () => responseFor(envelope, 429, { 'retry-after': '12' })) as typeof fetch;
    const secondsClient = new HttpCoreClient('', secondsFetch);
    const secondsError = await secondsClient
      .enrichMetadata({ filename: 'a.csv', bytes: new Uint8Array([1]) }, { keys: ['boxd:aa01'] })
      .catch((error: unknown) => error);
    expect(secondsError).toMatchObject({
      code: 'RATE_LIMITED',
      message: 'Too many requests.',
      details: ['retry_after=12'],
    });
    expect(secondsError).toBeInstanceOf(CoreError);

    const future = new Date(Date.now() + 30_000).toUTCString();
    const dateFetch = (async () => responseFor(envelope, 429, { 'retry-after': future })) as typeof fetch;
    const dateClient = new HttpCoreClient('', dateFetch);
    const dateError = await dateClient
      .enrichMetadata({ filename: 'a.csv', bytes: new Uint8Array([1]) }, { keys: ['boxd:aa01'] })
      .catch((error: unknown) => error);
    const detail = (dateError as CoreError).details.find((item) => item.startsWith('retry_after='));
    const dateSeconds = Number(detail?.slice('retry_after='.length));
    expect(dateSeconds).toBeGreaterThan(0);
    expect(dateSeconds).toBeLessThanOrEqual(30);

    // Non-429 errors never gain a retry detail, and servers that already send
    // `retry_after=` in details are not duplicated.
    const injectedFetch = (async () =>
      responseFor(
        {
          error: {
            code: 'RATE_LIMITED',
            message: 'Too many requests.',
            details: ['retry_after=5'],
          },
        },
        429,
        { 'retry-after': '9' },
      )) as typeof fetch;
    const injectedClient = new HttpCoreClient('', injectedFetch);
    await expect(
      injectedClient.enrichMetadata(
        { filename: 'a.csv', bytes: new Uint8Array([1]) },
        { keys: ['boxd:aa01'] },
      ),
    ).rejects.toMatchObject({ details: ['retry_after=5'] });
  });

  it('aborts and times out metadata enrichment without retrying', async () => {
    const preAborted = new AbortController();
    preAborted.abort();
    const neverCalled = vi.fn() as unknown as typeof fetch;
    const client = new HttpCoreClient('', neverCalled);
    await expect(
      client.enrichMetadata(
        { filename: 'a.csv', bytes: new Uint8Array([1]) },
        { filters: {} },
        preAborted.signal,
      ),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(neverCalled).not.toHaveBeenCalled();

    let calls = 0;
    const stalled = ((_: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('Aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    }) as typeof fetch;
    const timeoutClient = new HttpCoreClient('', stalled, 10);
    await expect(
      timeoutClient.enrichMetadata(
        { filename: 'a.csv', bytes: new Uint8Array([1]) },
        { keys: ['boxd:aa01'] },
      ),
    ).rejects.toMatchObject({ code: 'API_UNAVAILABLE' });
    expect(calls).toBe(1);
  });

  it('never sends browser-entered TMDB credentials or touches browser storage in HTTP mode', async () => {
    localStorage.clear();
    sessionStorage.clear();
    document.cookie = '';
    const { calls, fetchImpl } = createFetch({
      total_candidates: 0,
      offset: 0,
      limit: 0,
      next_offset: null,
      max_films: 250,
      films: [],
      summary: { matched: 0, ambiguous: 0, year_mismatch: 0, unmatched: 0, error: 0 },
    });
    const client = new HttpCoreClient('', fetchImpl);
    await client.enrichMetadata(
      { filename: 'watchlist.csv', bytes: new Uint8Array([1]) },
      { keys: ['boxd:aa01'] },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/v1/metadata/enrich');
    expect(calls[0].url).not.toContain('api_key');
    expect(calls[0].url).not.toContain('themoviedb');
    expect(new Headers(calls[0].init.headers).has('authorization')).toBe(false);
    const form = calls[0].init.body as FormData;
    expect([...form.keys()]).toEqual(['watchlist', 'options']);
    expect(String(form.get('options'))).not.toContain('test-read-access-token');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(document.cookie).toBe('');
  });

  it('honors the fake-build test seam for the HTTP metadata client', () => {
    vi.stubEnv('VITE_CORE_MODE', 'fake');
    (globalThis as { __SHOVEL_TEST_CORE_MODE__?: unknown }).__SHOVEL_TEST_CORE_MODE__ = 'http';
    try {
      expect(createCoreClient()).toBeInstanceOf(HttpCoreClient);
    } finally {
      delete (globalThis as { __SHOVEL_TEST_CORE_MODE__?: unknown }).__SHOVEL_TEST_CORE_MODE__;
    }
    expect(createCoreClient()).toBeInstanceOf(FakeCoreClient);
  });

  it('selects HttpCoreClient only in http mode and preserves fake/wasm defaults', () => {
    vi.stubEnv('VITE_CORE_MODE', 'http');
    expect(createCoreClient()).toBeInstanceOf(HttpCoreClient);
    vi.stubEnv('VITE_CORE_MODE', 'fake');
    expect(createCoreClient()).toBeInstanceOf(FakeCoreClient);
    vi.stubEnv('VITE_CORE_MODE', 'wasm');
    expect(createCoreClient()).toBeInstanceOf(WasmCoreClient);
  });
});
