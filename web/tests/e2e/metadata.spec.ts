import { expect, test, type Page } from '@playwright/test';
import {
  expectAxeClean,
  expectCspMeta,
  expectNetworkClean,
  expectNoCspViolations,
  expectNoErrorEcho,
  expectNoHorizontalOverflow,
  expectSingleStatusRegion,
  installCspMonitor,
  monitorNetwork,
} from '../helpers/a11y';
import { csvPayload, watchlistPayload } from '../helpers/fixtures';

const basePath = process.env.VITE_BASE_PATH || '/';
const TMDB_IMAGE_ORIGIN = 'https://image.tmdb.org';

interface MockFilm {
  key: string;
  title: string;
  year: number | null;
  uri: string | null;
}

interface MockMetadata {
  tmdb_id: number;
  runtime_minutes: number | null;
  genres: Array<{ id: number; name: string }>;
  director: string | null;
  tagline: string | null;
  overview: string | null;
  poster_url: string | null;
  poster_thumb_url: string | null;
}

type MatchStatus = 'matched' | 'unmatched' | 'ambiguous' | 'year_mismatch' | 'error';

interface EnrichRequestRecord {
  options: Record<string, unknown>;
  fieldOrder: string[];
  offset: number;
  attempt: number;
}

interface CountRecord {
  filters: Record<string, unknown> | undefined;
  metadataKeys: string[];
  fieldOrder: string[];
}

interface MockApiState {
  films: MockFilm[];
  metadata: Record<string, MockMetadata>;
  statusOverrides: Record<string, MatchStatus>;
  batchSize: number;
  maxFilms: number;
  requests: {
    capabilities: number;
    parse: number;
    count: CountRecord[];
    pick: CountRecord[];
    enrich: EnrichRequestRecord[];
  };
  enrichAttempts: number;
  enrichGate?: (offset: number, attempt: number) => Promise<void> | void;
  enrichError?: (offset: number, attempt: number) =>
    | { status: number; code: string; message: string; details?: string[] }
    | undefined;
  posterBehavior?: (url: string) => 'ok' | 'not-found' | 'abort';
}

function createState(overrides: Partial<MockApiState> = {}): MockApiState {
  return {
    films: [],
    metadata: {},
    statusOverrides: {},
    batchSize: 25,
    maxFilms: 250,
    requests: { capabilities: 0, parse: 0, count: [], pick: [], enrich: [] },
    enrichAttempts: 0,
    ...overrides,
  };
}

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"' && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === '') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') {
        index += 1;
      }
      row.push(field);
      field = '';
      if (!(row.length === 1 && row[0] === '')) {
        rows.push(row);
      }
      row = [];
    } else {
      field += char;
    }
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (!(row.length === 1 && row[0] === '')) {
      rows.push(row);
    }
  }
  return rows;
}

function movieKey(uri: string | null, title: string, year: number | null): string {
  if (uri) {
    try {
      const url = new URL(uri);
      const host = url.hostname.replace(/\.+$/, '').toLowerCase().replace(/^www\./, '');
      const segments = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean);
      if (host === 'boxd.it' && segments.length === 1) {
        return `boxd:${segments[0]}`;
      }
      if (host === 'letterboxd.com' && segments.length >= 2 && segments[0].toLowerCase() === 'film') {
        return `film:${segments[1].toLowerCase()}`;
      }
    } catch {
      // Fall back to the title/year key.
    }
  }
  const normalized = title.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  return year !== null && normalized ? `title:${normalized}|${year}` : '';
}

function filmsFromCsv(text: string): MockFilm[] {
  const rows = parseCsvRows(text.replace(/^\uFEFF/, ''));
  if (rows.length === 0) {
    return [];
  }
  const headers = rows[0].map((header) => header.trim().toLowerCase());
  const nameIdx = headers.indexOf('name');
  const yearIdx = headers.indexOf('year');
  const uriIdx = headers.indexOf('letterboxd uri');
  const films: MockFilm[] = [];
  for (const row of rows.slice(1)) {
    const title = (row[nameIdx] ?? '').trim();
    const yearRaw = (row[yearIdx] ?? '').trim();
    const uri = (row[uriIdx] ?? '').trim() || null;
    if (!title) {
      continue;
    }
    const year = /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : null;
    const key = movieKey(uri, title, year);
    if (!key || films.some((film) => film.key === key)) {
      continue;
    }
    films.push({ key, title, year, uri });
  }
  return films;
}

function parseMultipart(
  body: Buffer,
  contentType: string,
): {
  fieldOrder: string[];
  fields: Record<string, string>;
  files: Record<string, { filename: string; content: Buffer }>;
  parts: Array<{ name: string; value: string }>;
  fileParts: Array<{ name: string; filename: string; content: Buffer }>;
} {
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = (match?.[1] ?? match?.[2] ?? '').trim();
  const result = {
    fieldOrder: [] as string[],
    fields: {} as Record<string, string>,
    files: {} as Record<string, { filename: string; content: Buffer }>,
    parts: [] as Array<{ name: string; value: string }>,
    fileParts: [] as Array<{ name: string; filename: string; content: Buffer }>,
  };
  if (!boundary) {
    return result;
  }
  const delimiter = Buffer.from(`--${boundary}`);
  let start = body.indexOf(delimiter);
  while (start !== -1) {
    const after = start + delimiter.length;
    if (body.subarray(after, after + 2).toString() === '--') {
      break;
    }
    const next = body.indexOf(delimiter, after);
    if (next === -1) {
      break;
    }
    let part = body.subarray(after, next);
    if (part.subarray(0, 2).toString() === '\r\n') {
      part = part.subarray(2);
    }
    if (part.subarray(part.length - 2).toString() === '\r\n') {
      part = part.subarray(0, part.length - 2);
    }
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd >= 0) {
      const headers = part.subarray(0, headerEnd).toString('utf8');
      const content = part.subarray(headerEnd + 4);
      const name = /name="([^"]+)"/.exec(headers)?.[1];
      const filename = /filename="([^"]*)"/.exec(headers)?.[1];
      if (name) {
        result.fieldOrder.push(name);
        if (filename !== undefined) {
          result.files[name] = { filename, content };
          result.fileParts.push({ name, filename, content });
        } else {
          result.fields[name] = content.toString('utf8');
          result.parts.push({ name, value: content.toString('utf8') });
        }
      }
    }
    start = next;
  }
  return result;
}

