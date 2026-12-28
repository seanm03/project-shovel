import { expect, type Page, type Route } from '@playwright/test';

export const FAKE_TMDB_TOKEN = 'test-read-access-token';
export const TMDB_API_ORIGIN = 'https://api.themoviedb.org';
export const TMDB_IMAGE_ORIGIN = 'https://image.tmdb.org';

export interface MockTmdbMetadata {
  runtime_minutes: number | null;
  genres: Array<{ id: number; name: string }>;
  director: string | null;
  tagline: string | null;
  overview: string | null;
  poster_path: string | null;
}

export type MockTmdbStatus = 'matched' | 'unmatched' | 'ambiguous' | 'year_mismatch' | 'error';

export interface MockTmdbFilm {
  key: string;
  title: string;
  year: number | null;
  tmdbId: number;
  status: MockTmdbStatus;
  metadata?: MockTmdbMetadata;
  searchWithoutYearOnly?: boolean;
}

export interface MockTmdbRequest {
  kind: 'configuration' | 'search' | 'details';
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
  params: Record<string, string>;
}

export interface FailureResponse {
  status: number;
  headers?: Record<string, string>;
}

export interface TmdbMockRuntimeOptions {
  films: MockTmdbFilm[];
  token: string;
  configurationStatus: number;
  configurationHeaders: Record<string, string>;
  searchFailures: Map<number, FailureResponse>;
  detailsFailures: Map<number, FailureResponse>;
  searchGates: Map<number, Promise<void>>;
  detailsGates: Map<number, Promise<void>>;
  posterBehavior: (url: string) => 'ok' | 'not-found' | 'abort';
}

export interface TmdbMock {
  requests: MockTmdbRequest[];
  violations: string[];
  options: TmdbMockRuntimeOptions;
  searchCalls: () => number;
  detailsCalls: () => number;
  expectClean: () => void;
}

const POSTER_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="30"><rect width="20" height="30" fill="#223344"/></svg>';

const SEARCH_PARAMS = new Set(['query', 'include_adult', 'language', 'page', 'year']);
const DETAILS_PARAMS = new Set(['language', 'append_to_response']);

// Mirrors Rust `char::is_whitespace` (includes U+0085, excludes U+FEFF).
const CORE_WS_CLASS =
  '\\t\\n\\v\\f\\r \\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const CORE_WS_RE = new RegExp(`[${CORE_WS_CLASS}]`, 'u');
const CORE_TRIM_RE = new RegExp(`^[${CORE_WS_CLASS}]+|[${CORE_WS_CLASS}]+$`, 'gu');
const TITLE_TRIM_RE = new RegExp(`^[\\uFEFF${CORE_WS_CLASS}]+|[\\uFEFF${CORE_WS_CLASS}]+$`, 'gu');

function normalizeTitleOnce(raw: string): string {
  const trimmed = raw.replace(TITLE_TRIM_RE, '').normalize('NFKC');
  let out = '';
  let pendingSpace = false;
  for (const ch of trimmed) {
    if (CORE_WS_RE.test(ch)) {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace && out !== '') {
      out += ' ';
    }
    pendingSpace = false;
    out += ch.toLowerCase();
  }
  return out;
}

function normalizeTitle(value: string): string {
  let current = normalizeTitleOnce(value);
  for (let pass = 0; pass < 16; pass += 1) {
    const next = normalizeTitleOnce(current);
    if (next === current) {
      return current;
    }
    current = next;
  }
  return current;
}

function metadataFor(film: MockTmdbFilm): MockTmdbMetadata {
  return (
    film.metadata ?? {
      runtime_minutes: null,
      genres: [],
      director: null,
      tagline: null,
      overview: null,
      poster_path: null,
    }
  );
}

function releaseDate(film: MockTmdbFilm): string {
  return `${film.year ?? 2000}-01-01`;
}

