import { describe, expect, it, vi } from 'vitest';
import {
  ByokMetadataTransport,
  CoreError,
  FakeCoreClient,
  HttpCoreClient,
  TMDB_API_BASE,
  TMDB_CONFIGURATION_URL,
  TMDB_MAX_RESPONSE_BYTES,
  byokMetadataCapabilities,
  createMetadataRuntime,
  normalizeTokenInput,
  type Capabilities,
  type FilmMetadata,
  type MetadataCandidate,
  type TmdbItemResolution,
  type TmdbMatcher,
  type TmdbSearchDecision,
} from '../../src/lib/core';

const TOKEN = 'test-read-access-token';

function metadata(overrides: Partial<FilmMetadata> = {}): FilmMetadata {
  return {
    tmdb_id: 42,
    runtime_minutes: 100,
    genres: [{ id: 28, name: 'Action' }],
    director: 'Jane Director',
    tagline: 'A tagline.',
    overview: 'A synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/poster.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/poster.jpg',
    ...overrides,
  };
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

interface FetchCall {
  url: string;
  init: RequestInit;
}

function makeFetch(
  handler: (url: string, init: RequestInit, callIndex: number) => Response | Promise<Response>,
) {
  const calls: FetchCall[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit, calls.length - 1);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function defaultMatcher(overrides: Partial<TmdbMatcher> = {}): TmdbMatcher {
  return {
    prepareLookup: vi.fn(async (title, year) => {
      const trimmed = title.trim();
      if (!trimmed) {
        return { kind: 'done' as const, status: 'unmatched' as const };
      }
      const query = encodeURIComponent(trimmed);
      const yearPart = year === null ? '' : `&year=${year}`;
      return {
        kind: 'search' as const,
        url: `${TMDB_API_BASE}search/movie?query=${query}&include_adult=false&language=en-US&page=1${yearPart}`,
      };
    }),
    resolveSearch: vi.fn(async (searchJson: string) => {
      const parsed = JSON.parse(searchJson) as { decision?: TmdbSearchDecision };
      return parsed.decision ?? ({ kind: 'done' as const, status: 'unmatched' as const });
    }),
    resolveDetails: vi.fn(async (detailsJson: string) => {
      const parsed = JSON.parse(detailsJson) as { resolution?: TmdbItemResolution };
      return parsed.resolution ?? { status: 'error' as const, metadata: null };
    }),
    ...overrides,
  };
}

function detailsDecision(tmdbId = 42, expectedYear: number | null = 2001): TmdbSearchDecision {
  return {
    kind: 'details',
    tmdb_id: tmdbId,
    details_url: `${TMDB_API_BASE}movie/${tmdbId}?language=en-US&append_to_response=credits`,
    expected_year: expectedYear,
  };
}

function item(key: string, title: string, year: number | null = 2001): MetadataCandidate {
  return { key, title, year };
}

describe('normalizeTokenInput', () => {
  it('trims surrounding whitespace and rejects empty, control, and overlong input', () => {
    expect(normalizeTokenInput(`  ${TOKEN}\n`)).toEqual({ ok: true, token: TOKEN });
    expect(normalizeTokenInput('   ')).toEqual({ ok: false, code: 'EMPTY' });
    expect(normalizeTokenInput('abc\ndef')).toEqual({ ok: false, code: 'INVALID' });
    expect(normalizeTokenInput('a\u0000b')).toEqual({ ok: false, code: 'INVALID' });
    expect(normalizeTokenInput('x'.repeat(1_025))).toEqual({ ok: false, code: 'TOO_LONG' });
    expect(normalizeTokenInput('x'.repeat(1_024)).ok).toBe(true);
  });
});

describe('byokMetadataCapabilities', () => {
  it('mirrors the documented BYOK limits', () => {
    expect(byokMetadataCapabilities(true)).toEqual({
      enabled: true,
      max_films: 250,
      batch_size: 25,
      concurrency: 4,
      upstream_timeout_seconds: 4,
    });
    expect(byokMetadataCapabilities(false).enabled).toBe(false);
  });
});

describe('createMetadataRuntime', () => {
  const baseCapabilities: Capabilities = {
    max_file_bytes: 1,
    max_files_random: 1,
    min_files_group: 2,
    max_files_group: 10,
    max_rows_per_file: 1,
    max_total_rows_group: 1,
    max_columns: 1,
    max_field_bytes: 1,
    max_options_bytes: 1,
    max_label_chars: 1,
    max_sample_count: 10,
    default_sample_count: 1,
    default_threshold: 2,
    max_display_filename_chars: 100,
  };

  it('selects byok for local clients with candidates and a matcher', () => {
    const client = new FakeCoreClient({ tmdbMatcher: defaultMatcher() });
    expect(createMetadataRuntime(client, baseCapabilities).mode).toBe('byok');
    expect(createMetadataRuntime(new FakeCoreClient(), baseCapabilities).mode).toBe('none');
  });

  it('selects server only for remote clients with enabled metadata capabilities', () => {
    const remote = new HttpCoreClient('', vi.fn() as unknown as typeof fetch);
    expect(
      createMetadataRuntime(remote, {
        ...baseCapabilities,
        metadata: { enabled: true, max_films: 250 },
      }).mode,
    ).toBe('server');
    expect(createMetadataRuntime(remote, baseCapabilities).mode).toBe('none');
  });
});

describe('ByokMetadataTransport token validation', () => {
  it('validates with an allowlisted Bearer GET and hardened fetch options', async () => {
    const { fetchImpl, calls } = makeFetch(() => mockedResponse(200, '{}'));
    const transport = new ByokMetadataTransport({ matcher: defaultMatcher(), fetchImpl });
    expect(transport.hasToken).toBe(false);
    transport.setToken(`  ${TOKEN}  `);
    expect(transport.hasToken).toBe(true);
    await expect(transport.validateToken()).resolves.toEqual({ state: 'active' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(TMDB_CONFIGURATION_URL);
    expect(calls[0].url).not.toContain(TOKEN);
    expect(calls[0].url).not.toContain('api_key');
    const init = calls[0].init;
    expect(init.method).toBe('GET');
    expect(init.mode).toBe('cors');
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect(init.redirect).toBe('error');
    expect(init.referrerPolicy).toBe('no-referrer');
    expect(init.body).toBeUndefined();
    expect(init.headers).toEqual({
      Authorization: `Bearer ${TOKEN}`,
      Accept: 'application/json',
    });
    transport.clearToken();
    expect(transport.hasToken).toBe(false);
  });

  it('maps validation failures without echoing the token', async () => {
    for (const status of [401, 403]) {
      const { fetchImpl } = makeFetch(() => mockedResponse(status, 'upstream body'));
      const transport = new ByokMetadataTransport({ matcher: defaultMatcher(), fetchImpl });
      transport.setToken(TOKEN);
      const result = await transport.validateToken();
      expect(result).toEqual({ state: 'invalid', code: 'METADATA_AUTH_FAILED' });
      expect(JSON.stringify(result)).not.toContain(TOKEN);
    }
    const rate = makeFetch(() => mockedResponse(429, '', { 'retry-after': '7' }));
    const rateTransport = new ByokMetadataTransport({
      matcher: defaultMatcher(),
      fetchImpl: rate.fetchImpl,
    });
    rateTransport.setToken(TOKEN);
    await expect(rateTransport.validateToken()).resolves.toEqual({
      state: 'transient',
      code: 'RATE_LIMITED',
      retryAfterSeconds: 7,
    });
    const server = makeFetch(() => mockedResponse(503));
    const serverTransport = new ByokMetadataTransport({
      matcher: defaultMatcher(),
      fetchImpl: server.fetchImpl,
    });
    serverTransport.setToken(TOKEN);
    await expect(serverTransport.validateToken()).resolves.toEqual({
      state: 'transient',
      code: 'METADATA_UNAVAILABLE',
    });
    const network = makeFetch(() => {
      throw new TypeError('network down');
    });
    const networkTransport = new ByokMetadataTransport({
      matcher: defaultMatcher(),
      fetchImpl: network.fetchImpl,
    });
    networkTransport.setToken(TOKEN);
    await expect(networkTransport.validateToken()).resolves.toEqual({
      state: 'transient',
      code: 'METADATA_UNAVAILABLE',
    });
  });

  it('maps validation timeouts to UPSTREAM_TIMEOUT and supports no-token/cancel checks', async () => {
    const { fetchImpl } = makeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    const transport = new ByokMetadataTransport({
      matcher: defaultMatcher(),
      fetchImpl,
      timeoutMs: 5,
    });
    await expect(transport.validateToken()).resolves.toEqual({
      state: 'invalid',
      code: 'METADATA_AUTH_FAILED',
    });
    transport.setToken(TOKEN);
    await expect(transport.validateToken()).resolves.toEqual({
      state: 'transient',
      code: 'UPSTREAM_TIMEOUT',
    });
    const controller = new AbortController();
    controller.abort();
    await expect(transport.validateToken(controller.signal)).rejects.toMatchObject({
      code: 'CANCELLED',
    });
  });
});

describe('ByokMetadataTransport enrichment', () => {
  it('runs search then details with Bearer-only GETs and maps metadata', async () => {
    const matcher = defaultMatcher();
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url.includes('/search/movie')) {
        return mockedResponse(200, JSON.stringify({ decision: detailsDecision() }));
      }
      if (url.includes('/movie/42')) {
        return mockedResponse(
          200,
          JSON.stringify({ resolution: { status: 'matched', metadata: metadata() } }),
        );
      }
      throw new Error(`unexpected url ${url}`);
    });
    const transport = new ByokMetadataTransport({ matcher, fetchImpl });
    transport.setToken(TOKEN);
    const response = await transport.enrichItems({
      items: [item('boxd:aa01', 'First Light', 2001)],
    });
    expect(response).toEqual({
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
          metadata: metadata(),
        },
      ],
      summary: { matched: 1, ambiguous: 0, year_mismatch: 0, unmatched: 0, error: 0 },
    });
    expect(calls.map((call) => call.url)).toEqual([
      `${TMDB_API_BASE}search/movie?query=First%20Light&include_adult=false&language=en-US&page=1&year=2001`,
      `${TMDB_API_BASE}movie/42?language=en-US&append_to_response=credits`,
    ]);
    for (const call of calls) {
      expect(call.init.method).toBe('GET');
      expect(call.init.body).toBeUndefined();
      expect(call.init.headers).toEqual({
        Authorization: `Bearer ${TOKEN}`,
        Accept: 'application/json',
      });
      expect(call.url).not.toContain(TOKEN);
      expect(call.url).not.toContain('api_key');
    }
    expect(matcher.resolveDetails).toHaveBeenCalledWith(
      JSON.stringify({ resolution: { status: 'matched', metadata: metadata() } }),
      42,
      'First Light',
      2001,
    );
  });

  it('retries search once without a year and treats a second retry decision as unmatched', async () => {
    const firstUrl = `${TMDB_API_BASE}search/movie?query=First%20Light&include_adult=false&language=en-US&page=1&year=2001`;
    const retryUrl = `${TMDB_API_BASE}search/movie?query=First%20Light&include_adult=false&language=en-US&page=1`;
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url === firstUrl) {
        return mockedResponse(
          200,
          JSON.stringify({ decision: { kind: 'retry_without_year', url: retryUrl } }),
        );
      }
      if (url === retryUrl) {
        return mockedResponse(
          200,
          JSON.stringify({ decision: { kind: 'retry_without_year', url: retryUrl } }),
        );
      }
      throw new Error(`unexpected url ${url}`);
    });
    const transport = new ByokMetadataTransport({ matcher: defaultMatcher(), fetchImpl });
    transport.setToken(TOKEN);
    const response = await transport.enrichItems({
      items: [item('boxd:aa01', 'First Light', 2001)],
    });
    expect(calls.map((call) => call.url)).toEqual([firstUrl, retryUrl]);
    expect(response.films[0]).toMatchObject({ status: 'unmatched', metadata: null });
    expect(response.summary.unmatched).toBe(1);
  });

  it('deduplicates identical lookups and emits progress per 25-item chunk with bounded concurrency', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const { fetchImpl, calls } = makeFetch(async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 2));
      inFlight -= 1;
      return mockedResponse(
        200,
        JSON.stringify({ decision: { kind: 'done', status: 'unmatched' } }),
      );
    });
    const transport = new ByokMetadataTransport({
      matcher: defaultMatcher(),
      fetchImpl,
      timeoutMs: 500,
    });
    transport.setToken(TOKEN);
    const items: MetadataCandidate[] = [item('boxd:k0', 'Film 0', 2000)];
    items.push(item('boxd:dup', 'Film 0', 2000));
    for (let i = 1; i < 60; i += 1) {
      items.push(item(`boxd:k${i}`, `Film ${i}`, 2000));
    }
    const progress: Array<{ processed: number; total: number }> = [];
    const response = await transport.enrichItems(
      { items },
      { onProgress: (value) => progress.push(value) },
    );
    expect(calls).toHaveLength(60);
    expect(maxInFlight).toBeLessThanOrEqual(4);
    expect(maxInFlight).toBeGreaterThan(1);
    expect(progress).toEqual([
      { processed: 25, total: 61 },
      { processed: 50, total: 61 },
      { processed: 61, total: 61 },
    ]);
    expect(response.films).toHaveLength(61);
    expect(response.films.filter((film) => film.status === 'unmatched')).toHaveLength(61);
    expect(response.summary.unmatched).toBe(61);
  });

  it('produces unmatched without a request for empty titles', async () => {
    const { fetchImpl, calls } = makeFetch(() => mockedResponse(200, '{}'));
    const transport = new ByokMetadataTransport({ matcher: defaultMatcher(), fetchImpl });
    transport.setToken(TOKEN);
    const response = await transport.enrichItems({ items: [item('k', '   ', null)] });
    expect(calls).toHaveLength(0);
    expect(response.films[0]).toMatchObject({ status: 'unmatched', metadata: null });
  });

  it('keeps details 4xx and timeout failures per-item and maps oversized bodies to per-item error', async () => {
    const oversized = 'x'.repeat(TMDB_MAX_RESPONSE_BYTES + 1);
    const matcher = defaultMatcher({
      resolveSearch: vi.fn(async () => detailsDecision(7)),
    });
    for (const status of [404, 400]) {
      const { fetchImpl } = makeFetch((url) =>
        url.includes('/search/movie')
          ? mockedResponse(200, JSON.stringify({ decision: detailsDecision(7) }))
          : mockedResponse(status, 'nope'),
      );
      const transport = new ByokMetadataTransport({ matcher, fetchImpl });
      transport.setToken(TOKEN);
      const response = await transport.enrichItems({ items: [item('k', 'First Light', 2001)] });
      expect(response.films[0]).toMatchObject({ status: 'error', metadata: null });
    }
    const oversizedDetails = makeFetch((url) =>
      url.includes('/search/movie')
        ? mockedResponse(200, JSON.stringify({ decision: detailsDecision(7) }))
        : mockedResponse(200, oversized),
    );
    const oversizedTransport = new ByokMetadataTransport({
      matcher,
      fetchImpl: oversizedDetails.fetchImpl,
    });
    oversizedTransport.setToken(TOKEN);
    const oversizedResponse = await oversizedTransport.enrichItems({
      items: [item('k', 'First Light', 2001)],
    });
    expect(oversizedResponse.films[0]).toMatchObject({ status: 'error', metadata: null });

    const hangingDetails = makeFetch((url, init) => {
      if (url.includes('/search/movie')) {
        return mockedResponse(200, JSON.stringify({ decision: detailsDecision(7) }));
      }
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true },
        );
      });
    });
    const timeoutTransport = new ByokMetadataTransport({
      matcher,
      fetchImpl: hangingDetails.fetchImpl,
      timeoutMs: 5,
    });
    timeoutTransport.setToken(TOKEN);
    const timeoutResponse = await timeoutTransport.enrichItems({
      items: [item('k', 'First Light', 2001)],
    });
    expect(timeoutResponse.films[0]).toMatchObject({ status: 'error', metadata: null });
  });

  it('maps fatal auth, rate-limit, timeout, server, and oversized search failures', async () => {
    const matcher = defaultMatcher();
    const cases: Array<{
      handler: (url: string, init: RequestInit) => Response | Promise<Response>;
      code: string;
      timeoutMs?: number;
    }> = [
      { handler: () => mockedResponse(401), code: 'METADATA_AUTH_FAILED' },
      {
        handler: () => mockedResponse(429, '', { 'retry-after': '3' }),
        code: 'RATE_LIMITED',
      },
      { handler: () => mockedResponse(503), code: 'METADATA_UNAVAILABLE' },
      {
        handler: () => {
          throw new TypeError('network');
        },
        code: 'METADATA_UNAVAILABLE',
      },
      {
        handler: () => mockedResponse(200, 'x'.repeat(TMDB_MAX_RESPONSE_BYTES + 1)),
        code: 'METADATA_UNAVAILABLE',
      },
      {
        handler: (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener(
              'abort',
              () => reject(new DOMException('Aborted', 'AbortError')),
              { once: true },
            );
          }),
        code: 'UPSTREAM_TIMEOUT',
        timeoutMs: 5,
      },
    ];
    for (const testCase of cases) {
      const { fetchImpl } = makeFetch(testCase.handler);
      const transport = new ByokMetadataTransport({
        matcher,
        fetchImpl,
        timeoutMs: testCase.timeoutMs ?? 4_000,
      });
      transport.setToken(TOKEN);
      let caught: unknown;
      try {
        await transport.enrichItems({ items: [item('k', 'First Light', 2001)] });
      } catch (error) {
        caught = error;
      }
      expect(caught, testCase.code).toBeInstanceOf(CoreError);
      expect((caught as CoreError).code, testCase.code).toBe(testCase.code);
      expect((caught as CoreError).message).not.toContain(TOKEN);
      expect((caught as CoreError).details.join(' ')).not.toContain(TOKEN);
    }
  });

  it('maps details 401/429/5xx to fatal errors matching API classification', async () => {
    const matcher = defaultMatcher({
      resolveSearch: vi.fn(async () => detailsDecision(9)),
    });
    for (const [status, code] of [
      [401, 'METADATA_AUTH_FAILED'],
      [429, 'RATE_LIMITED'],
      [500, 'METADATA_UNAVAILABLE'],
    ] as const) {
      const { fetchImpl } = makeFetch((url) =>
        url.includes('/search/movie')
          ? mockedResponse(200, JSON.stringify({ decision: detailsDecision(9) }))
          : mockedResponse(status),
      );
      const transport = new ByokMetadataTransport({ matcher, fetchImpl });
      transport.setToken(TOKEN);
      await expect(
        transport.enrichItems({ items: [item('k', 'First Light', 2001)] }),
      ).rejects.toMatchObject({ code });
    }
  });

  it('wraps malformed matcher JSON as fatal search errors and per-item details errors', async () => {
    const matcher = defaultMatcher({
      resolveSearch: vi.fn(async () => {
        throw new CoreError('INVALID_OPTIONS', 'bad json');
      }),
      resolveDetails: vi.fn(async () => {
        throw new CoreError('INVALID_OPTIONS', 'bad json');
      }),
    });
    const searchFetch = makeFetch(() => mockedResponse(200, 'not json'));
    const searchTransport = new ByokMetadataTransport({
      matcher,
      fetchImpl: searchFetch.fetchImpl,
    });
    searchTransport.setToken(TOKEN);
    await expect(
      searchTransport.enrichItems({ items: [item('k', 'First Light', 2001)] }),
    ).rejects.toMatchObject({ code: 'METADATA_UNAVAILABLE' });

    const detailsMatcher = defaultMatcher({
      resolveSearch: vi.fn(async () => detailsDecision(3)),
      resolveDetails: vi.fn(async () => {
        throw new CoreError('INVALID_OPTIONS', 'bad json');
      }),
    });
    const detailsFetch = makeFetch((url) =>
      url.includes('/search/movie')
        ? mockedResponse(200, JSON.stringify({ decision: detailsDecision(3) }))
        : mockedResponse(200, 'not json'),
    );
    const detailsTransport = new ByokMetadataTransport({
      matcher: detailsMatcher,
      fetchImpl: detailsFetch.fetchImpl,
    });
    detailsTransport.setToken(TOKEN);
    const response = await detailsTransport.enrichItems({
      items: [item('k', 'First Light', 2001)],
    });
    expect(response.films[0]).toMatchObject({ status: 'error', metadata: null });
  });

  it('blocks non-allowlisted URLs before any fetch', async () => {
    const { fetchImpl, calls } = makeFetch(() => mockedResponse(200, '{}'));
    const matcher = defaultMatcher({
      prepareLookup: vi.fn(async () => ({
        kind: 'search' as const,
        url: 'https://evil.example/3/search/movie?api_key=1',
      })),
    });
    const transport = new ByokMetadataTransport({ matcher, fetchImpl });
    transport.setToken(TOKEN);
    await expect(
      transport.enrichItems({ items: [item('k', 'First Light', 2001)] }),
    ).rejects.toMatchObject({ code: 'METADATA_UNAVAILABLE' });
    expect(calls).toHaveLength(0);
  });

  it('rejects non-allowlisted TMDb endpoint paths and query shapes before fetch', async () => {
    const badSearchUrls = [
      'https://api.themoviedb.org/3/search/movie?query=First%20Light&include_adult=false&language=en-US&page=1&api_key=1',
      'https://api.themoviedb.org/3/search/movie?query=First%20Light&include_adult=false&language=en-US&page=1&extra=1',
      'https://api.themoviedb.org/3/search/movie?query=First%20Light&include_adult=true&language=en-US&page=1',
      'https://api.themoviedb.org/3/search/movie?query=First%20Light&include_adult=false&language=fr&page=1',
      'https://api.themoviedb.org/3/search/movie?query=First%20Light&include_adult=false&language=en-US&page=2',
      'https://api.themoviedb.org/3/search/movie?query=First%20Light&include_adult=false&language=en-US&page=1&year=abcd',
      'https://api.themoviedb.org/3/search/movie?query=First%20Light&query=Second&include_adult=false&language=en-US&page=1',
      'https://api.themoviedb.org/3/search/tv?query=First%20Light&include_adult=false&language=en-US&page=1',
      'https://api.themoviedb.org/3/search/movie/../recommendations',
      'https://api.themoviedb.org/3/configuration?api_key=1',
      'https://api.themoviedb.org/3/movie/0?language=en-US&append_to_response=credits',
      'https://api.themoviedb.org/3/movie/abc?language=en-US&append_to_response=credits',
      'https://api.themoviedb.org/3/movie/42?language=en-US',
      'https://api.themoviedb.org/3/movie/42?language=en-US&append_to_response=credits&extra=1',
    ];
    for (const badUrl of badSearchUrls) {
      const { fetchImpl, calls } = makeFetch(() => mockedResponse(200, '{}'));
      const matcher = defaultMatcher({
        prepareLookup: vi.fn(async () => ({
          kind: 'search' as const,
          url: badUrl,
        })),
      });
      const transport = new ByokMetadataTransport({ matcher, fetchImpl });
      transport.setToken(TOKEN);
      await expect(
        transport.enrichItems({ items: [item('k', 'First Light', 2001)] }),
      ).rejects.toMatchObject({ code: 'METADATA_UNAVAILABLE' });
      expect(calls, badUrl).toHaveLength(0);
    }

    for (const badDetailsUrl of [
      'https://api.themoviedb.org/3/movie/42/recommendations?language=en-US&append_to_response=credits',
      'https://api.themoviedb.org/3/movie/42?language=fr&append_to_response=credits',
      'https://api.themoviedb.org/3/movie/42?language=en-US&append_to_response=credits&api_key=1',
    ]) {
      const { fetchImpl, calls } = makeFetch(() => mockedResponse(200, '{}'));
      const matcher = defaultMatcher({
        resolveSearch: vi.fn(
          async (): Promise<TmdbSearchDecision> => ({
            kind: 'details',
            tmdb_id: 42,
            details_url: badDetailsUrl,
            expected_year: 2001,
          }),
        ),
      });
      const transport = new ByokMetadataTransport({ matcher, fetchImpl });
      transport.setToken(TOKEN);
      await expect(
        transport.enrichItems({ items: [item('k', 'First Light', 2001)] }),
      ).rejects.toMatchObject({ code: 'METADATA_UNAVAILABLE' });
      expect(calls, badDetailsUrl).toHaveLength(1);
    }
  });

  it('aborts in-flight requests with CANCELLED and requires a token', async () => {
    const { fetchImpl } = makeFetch(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener(
            'abort',
            () => reject(new DOMException('Aborted', 'AbortError')),
            { once: true },
          );
        }),
    );
    const transport = new ByokMetadataTransport({ matcher: defaultMatcher(), fetchImpl });
    await expect(transport.enrichItems({ items: [item('k', 'A', 2000)] })).rejects.toMatchObject({
      code: 'METADATA_AUTH_FAILED',
    });
    transport.setToken(TOKEN);
    const controller = new AbortController();
    const pending = transport.enrichItems(
      { items: [item('k', 'A', 2000)] },
      { signal: controller.signal },
    );
    controller.abort();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });
});