function matchesMockFilters(
  film: MockFilm,
  filters: Record<string, unknown> | undefined,
  metadata: Record<string, MockMetadata>,
): boolean {
  if (!filters) {
    return true;
  }
  if (typeof filters.year_from === 'number' && (film.year === null || film.year < filters.year_from)) {
    return false;
  }
  if (typeof filters.year_to === 'number' && (film.year === null || film.year > filters.year_to)) {
    return false;
  }
  if (typeof filters.runtime_from === 'number' || typeof filters.runtime_to === 'number') {
    const runtime = metadata[film.key]?.runtime_minutes ?? null;
    if (runtime === null) {
      return false;
    }
    if (typeof filters.runtime_from === 'number' && runtime < filters.runtime_from) {
      return false;
    }
    if (typeof filters.runtime_to === 'number' && runtime > filters.runtime_to) {
      return false;
    }
  }
  if (Array.isArray(filters.genres) && filters.genres.length > 0) {
    const genres = metadata[film.key]?.genres ?? [];
    if (!genres.some((genre) => (filters.genres as number[]).includes(genre.id))) {
      return false;
    }
  }
  return true;
}

function enrichStatus(state: MockApiState, film: MockFilm): MatchStatus {
  const override = state.statusOverrides[film.key];
  if (override) {
    return override;
  }
  return state.metadata[film.key] ? 'matched' : 'unmatched';
}

function enrichFilm(state: MockApiState, film: MockFilm) {
  const status = enrichStatus(state, film);
  return {
    key: film.key,
    title: film.title,
    year: film.year,
    status,
    metadata: status === 'matched' ? (state.metadata[film.key] ?? null) : null,
  };
}

function summarize(films: Array<{ status: MatchStatus }>) {
  const summary = { matched: 0, ambiguous: 0, year_mismatch: 0, unmatched: 0, error: 0 };
  for (const film of films) {
    summary[film.status] += 1;
  }
  return summary;
}

async function respondJson(route: import('@playwright/test').Route, status: number, body: unknown) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    headers: { 'cache-control': 'no-store' },
    body: JSON.stringify(body),
  });
}