function searchResult(film: MockTmdbFilm, id: number, year: number | null) {
  return {
    id,
    title: film.title,
    original_title: film.title,
    release_date: year === null ? releaseDate(film) : `${year}-01-01`,
  };
}

export function defaultTmdbFilms(): MockTmdbFilm[] {
  return [
    {
      key: 'boxd:aa01',
      title: 'First Light',
      year: 2001,
      tmdbId: 101,
      status: 'matched',
      metadata: {
        runtime_minutes: 100,
        genres: [{ id: 28, name: 'Action' }],
        director: 'Jane Director',
        tagline: 'First tagline.',
        overview: 'First synopsis.',
        poster_path: '/first.jpg',
      },
    },
    {
      key: 'boxd:bb02',
      title: 'Second Wind',
      year: 2002,
      tmdbId: 102,
      status: 'matched',
      metadata: {
        runtime_minutes: 130,
        genres: [{ id: 18, name: 'Drama' }],
        director: 'Second Director',
        tagline: 'Second tagline.',
        overview: 'Second synopsis.',
        poster_path: '/second.jpg',
      },
    },
    {
      key: 'boxd:cc03',
      title: 'Third Coast',
      year: 2003,
      tmdbId: 103,
      status: 'matched',
      metadata: {
        runtime_minutes: 90,
        genres: [{ id: 28, name: 'Action' }],
        director: 'Third Director',
        tagline: 'Third tagline.',
        overview: 'Third synopsis.',
        poster_path: '/third.jpg',
      },
    },
    {
      key: 'boxd:dd04',
      title: 'Fourth Estate',
      year: 2004,
      tmdbId: 104,
      status: 'matched',
      metadata: {
        runtime_minutes: 110,
        genres: [{ id: 35, name: 'Comedy' }],
        director: 'Fourth Director',
        tagline: 'Fourth tagline.',
        overview: 'Fourth synopsis.',
        poster_path: '/fourth.jpg',
      },
    },
    {
      key: 'boxd:ee05',
      title: 'Fifth Element',
      year: 1997,
      tmdbId: 105,
      status: 'matched',
      metadata: {
        runtime_minutes: 126,
        genres: [{ id: 878, name: 'Science Fiction' }],
        director: 'Fifth Director',
        tagline: 'Fifth tagline.',
        overview: 'Fifth synopsis.',
        poster_path: '/fifth.jpg',
      },
    },
  ];
}

function buildSearchBody(
  films: MockTmdbFilm[],
  query: string,
  yearParam: number | null,
): { results: unknown[]; total_results: number } {
  const normalized = normalizeTitle(query);
  const film = films.find((candidate) => normalizeTitle(candidate.title) === normalized);
  if (!film) {
    return { results: [], total_results: 0 };
  }
  if (film.status === 'unmatched') {
    return { results: [], total_results: 0 };
  }
  if (film.searchWithoutYearOnly && yearParam !== null) {
    return { results: [], total_results: 0 };
  }
  if (film.status === 'ambiguous') {
    return {
      results: [
        searchResult(film, film.tmdbId, yearParam),
        searchResult(film, film.tmdbId + 1_000, yearParam),
      ],
      total_results: 2,
    };
  }
  if (film.status === 'year_mismatch') {
    const wrongYear = film.year === null ? 1900 : film.year + 1;
    return {
      results: [searchResult(film, film.tmdbId, wrongYear)],
      total_results: 1,
    };
  }
  return {
    results: [searchResult(film, film.tmdbId, yearParam === null ? film.year : yearParam)],
    total_results: 1,
  };
}

function buildDetailsBody(film: MockTmdbFilm) {
  const metadata = metadataFor(film);
  return {
    id: film.tmdbId,
    title: film.title,
    original_title: film.title,
    release_date: releaseDate(film),
    runtime: metadata.runtime_minutes ?? 0,
    genres: metadata.genres.map((genre) => ({ id: genre.id, name: genre.name })),
    tagline: metadata.tagline ?? '',
    overview: metadata.overview ?? '',
    poster_path: metadata.poster_path,
    credits: {
      crew: metadata.director
        ? [{ job: 'Director', department: 'Directing', name: metadata.director }]
        : [],
    },
  };
}