describe('ByokMetadataTransport request observers', () => {
  it('notifies once per outbound request and exposes response status and headers without altering requests', async () => {
    const kinds: string[] = [];
    const responses: Array<{ kind: string; status: number; retry: string | null; limit: string | null; remaining: string | null }> = [];
    const { fetchImpl, calls } = makeFetch((url) => {
      if (url === TMDB_CONFIGURATION_URL) {
        return mockedResponse(200, '{}', {
          'retry-after': '3',
          'x-ratelimit-limit': '40',
          'x-ratelimit-remaining': '39',
        });
      }
      if (url.startsWith(`${TMDB_API_BASE}search/movie?`)) {
        if (url.includes('year=2001')) {
          return mockedResponse(
            200,
            JSON.stringify({
              decision: {
                kind: 'retry_without_year',
                url: `${TMDB_API_BASE}search/movie?query=First%20Light&include_adult=false&language=en-US&page=1`,
              },
            }),
          );
        }
        return mockedResponse(
          200,
          JSON.stringify({
            decision: {
              kind: 'details',
              tmdb_id: 42,
              details_url: `${TMDB_API_BASE}movie/42?language=en-US&append_to_response=credits`,
              expected_year: null,
            },
          }),
        );
      }
      return mockedResponse(
        200,
        JSON.stringify({ resolution: { status: 'matched', metadata: metadata() } }),
      );
    });
    const transport = new ByokMetadataTransport({
      matcher: defaultMatcher(),
      fetchImpl,
      onRequest: (kind) => kinds.push(kind),
      onResponse: (event) =>
        responses.push({
          kind: event.kind,
          status: event.status,
          retry: event.headers.get('retry-after'),
          limit: event.headers.get('x-ratelimit-limit'),
          remaining: event.headers.get('x-ratelimit-remaining'),
        }),
    });
    transport.setToken(TOKEN);
    await transport.validateToken();
    const result = await transport.enrichItems({ items: [item('boxd:aa01', 'First Light', 2001)] });
    expect(result.summary.matched).toBe(1);
    expect(calls).toHaveLength(4);
    expect(kinds).toEqual(['configuration', 'search', 'search', 'details']);
    expect(responses).toHaveLength(4);
    expect(responses[0]).toEqual({
      kind: 'configuration',
      status: 200,
      retry: '3',
      limit: '40',
      remaining: '39',
    });
    expect(responses[3]?.status).toBe(200);
    for (const call of calls) {
      expect(call.url).not.toContain(TOKEN);
      expect(JSON.stringify(call.init.headers)).not.toContain('observer');
    }
  });

  it('still counts an outbound attempt when the fetch rejects and ignores observer errors', async () => {
    const kinds: string[] = [];
    let throws = true;
    const transport = new ByokMetadataTransport({
      matcher: defaultMatcher(),
      fetchImpl: (async () => {
        if (throws) {
          throw new TypeError('offline');
        }
        return mockedResponse(200, '{}');
      }) as unknown as typeof fetch,
      onRequest: (kind) => {
        kinds.push(kind);
        throw new Error('observer failed');
      },
    });
    transport.setToken(TOKEN);
    await expect(transport.validateToken()).resolves.toEqual({
      state: 'transient',
      code: 'METADATA_UNAVAILABLE',
    });
    expect(kinds).toEqual(['configuration']);
    throws = false;
    await expect(transport.validateToken()).resolves.toEqual({ state: 'active' });
    expect(kinds).toEqual(['configuration', 'configuration']);
  });

  it('rejects a declared content-length over the 512 KiB cap before reading the body', async () => {
    const text = vi.fn(async () => '{}');
    const cancel = vi.fn(async () => undefined);
    const response = {
      status: 200,
      ok: true,
      headers: {
        get: (name: string) =>
          name.toLowerCase() === 'content-length'
            ? String(TMDB_MAX_RESPONSE_BYTES + 1)
            : null,
      },
      body: { cancel, getReader: vi.fn() },
      text,
    } as unknown as Response;
    const { fetchImpl } = makeFetch(() => response);
    const transport = new ByokMetadataTransport({ matcher: defaultMatcher(), fetchImpl });
    transport.setToken(TOKEN);
    await expect(transport.validateToken()).resolves.toEqual({
      state: 'transient',
      code: 'METADATA_UNAVAILABLE',
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(text).not.toHaveBeenCalled();
  });

  it('cancels a streamed body that crosses the 512 KiB cap without buffering it all', async () => {
    const chunk = new Uint8Array(64 * 1024).fill(0x20);
    let pulls = 0;
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(chunk);
        if (pulls > 20) {
          controller.close();
        }
      },
      cancel(reason) {
        cancel(reason);
      },
    });
    const text = vi.fn(async () => '{}');
    const response = {
      status: 200,
      ok: true,
      headers: { get: () => null },
      body: stream,
      text,
    } as unknown as Response;
    const { fetchImpl } = makeFetch(() => response);
    const transport = new ByokMetadataTransport({ matcher: defaultMatcher(), fetchImpl });
    transport.setToken(TOKEN);
    await expect(transport.validateToken()).resolves.toEqual({
      state: 'transient',
      code: 'METADATA_UNAVAILABLE',
    });
    expect(text).not.toHaveBeenCalled();
    // 512 KiB cap / 64 KiB chunks = 8 chunks, then the 9th crosses the cap.
    expect(pulls).toBeLessThanOrEqual(10);
  });

  it('reads an under-cap streamed body to completion', async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('{"ok":'));
        controller.enqueue(encoder.encode('true}'));
        controller.close();
      },
    });
    const response = {
      status: 200,
      ok: true,
      headers: { get: () => null },
      body: stream,
    } as unknown as Response;
    const { fetchImpl } = makeFetch(() => response);
    const transport = new ByokMetadataTransport({ matcher: defaultMatcher(), fetchImpl });
    transport.setToken(TOKEN);
    await expect(transport.validateToken()).resolves.toEqual({ state: 'active' });
  });
});