async function installMockApi(page: Page, state: MockApiState) {
  await page.addInitScript(() => {
    const target = window as unknown as { __SHOVEL_TEST_CORE_MODE__?: string };
    target.__SHOVEL_TEST_CORE_MODE__ = 'http';
  });
  await page.route(/^https:\/\/image\.tmdb\.org\//, async (route) => {
    const behavior = state.posterBehavior?.(route.request().url()) ?? 'ok';
    if (behavior === 'abort') {
      await route.abort('failed');
      return;
    }
    if (behavior === 'not-found') {
      await route.fulfill({
        status: 404,
        contentType: 'text/plain',
        body: 'missing poster',
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="30"></svg>',
    });
  });
  await page.route(/\/api\/v1\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const contentType = request.headers()['content-type'] ?? '';
    try {
      const body =
        request.method() === 'GET' ? Buffer.alloc(0) : (request.postDataBuffer() ?? Buffer.alloc(0));
      if (path === '/api/v1/capabilities') {
        state.requests.capabilities += 1;
        await respondJson(route, 200, {
          max_file_bytes: 2 * 1024 * 1024,
          max_files_random: 1,
          min_files_group: 2,
          max_files_group: 10,
          max_rows_per_file: 10000,
          max_total_rows_group: 50000,
          max_columns: 64,
          max_field_bytes: 4096,
          max_options_bytes: 16384,
          max_label_chars: 50,
          max_sample_count: 10,
          default_sample_count: 1,
          default_threshold: 2,
          max_display_filename_chars: 100,
          metadata: {
            enabled: true,
            max_films: state.maxFilms,
            batch_size: state.batchSize,
            concurrency: 4,
            upstream_timeout_seconds: 4,
          },
        });
        return;
      }
      const form = parseMultipart(body, contentType);
      const watchlist = form.files.watchlist;
      if (path === '/api/v1/watchlist/parse') {
        state.requests.parse += 1;
        state.films = filmsFromCsv(watchlist?.content.toString('utf8') ?? '');
        const years = state.films
          .map((film) => film.year)
          .filter((year): year is number => year !== null);
        await respondJson(route, 200, {
          row_count: state.films.length,
          valid_row_count: state.films.length,
          unique_film_count: state.films.length,
          duplicates_removed: 0,
          skipped_rows: 0,
          invalid_uri_rows: 0,
          missing_year_rows: state.films.filter((film) => film.year === null).length,
          year_min: years.length > 0 ? Math.min(...years) : null,
          year_max: years.length > 0 ? Math.max(...years) : null,
          requires_confirmation: false,
          filename_display: watchlist?.filename ?? 'watchlist.csv',
        });
        return;
      }
      if (path === '/api/v1/watchlist/count-eligible') {
        const options = form.fields.options ? JSON.parse(form.fields.options) : {};
        const metadata = form.fields.metadata ? JSON.parse(form.fields.metadata) : {};
        state.requests.count.push({
          filters: options.filters,
          metadataKeys: Object.keys(metadata),
          fieldOrder: form.fieldOrder,
        });
        const count = state.films.filter((film) =>
          matchesMockFilters(film, options.filters, metadata),
        ).length;
        await respondJson(route, 200, count);
        return;
      }
      if (path === '/api/v1/random-picker') {
        const options = form.fields.options ? JSON.parse(form.fields.options) : {};
        const metadata = form.fields.metadata ? JSON.parse(form.fields.metadata) : {};
        state.requests.pick.push({
          filters: options.filters,
          metadataKeys: Object.keys(metadata),
          fieldOrder: form.fieldOrder,
        });
        const eligible = state.films
          .filter((film) => matchesMockFilters(film, options.filters, metadata))
          .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        const sampleCount = Number(options.sample_count ?? 1);
        const results = eligible.slice(0, sampleCount).map((film) => {
          const entry = metadata[film.key] as MockMetadata | undefined;
          return {
            title: film.title,
            year: film.year,
            letterboxd_uri: film.uri,
            key: film.key,
            ...(entry ? { metadata: entry } : {}),
          };
        });
        const years = state.films
          .map((film) => film.year)
          .filter((year): year is number => year !== null);
        await respondJson(route, 200, {
          seed: '1',
          sample_count: sampleCount,
          eligible_count: eligible.length,
          watchlist: {
            row_count: state.films.length,
            valid_row_count: state.films.length,
            unique_film_count: state.films.length,
            duplicates_removed: 0,
            skipped_rows: 0,
            invalid_uri_rows: 0,
            missing_year_rows: 0,
            year_min: years.length > 0 ? Math.min(...years) : null,
            year_max: years.length > 0 ? Math.max(...years) : null,
            requires_confirmation: false,
            filename_display: watchlist?.filename ?? 'watchlist.csv',
          },
          results,
        });
        return;
      }
      if (path === '/api/v1/group-watchlist') {
        const participants: Array<{ label: string; films: MockFilm[] }> = [];
        let options: { threshold?: number } = {};
        for (const part of form.parts) {
          if (part.name === 'options') {
            options = JSON.parse(part.value) as { threshold?: number };
          } else if (part.name === 'label') {
            participants.push({ label: part.value, films: [] });
          }
        }
        const watchlistFiles = form.fileParts.filter((part) => part.name === 'watchlist');
        watchlistFiles.forEach((file, fileIndex) => {
          if (participants[fileIndex]) {
            participants[fileIndex].films = filmsFromCsv(file.content.toString('utf8'));
          }
        });
        const threshold = Math.max(2, Math.trunc(options.threshold ?? 2));
        const counts = new Map<string, { film: MockFilm; count: number; who: string[] }>();
        for (const participant of participants) {
          const seen = new Set<string>();
          for (const film of participant.films) {
            if (seen.has(film.key)) {
              continue;
            }
            seen.add(film.key);
            const entry = counts.get(film.key) ?? { film, count: 0, who: [] };
            entry.count += 1;
            entry.who.push(participant.label);
            counts.set(film.key, entry);
          }
        }
        const matches = [...counts.values()]
          .filter((entry) => entry.count >= threshold)
          .map((entry) => ({
            title: entry.film.title,
            year: entry.film.year,
            letterboxd_uri: entry.film.uri,
            key: entry.film.key,
            overlap_count: entry.count,
            participants: entry.who,
          }));
        const unique = new Set(participants.flatMap((p) => p.films.map((film) => film.key)));
        await respondJson(route, 200, {
          threshold,
          participant_count: participants.length,
          unique_film_count: unique.size,
          match_count: matches.length,
          participants: participants.map((participant, index) => {
            const years = participant.films
              .map((film) => film.year)
              .filter((year): year is number => year !== null);
            return {
              index,
              label: participant.label,
              row_count: participant.films.length,
              valid_row_count: participant.films.length,
              unique_film_count: participant.films.length,
              duplicates_removed: 0,
              skipped_rows: 0,
              invalid_uri_rows: 0,
              missing_year_rows: participant.films.filter((film) => film.year === null).length,
              year_min: years.length > 0 ? Math.min(...years) : null,
              year_max: years.length > 0 ? Math.max(...years) : null,
              requires_confirmation: false,
              filename_display: `watchlist-${participant.label}.csv`,
            };
          }),
          matches,
        });
        return;
      }
      if (path === '/api/v1/metadata/enrich') {
        const options = form.fields.options ? JSON.parse(form.fields.options) : {};
        state.enrichAttempts += 1;
        const attempt = state.enrichAttempts;
        const offset = typeof options.offset === 'number' ? options.offset : 0;
        state.requests.enrich.push({
          options,
          fieldOrder: form.fieldOrder,
          offset,
          attempt,
        });
        if (state.enrichGate) {
          await state.enrichGate(offset, attempt);
        }
        const injected = state.enrichError?.(offset, attempt);
        if (injected) {
          await respondJson(route, injected.status, {
            error: {
              code: injected.code,
              message: injected.message,
              details: injected.details ?? [],
            },
          });
          return;
        }
        if (Array.isArray(options.items)) {
          const items = options.items as Array<{ key: string; title: string; year: number | null }>;
          const films: MockFilm[] = items.map((item) => ({
            key: item.key,
            title: item.title,
            year: item.year ?? null,
            uri: null,
          }));
          if (films.length > state.maxFilms) {
            await respondJson(route, 422, {
              error: {
                code: 'METADATA_LIMIT_EXCEEDED',
                message: `Metadata enrichment is limited to ${state.maxFilms} candidate films; narrow the watchlist with CSV-native filters first.`,
                details: [`limit=${state.maxFilms}`, `candidates=${films.length}`],
              },
            });
            return;
          }
          const limit = Math.max(
            1,
            Math.min(
              typeof options.limit === 'number' ? options.limit : state.batchSize,
              state.batchSize,
            ),
          );
          const start = Math.max(0, offset);
          const end = Math.min(start + limit, films.length);
          const pageFilms =
            start >= films.length
              ? []
              : films.slice(start, end).map((film) => enrichFilm(state, film));
          await respondJson(route, 200, {
            total_candidates: films.length,
            offset: start,
            limit,
            next_offset: end < films.length ? end : null,
            max_films: state.maxFilms,
            films: pageFilms,
            summary: summarize(pageFilms),
          });
          return;
        }
        if (Array.isArray(options.keys)) {
          const keys: string[] = options.keys;
          if (keys.length < 1 || keys.length > 10) {
            await respondJson(route, 400, {
              error: { code: 'INVALID_OPTIONS', message: 'Invalid keys.', details: [] },
            });
            return;
          }
          const films = keys.map((key) => {
            const film = state.films.find((candidate) => candidate.key === key);
            if (!film) {
              return undefined;
            }
            return enrichFilm(state, film);
          });
          if (films.some((film) => film === undefined)) {
            await respondJson(route, 400, {
              error: {
                code: 'INVALID_OPTIONS',
                message: 'Keys must reference films in the uploaded watchlist.',
                details: [],
              },
            });
            return;
          }
          const enriched = films as ReturnType<typeof enrichFilm>[];
          await respondJson(route, 200, {
            total_candidates: enriched.length,
            offset: 0,
            limit: enriched.length,
            next_offset: null,
            max_films: state.maxFilms,
            films: enriched,
            summary: summarize(enriched),
          });
          return;
        }
        const filters = options.filters ?? {};
        if (
          'runtime_from' in filters ||
          'runtime_to' in filters ||
          'genres' in filters
        ) {
          await respondJson(route, 400, {
            error: {
              code: 'INVALID_OPTIONS',
              message: 'runtime and genre filters are applied after metadata lookup',
              details: [],
            },
          });
          return;
        }
        const candidates = state.films.filter((film) => matchesMockFilters(film, filters, {}));
        if (candidates.length > state.maxFilms) {
          await respondJson(route, 422, {
            error: {
              code: 'METADATA_LIMIT_EXCEEDED',
              message: `Metadata enrichment is limited to ${state.maxFilms} candidate films; narrow the watchlist with CSV-native filters first.`,
              details: [`limit=${state.maxFilms}`, `candidates=${candidates.length}`],
            },
          });
          return;
        }
        const limit = Math.max(
          1,
          Math.min(typeof options.limit === 'number' ? options.limit : state.batchSize, state.batchSize),
        );
        const start = Math.max(0, offset);
        const end = Math.min(start + limit, candidates.length);
        const pageFilms =
          start >= candidates.length
            ? []
            : candidates.slice(start, end).map((film) => enrichFilm(state, film));
        await respondJson(route, 200, {
          total_candidates: candidates.length,
          offset: start,
          limit,
          next_offset: end < candidates.length ? end : null,
          max_films: state.maxFilms,
          films: pageFilms,
          summary: summarize(pageFilms),
        });
        return;
      }
      await respondJson(route, 404, {
        error: { code: 'NOT_FOUND', message: 'The requested endpoint does not exist.', details: [] },
      });
    } catch (error) {
      try {
        await respondJson(route, 500, {
          error: { code: 'INTERNAL_ERROR', message: 'Mock failure.', details: [] },
        });
      } catch {
        // The browser may have aborted the request.
      }
      void error;
    }
  });
}