function corsHeaders(route: Route): Record<string, string> {
  const origin = route.request().headers()['origin'];
  return {
    'access-control-allow-origin': origin ?? '*',
    'access-control-expose-headers': 'retry-after, x-ratelimit-limit, x-ratelimit-remaining',
    vary: 'Origin',
  };
}

async function respondJson(
  route: Route,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
) {
  try {
    await route.fulfill({
      status,
      contentType: 'application/json',
      headers: { 'cache-control': 'no-store', ...corsHeaders(route), ...headers },
      body: JSON.stringify(body),
    });
  } catch {
    // The browser may have aborted the request (for example after Cancel).
  }
}

export async function createTmdbMock(
  page: Page,
  overrides: Partial<TmdbMockRuntimeOptions> = {},
): Promise<TmdbMock> {
  const requests: MockTmdbRequest[] = [];
  const violations: string[] = [];
  const options: TmdbMockRuntimeOptions = {
    films: defaultTmdbFilms(),
    token: FAKE_TMDB_TOKEN,
    configurationStatus: 200,
    configurationHeaders: {},
    searchFailures: new Map(),
    detailsFailures: new Map(),
    searchGates: new Map(),
    detailsGates: new Map(),
    posterBehavior: () => 'ok',
    ...overrides,
  };
  let searchCount = 0;
  let detailsCount = 0;

  const record = (request: MockTmdbRequest) => {
    requests.push(request);
    const expectedAuthorization = `Bearer ${options.token}`;
    if (request.method !== 'GET') {
      violations.push(`${request.url}: method ${request.method} is not GET`);
    }
    if (request.body !== '') {
      violations.push(`${request.url}: request body must be empty`);
    }
    if (request.headers.authorization !== expectedAuthorization) {
      violations.push(`${request.url}: missing expected Bearer authorization`);
    }
    if (request.headers.accept !== 'application/json') {
      violations.push(`${request.url}: Accept must be application/json`);
    }
    if (request.headers.cookie) {
      violations.push(`${request.url}: cookie header must not be sent`);
    }
    const parsed = new URL(request.url);
    if (parsed.origin !== TMDB_API_ORIGIN) {
      violations.push(`${request.url}: unexpected API origin`);
    }
    if (parsed.searchParams.has('api_key')) {
      violations.push(`${request.url}: api_key query parameter is forbidden`);
    }
    if (/boxd\.it|watchlist|Date%2CName|Date,Name/i.test(request.url)) {
      violations.push(`${request.url}: request URL contains watchlist/CSV content`);
    }
    if (request.kind === 'configuration') {
      if (parsed.search !== '') {
        violations.push(`${request.url}: configuration request must not have query parameters`);
      }
      return;
    }
    if (request.kind === 'search') {
      for (const key of parsed.searchParams.keys()) {
        if (!SEARCH_PARAMS.has(key)) {
          violations.push(`${request.url}: unexpected search query parameter ${key}`);
        }
      }
      if (parsed.searchParams.get('include_adult') !== 'false') {
        violations.push(`${request.url}: include_adult must be false`);
      }
      if (parsed.searchParams.get('language') !== 'en-US') {
        violations.push(`${request.url}: language must be en-US`);
      }
      if (parsed.searchParams.get('page') !== '1') {
        violations.push(`${request.url}: page must be 1`);
      }
      return;
    }
    for (const key of parsed.searchParams.keys()) {
      if (!DETAILS_PARAMS.has(key)) {
        violations.push(`${request.url}: unexpected details query parameter ${key}`);
      }
    }
    if (parsed.searchParams.get('language') !== 'en-US') {
      violations.push(`${request.url}: details language must be en-US`);
    }
    if (parsed.searchParams.get('append_to_response') !== 'credits') {
      violations.push(`${request.url}: details must append credits`);
    }
  };

  await page.route(`${TMDB_API_ORIGIN}/**`, async (route) => {
    const rawRequest = route.request();
    const url = rawRequest.url();
    const parsed = new URL(url);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawRequest.headers())) {
      headers[key.toLowerCase()] = value;
    }
    const body = rawRequest.postData() ?? '';
    if (rawRequest.method() === 'OPTIONS') {
      try {
        await route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': headers.origin ?? '*',
            'access-control-allow-methods': 'GET, OPTIONS',
            'access-control-allow-headers': 'Authorization, Accept',
            'access-control-max-age': '600',
            vary: 'Origin',
          },
        });
      } catch {
        // The browser may have aborted the preflight request.
      }
      return;
    }
    let kind: MockTmdbRequest['kind'];
    if (parsed.pathname === '/3/configuration') {
      kind = 'configuration';
      const request: MockTmdbRequest = {
        kind,
        url,
        method: rawRequest.method(),
        headers,
        body,
        params: Object.fromEntries(parsed.searchParams.entries()),
      };
      record(request);
      await respondJson(
        route,
        options.configurationStatus,
        {},
        options.configurationHeaders,
      );
      return;
    }
    if (parsed.pathname === '/3/search/movie') {
      kind = 'search';
      searchCount += 1;
      const callNumber = searchCount;
      const params = Object.fromEntries(parsed.searchParams.entries());
      const request: MockTmdbRequest = {
        kind,
        url,
        method: rawRequest.method(),
        headers,
        body,
        params,
      };
      record(request);
      const gate = options.searchGates.get(callNumber);
      if (gate) {
        await gate;
      }
      const failure = options.searchFailures.get(callNumber);
      if (failure) {
        await respondJson(route, failure.status, { status_message: 'mock failure' }, failure.headers);
        return;
      }
      const yearParam =
        params.year !== undefined && /^\d{4}$/.test(params.year) ? Number(params.year) : null;
      const payload = buildSearchBody(options.films, params.query ?? '', yearParam);
      await respondJson(route, 200, payload);
      return;
    }
    const detailsMatch = /^\/3\/movie\/(\d+)$/.exec(parsed.pathname);
    if (detailsMatch) {
      kind = 'details';
      detailsCount += 1;
      const callNumber = detailsCount;
      const id = Number(detailsMatch[1]);
      const request: MockTmdbRequest = {
        kind,
        url,
        method: rawRequest.method(),
        headers,
        body,
        params: Object.fromEntries(parsed.searchParams.entries()),
      };
      record(request);
      const gate = options.detailsGates.get(callNumber);
      if (gate) {
        await gate;
      }
      const failure = options.detailsFailures.get(callNumber);
      if (failure) {
        await respondJson(route, failure.status, { status_message: 'mock failure' }, failure.headers);
        return;
      }
      const film = options.films.find((candidate) => candidate.tmdbId === id);
      if (!film || film.status === 'error') {
        await respondJson(route, 404, { status_code: 34, status_message: 'not found' });
        return;
      }
      await respondJson(route, 200, buildDetailsBody(film));
      return;
    }
    violations.push(`${url}: unexpected TMDb endpoint`);
    await respondJson(route, 404, { status_message: 'unknown mock endpoint' });
  });

  await page.route(`${TMDB_IMAGE_ORIGIN}/**`, async (route) => {
    const url = route.request().url();
    const behavior = options.posterBehavior(url);
    if (behavior === 'abort') {
      await route.abort('failed');
      return;
    }
    if (behavior === 'not-found') {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing poster' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: POSTER_SVG,
    });
  });

  return {
    requests,
    violations,
    options,
    searchCalls: () => searchCount,
    detailsCalls: () => detailsCount,
    expectClean: () => {
      expect(violations, `TMDb request violations: ${violations.join('; ')}`).toEqual([]);
    },
  };
}