const defaultMetadata = (): Record<string, MockMetadata> => ({
  'boxd:aa01': {
    tmdb_id: 1,
    runtime_minutes: 100,
    genres: [{ id: 28, name: 'Action' }],
    director: 'Jane Director',
    tagline: 'First tagline.',
    overview: 'First synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/first.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/first.jpg',
  },
  'boxd:bb02': {
    tmdb_id: 2,
    runtime_minutes: 130,
    genres: [{ id: 18, name: 'Drama' }],
    director: 'Second Director',
    tagline: 'Second tagline.',
    overview: 'Second synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/second.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/second.jpg',
  },
  'boxd:cc03': {
    tmdb_id: 3,
    runtime_minutes: 90,
    genres: [{ id: 28, name: 'Action' }],
    director: null,
    tagline: '   ',
    overview: '   ',
    poster_url: null,
    poster_thumb_url: null,
  },
  'boxd:dd04': {
    tmdb_id: 4,
    runtime_minutes: 110,
    genres: [{ id: 35, name: 'Comedy' }],
    director: 'Fourth Director',
    tagline: 'Fourth tagline.',
    overview: 'Fourth synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/fourth.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/fourth.jpg',
  },
});

const groupMetadata = (): Record<string, MockMetadata> => ({
  'boxd:ccCC': {
    tmdb_id: 301,
    runtime_minutes: 105,
    genres: [{ id: 18, name: 'Drama' }],
    director: 'Charlie Director',
    tagline: 'Charlie tagline.',
    overview: 'Charlie synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/charlie.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/charlie.jpg',
  },
  'boxd:ddDD': {
    tmdb_id: 302,
    runtime_minutes: 110,
    genres: [{ id: 18, name: 'Drama' }],
    director: 'Delta Director',
    tagline: 'Delta tagline.',
    overview: 'Delta synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/delta.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/delta.jpg',
  },
  'boxd:bbBB': {
    tmdb_id: 303,
    runtime_minutes: 98,
    genres: [{ id: 35, name: 'Comedy' }],
    director: 'Bravo Director',
    tagline: 'Bravo tagline.',
    overview: 'Bravo synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/bravo.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/bravo.jpg',
  },
});

const GROUP_ALICE_CSV =
  'Date,Name,Year,Letterboxd URI\n' +
  '2024-01-01,Alpha Harbor,2001,https://boxd.it/aaAA\n' +
  '2024-01-02,Bravo Junction,2002,https://boxd.it/bbBB\n' +
  '2024-01-03,Charlie Meridian,2003,https://boxd.it/ccCC\n' +
  '2024-01-04,Delta Orchard,2004,https://boxd.it/ddDD\n' +
  '2024-01-06,Foxtrot Lantern,2006,https://boxd.it/ffFF\n';

const GROUP_BOB_CSV =
  'Date,Name,Year,Letterboxd URI\n' +
  '2024-01-02,Bravo Junction,2002,https://boxd.it/bbBB\n' +
  '2024-01-03,Charlie Meridian,2003,https://boxd.it/ccCC\n' +
  '2024-01-04,Delta Orchard,2004,https://boxd.it/ddDD\n' +
  '2024-01-05,Echo Summit,2005,https://boxd.it/eeEE\n' +
  '2024-01-06,Foxtrot Lantern,2006,https://boxd.it/ffFF\n';

const fakeCoreMode = (process.env.VITE_CORE_MODE ?? 'wasm').toLowerCase() === 'fake';

test.describe('Random picker default no-key metadata mode', () => {
  test('default no-key flow makes no TMDB network requests or result images', async ({
    page,
  }) => {
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await page.goto('random/');
    await expectCspMeta(page);
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await expect(page.locator('#metadata-results-opt-in')).toHaveCount(0);
    await expect(page.locator('#metadata-filter-opt-in')).toHaveCount(0);
    if (fakeCoreMode) {
      await expect(page.locator('#tmdb-key-panel')).toHaveCount(0);
      await expect(page.locator('#runtime-min')).toHaveCount(0);
      await expect(page.locator('#genres-trigger')).toHaveCount(0);
    } else {
      await expect(page.locator('#tmdb-key-panel')).toBeVisible();
      await expect(page.locator('#tmdb-key-input')).toHaveAttribute('type', 'password');
      await expect(page.locator('#tmdb-key-input')).toHaveAttribute('autocomplete', 'off');
      await expect(page.locator('#runtime-min')).toBeDisabled();
      await expect(page.locator('#genres-trigger')).toBeDisabled();
      await expect(page.locator('#metadata-results-prompt')).toContainText(
        'Add your TMDB token above',
      );
    }
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('.results img, .results svg')).toHaveCount(0);
    await expect(page.locator('.result-card .film-poster[data-poster-placeholder="true"]')).toHaveCount(1);
    const origin = new URL(page.url()).origin;
    expectNetworkClean(monitor, { origin, basePath });
    await expectNoCspViolations(page);
    await expectSingleStatusRegion(page);
    await expectNoErrorEcho(page);
  });
});

test.describe('Random picker automatic metadata flow (mocked same-origin HTTP API)', () => {
  test.skip(
    !fakeCoreMode,
    'Mocked metadata flows use the fake-build test seam; CI runs them in the fake-mode e2e step.',
  );

  test('Group server-mode metadata enriches matches and filters by runtime/genre without new requests', async ({
    page,
  }) => {
    const state = createState({ metadata: groupMetadata() });
    await installCspMonitor(page);
    await installMockApi(page, state);
    await page.goto('group/');
    await expectCspMeta(page);
    await page.setInputFiles('#group-multi-files', [
      csvPayload(GROUP_ALICE_CSV, 'watchlist-alice.csv'),
      csvPayload(GROUP_BOB_CSV, 'watchlist-bob.csv'),
    ]);
    await expect(page.locator('#compare-button')).toBeEnabled();
    await page.locator('#compare-button').click();
    await expect(page.locator('tbody tr')).toHaveCount(4);
    await expect(page.locator('#group-metadata-summary')).toContainText('Matched 3 of 4 matched films');
    await expect(page.locator('#group-metadata-summary')).toContainText('unmatched 1');
    await expect(page.locator('.ps-film-cell .result-card__director')).toHaveCount(3);
    await expect(page.locator('.results img.film-poster__image')).toHaveCount(3);
    const enrichRequestsAfterLoad = state.requests.enrich.length;
    expect(enrichRequestsAfterLoad).toBeGreaterThan(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#genres-trigger')).toBeEnabled();

    await page.locator('#filters-section summary').click();
    await expect(page.locator('#metadata-filter-disclosure')).toContainText('no new TMDb requests');
    await page.locator('#runtime-min').fill('100');
    await page.locator('#runtime-max').fill('120');
    await expect(page.locator('tbody tr')).toHaveCount(2);
    await expect(page.locator('tbody tr').nth(0)).toContainText('Charlie Meridian');
    await expect(page.locator('tbody tr').nth(1)).toContainText('Delta Orchard');
    await expect(page.locator('tbody tr').filter({ hasText: 'Foxtrot Lantern' })).toHaveCount(0);
    await expect(page.locator('#filter-match-count')).toContainText(
      '2 of 4 matched film(s) match your filters.',
    );
    await expect(page.getByRole('status')).toContainText(
      '2 of 4 matched film(s) match your filters.',
    );
    expect(state.requests.enrich).toHaveLength(enrichRequestsAfterLoad);

    await page.locator('#runtime-min').fill('');
    await page.locator('#runtime-max').fill('');
    await expect(page.locator('tbody tr')).toHaveCount(4);
    await page.locator('#genres-trigger').click();
    await page.locator('#genre-35').check();
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('tbody tr').first()).toContainText('Bravo Junction');
    await expect(page.locator('#filter-match-count')).toContainText(
      '1 of 4 matched film(s) match your filters.',
    );
    expect(state.requests.enrich).toHaveLength(enrichRequestsAfterLoad);

    await page.locator('#reset-filters-button').click();
    await expect(page.locator('tbody tr')).toHaveCount(4);
    await expect(page.locator('#runtime-min')).toHaveValue('');
    await expect(page.locator('#genre-35')).not.toBeChecked();
    await expect(page.locator('tbody tr').filter({ hasText: 'Foxtrot Lantern' })).toHaveCount(1);
    await expect(page.getByRole('status')).toContainText('Filters cleared.');
    expect(state.requests.enrich).toHaveLength(enrichRequestsAfterLoad);
    await expectSingleStatusRegion(page);
    await expectNoCspViolations(page);
    await expectAxeClean(page);
  });

  test('omits the synopsis and tagline for a film whose mocked metadata is blank', async ({
    page,
  }) => {
    const state = createState({ metadata: defaultMetadata() });
    await installCspMonitor(page);
    await installMockApi(page, state);
    await page.goto('random/');
    await expectCspMeta(page);
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#sample-count').fill('5');
    await page.locator('#pick-button').click();
    const cards = page.locator('.result-card');
    await expect(cards).toHaveCount(5);
    await expect(page.locator('.result-card__director')).toHaveCount(3);
    await expect(page.locator('.result-card__overview')).toHaveCount(3);
    await expect(page.locator('.result-card__tagline')).toHaveCount(3);
    const blankCard = cards.filter({ has: page.locator('h3', { hasText: 'Third Coast' }) });
    await expect(blankCard).toHaveCount(1);
    await expect(blankCard.locator('.result-card__overview')).toHaveCount(0);
    await expect(blankCard.locator('.result-card__tagline')).toHaveCount(0);
    await expect(blankCard.locator('.result-card__director')).toHaveCount(0);
    await expectNoCspViolations(page);
    await expectSingleStatusRegion(page);
  });

  test('results enrich automatically after a pick and load the mocked TMDB poster without CSP violations', async ({
    page,
  }) => {
    const state = createState({ metadata: defaultMetadata() });
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await installMockApi(page, state);
    await page.goto('random/');
    await expectCspMeta(page);
    const footer = page.locator('.site-footer');
    await expect(footer).toContainText('Files are processed by the application.');
    await expect(footer).toContainText('Random Movie Picker or Group Watchlist Picker');
    await expect(footer).toContainText('selected film titles and years are sent to TMDB');
    await expect(page.locator('.privacy-strip')).toContainText(
      'Files are sent to the configured API for processing.',
    );
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await expect(page.locator('#tmdb-key-panel')).toHaveCount(0);
    await expect(page.locator('#metadata-results-disclosure')).toContainText('through this site\'s API to TMDB');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expect(page.locator('.result-card__director')).toContainText('Directed by Jane Director');
    await expect(page.locator('.result-card__tagline')).toContainText('Tagline:');
    await expect(page.locator('.result-card__tagline')).toContainText('First tagline.');
    await expect(page.locator('.result-card__overview')).toContainText('Synopsis:');
    await expect(page.locator('.result-card__overview')).toContainText('First synopsis.');
    await expect(page.locator('.results script')).toHaveCount(0);
    await expect(page.locator('#result-heading-0')).toBeFocused();

    const enrich = state.requests.enrich[0];
    expect(enrich.fieldOrder).toEqual(['watchlist', 'options']);
    expect(enrich.options).toEqual({ keys: ['boxd:aa01'] });

    const poster = page.locator('.result-card img.film-poster__image');
    await expect(poster).toHaveCount(1);
    await expect(poster).toHaveAttribute('src', 'https://image.tmdb.org/t/p/w500/first.jpg');
    await expect(poster).toHaveAttribute('alt', '');
    await expect(poster).toHaveAttribute('loading', 'eager');
    await expect(poster).toHaveAttribute('decoding', 'async');
    await expect(poster).toHaveAttribute('referrerpolicy', 'no-referrer');
    await expect(page.locator('.result-card .film-poster--image')).toHaveAttribute(
      'data-poster-image',
      'true',
    );
    await expect(page.locator('.result-card .film-poster[data-poster-placeholder="true"]')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const image = document.querySelector<HTMLImageElement>(
            '.result-card img.film-poster__image',
          );
          return Boolean(image && image.complete && image.naturalWidth > 0);
        }),
      )
      .toBe(true);

    const origin = new URL(page.url()).origin;
    expectNetworkClean(monitor, { origin, allowOrigins: [TMDB_IMAGE_ORIGIN] });
    expect(monitor.requests).toContain('https://image.tmdb.org/t/p/w500/first.jpg');
    await expectNoCspViolations(page);
    await expectSingleStatusRegion(page);
    await expectAxeClean(page);
  });

  for (const mode of ['not-found', 'abort'] as const) {
    test(`poster image ${mode === 'not-found' ? '404' : 'aborted request'} falls back to the deterministic poster without CSP violations`, async ({
      page,
    }) => {
      const state = createState({ metadata: defaultMetadata(), posterBehavior: () => mode });
      await installCspMonitor(page);
      const monitor = monitorNetwork(page);
      await installMockApi(page, state);
      await page.goto('random/');
      await expectCspMeta(page);
      await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
      await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
      await expect(page.locator('#metadata-results-disclosure')).toBeVisible();
      await page.locator('#pick-button').click();
      await expect(page.locator('.result-card')).toHaveCount(1);
      await expect(
        page.locator('.result-card .film-poster[data-poster-placeholder="true"]'),
      ).toHaveCount(1);
      await expect(page.locator('.result-card img.film-poster__image')).toHaveCount(0);
      await expect(page.locator('.result-card__director')).toContainText('Directed by Jane Director');
      expect(monitor.requests).toContain('https://image.tmdb.org/t/p/w500/first.jpg');
      const origin = new URL(page.url()).origin;
      for (const url of monitor.requests) {
        if (url.startsWith('data:') || url.startsWith('blob:')) {
          continue;
        }
        const parsed = new URL(url);
        expect(
          parsed.origin === origin || parsed.origin === TMDB_IMAGE_ORIGIN,
          `unexpected request ${url}`,
        ).toBe(true);
      }
      await expectNoCspViolations(page);
      await expectSingleStatusRegion(page);
      await expectAxeClean(page);
    });
  }

  test('filter changes defer candidate enrichment until Pick, then show a match summary and apply runtime/genres filtering', async ({
    page,
  }) => {
    const state = createState({
      batchSize: 2,
      metadata: defaultMetadata(),
      statusOverrides: { 'boxd:dd04': 'year_mismatch', 'boxd:ee05': 'unmatched' },
    });
    await installCspMonitor(page);
    const monitor = monitorNetwork(page);
    await installMockApi(page, state);
    await page.goto('random/');
    await expectCspMeta(page);
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#filters-section summary').click();
    await expect(page.locator('#tmdb-key-panel')).toHaveCount(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#metadata-filter-disclosure')).toContainText('Nothing is stored or logged');
    expect(state.requests.enrich).toHaveLength(0);
    await page.locator('#runtime-min').fill('1');
    await page.waitForTimeout(300);
    await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
    expect(state.requests.enrich).toHaveLength(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(page.locator('#metadata-match-summary')).toContainText(/Matched 3 of 5 candidate films/);
    await expect(page.locator('#metadata-match-summary')).toContainText(/year mismatch\s+1/);
    await expect(page.locator('#metadata-match-summary')).toContainText(/unmatched\s+1/);
    await expect(page.locator('#metadata-match-summary')).toContainText(/errors\s+0/);
    const candidateEnrich = state.requests.enrich.filter(
      (request) => request.options.keys === undefined,
    );
    expect(candidateEnrich.map((request) => request.offset)).toEqual([0, 2, 4]);
    expect(candidateEnrich.every((request) => request.options.limit === 2)).toBe(true);
    expect(candidateEnrich[0].fieldOrder).toEqual(['watchlist', 'options']);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('.result-card')).toHaveCount(1);

    const genresTrigger = page.locator('#genres-trigger');
    await expect(genresTrigger).toContainText('All genres');
    await expect(genresTrigger).toHaveAttribute('aria-expanded', 'false');
    await genresTrigger.click();
    await expect(genresTrigger).toHaveAttribute('aria-expanded', 'true');
    await expect(genresTrigger).toHaveAttribute('aria-controls', 'genres-panel');
    const genreLabels = page.locator('#genres-panel label span');
    await expect(genreLabels).toHaveCount(19);
    await expect(genreLabels.first()).toHaveText('Action');
    await expect(genreLabels.last()).toHaveText('Western');
    await page.locator('#genre-28').check();
    await expect(genresTrigger).toContainText('1 genre selected');
    await page.locator('#genre-28').focus();
    await page.keyboard.press('Escape');
    await expect(genresTrigger).toHaveAttribute('aria-expanded', 'false');
    await expect(genresTrigger).toBeFocused();
    await genresTrigger.click();

    await page.locator('#runtime-min').fill('95');
    await page.locator('#runtime-max').fill('120');
    await expect(page.locator('#filter-match-count')).toContainText('1 of 5 film(s) match your filters.');
    const lastCount = state.requests.count[state.requests.count.length - 1];
    expect(lastCount.fieldOrder).toEqual(['watchlist', 'options', 'metadata']);
    expect(lastCount.filters).toEqual({
      year_from: 1997,
      year_to: 2004,
      runtime_from: 95,
      runtime_to: 120,
      genres: [28],
    });
    expect(lastCount.metadataKeys).toEqual(['boxd:aa01', 'boxd:bb02', 'boxd:cc03']);
    await expectSingleStatusRegion(page);

    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#result-heading-0')).toContainText('First Light');
    await expect(page.locator('.result-card__director')).toContainText('Jane Director');
    const lastPick = state.requests.pick[state.requests.pick.length - 1];
    expect(lastPick.fieldOrder).toEqual(['watchlist', 'options', 'metadata']);
    expect(lastPick.filters).toEqual({
      year_from: 1997,
      year_to: 2004,
      runtime_from: 95,
      runtime_to: 120,
      genres: [28],
    });

    const poster = page.locator('.result-card img.film-poster__image');
    await expect(poster).toHaveCount(1);
    await expect(poster).toHaveAttribute('src', 'https://image.tmdb.org/t/p/w500/first.jpg');
    const origin = new URL(page.url()).origin;
    expectNetworkClean(monitor, { origin, allowOrigins: [TMDB_IMAGE_ORIGIN] });

    await expectAxeClean(page);
    await expectNoErrorEcho(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await expectNoHorizontalOverflow(page);
    await expectAxeClean(page);
    await expectNoCspViolations(page);
  });

  test('cancel shows retry and resumes from the next offset', async ({ page }) => {
    const gate: { release: (() => void) | null } = { release: null };
    const state = createState({ batchSize: 2, metadata: defaultMetadata() });
    const gatePromise = new Promise<void>((resolve) => {
      gate.release = resolve;
    });
    let held = false;
    state.enrichGate = async (offset) => {
      if (offset === 2 && !held) {
        held = true;
        await gatePromise;
      }
    };
    await installMockApi(page, state);
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#filters-section summary').click();
    await page.locator('#runtime-min').fill('1');
    await page.waitForTimeout(300);
    expect(state.requests.enrich).toHaveLength(0);
    await page.locator('#pick-button').click();
    await expect(page.locator('#metadata-enrich-progress')).toContainText('2 of 5');
    await page.locator('#metadata-enrich-cancel').click();
    await expect(page.locator('#metadata-enrich-notice')).toContainText(/cancelled|could not/i);
    await expect(page.locator('#metadata-enrich-retry')).toBeVisible();
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
    gate.release?.();
    await page.locator('#metadata-enrich-retry').click();
    await expect(page.locator('#metadata-match-summary')).toContainText(/Matched 4 of 5 candidate films/);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    const offsets = state.requests.enrich.map((request) => request.offset);
    expect(offsets[0]).toBe(0);
    expect(offsets[1]).toBe(2);
    expect(offsets.filter((offset) => offset === 2).length).toBeGreaterThanOrEqual(2);
    expect(offsets[offsets.length - 1]).toBe(4);
  });

  test('422 limit guidance keeps filters editable and completes after narrowing by year and picking again', async ({
    page,
  }) => {
    const state = createState({ batchSize: 25, maxFilms: 2, metadata: defaultMetadata() });
    await installMockApi(page, state);
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await page.locator('#filters-section summary').click();
    await page.locator('#runtime-min').fill('1');
    await page.waitForTimeout(300);
    await expect(page.locator('#metadata-enrich-notice')).toHaveCount(0);
    expect(state.requests.enrich).toHaveLength(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await page.locator('#pick-button').click();
    const notice = page.locator('#metadata-enrich-notice');
    await expect(notice).toContainText('limited to 2 candidate films');
    await expect(notice).toContainText('Narrow your filters');
    await expect(notice).toContainText('5 match your filters');
    await expect(page.locator('#genres-trigger')).toBeEnabled();
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#runtime-min')).toHaveValue('1');
    await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
    await expect(page.locator('.result-card')).toHaveCount(0);

    await page.locator('#year-from').fill('2003');
    await page.locator('#year-to').fill('2004');
    await expect(notice).toHaveCount(0);
    await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#runtime-min')).toHaveValue('1');
    await page.locator('#pick-button').click();
    await expect(page.locator('#metadata-match-summary')).toContainText(/Matched 2 of 2 candidate films/);
    await expect(notice).toHaveCount(0);
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#runtime-min')).toHaveValue('1');

    // Selections stay visible and editable; a new Pick re-applies the limit notice.
    await page.locator('#runtime-min').fill('90');
    await page.locator('#runtime-max').fill('100');
    await page.locator('#genres-trigger').click();
    await page.locator('#genre-28').check();
    await expect(page.locator('#runtime-min')).toHaveValue('90');
    await page.locator('#year-from').fill('2001');
    await page.locator('#year-to').fill('2005');
    await expect(notice).toHaveCount(0);
    await expect(page.locator('#metadata-match-summary')).toHaveCount(0);
    await expect(page.locator('#runtime-min')).toHaveValue('90');
    await expect(page.locator('#runtime-max')).toHaveValue('100');
    await expect(page.locator('#genre-28')).toBeChecked();
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#genres-trigger')).toBeEnabled();
    await page.locator('#pick-button').click();
    await expect(notice).toContainText('limited to 2 candidate films');
    await expect(page.locator('#runtime-min')).toHaveValue('90');
    await expect(page.locator('#runtime-max')).toHaveValue('100');
    await expect(page.locator('#genre-28')).toBeChecked();
    await expect(page.locator('#runtime-min')).toBeEnabled();
    await expect(page.locator('#genres-trigger')).toBeEnabled();
    await expect(page.locator('.error-summary')).toHaveCount(0);
    await expectNoErrorEcho(page);
  });

  test('metadata text is rendered literally and does not inject markup', async ({ page }) => {
    const csv =
      'Date,Name,Year,Letterboxd URI\n' +
      '2024-01-01,"<script>window.__xss=1</script>",2000,https://boxd.it/xs01\n' +
      '2024-01-02,"<img src=x onerror=alert(1)>",2001,https://boxd.it/xs02\n';
    const state = createState({
      metadata: {
        'boxd:xs01': {
          tmdb_id: 11,
          runtime_minutes: 100,
          genres: [{ id: 28, name: 'Action' }],
          director: '<svg onload=alert(1)>',
          tagline: '<img src=x onerror=alert(1)>',
          overview: '<img src=y onerror=alert(2)>',
          poster_url: null,
          poster_thumb_url: null,
        },
        'boxd:xs02': {
          tmdb_id: 12,
          runtime_minutes: 100,
          genres: [{ id: 28, name: 'Action' }],
          director: 'Safe Director',
          tagline: 'Safe Tagline',
          overview: 'Safe Synopsis',
          poster_url: null,
          poster_thumb_url: null,
        },
      },
    });
    await installMockApi(page, state);
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', csvPayload(csv));
    await expect(page.locator('.stats-summary')).toContainText('Found 2 film(s)');
    await expect(page.locator('#metadata-results-disclosure')).toBeVisible();
    await page.locator('#sample-count').fill('2');
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(2);
    await expect(page.locator('.results').getByText('<script>window.__xss=1</script>').first()).toBeVisible();
    await expect(page.locator('.results').getByText('<img src=x onerror=alert(1)>').first()).toBeVisible();
    await expect(page.locator('.results').getByText('<svg onload=alert(1)>')).toBeVisible();
    await expect(page.locator('.result-card__overview')).toHaveCount(2);
    await expect(
      page.locator('.result-card__overview').filter({ hasText: '<img src=y onerror=alert(2)>' }),
    ).toBeVisible();
    await expect(
      page.locator('.result-card__overview').filter({ hasText: 'Safe Synopsis' }),
    ).toBeVisible();
    await expect(page.locator('.results script')).toHaveCount(0);
    await expect(page.locator('.results img')).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __xss?: unknown }).__xss)).toBeUndefined();
  });

  test('results metadata failure shows one non-blocking notice with retry and keeps export usable', async ({
    page,
  }) => {
    const state = createState({ metadata: defaultMetadata() });
    state.enrichError = (_offset, attempt) =>
      attempt === 1
        ? { status: 503, code: 'METADATA_UNAVAILABLE', message: 'Metadata service is unavailable.' }
        : undefined;
    await installMockApi(page, state);
    await page.goto('random/');
    await page.setInputFiles('#random-watchlist-file', watchlistPayload('valid_small.csv'));
    await expect(page.locator('.stats-summary')).toContainText('Found 5 film(s)');
    await expect(page.locator('#metadata-results-disclosure')).toBeVisible();
    await page.locator('#pick-button').click();
    await expect(page.locator('.result-card')).toHaveCount(1);
    await expect(page.locator('#results-metadata-notice')).toContainText('Retry');
    await expect(page.locator('#results-metadata-notice')).toBeVisible();
    await expect(page.locator('.error-summary')).toHaveCount(0);
    await expect(page.locator('#result-heading-0')).toBeFocused();
    await expect(page.locator('.results img')).toHaveCount(0);
    await expect(page.locator('#export-random-csv')).toBeVisible();
    await page.locator('#results-metadata-retry').click();
    await expect(page.locator('#results-metadata-notice')).toHaveCount(0);
    await expect(page.locator('.result-card__director')).toContainText('Directed by Jane Director');
  });
});
