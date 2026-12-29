/**
 * Deterministic fake core used for local development and tests only.
 * It mirrors the Rust core contract closely enough to exercise UI flows
 * without compiling Rust; production builds use the WASM adapter.
 */
import {
  BYOK_METADATA_MAX_CANDIDATES,
  CoreError,
  DEFAULT_THRESHOLD,
  MAX_COLUMNS,
  MAX_DISPLAY_FILENAME_CHARS,
  MAX_FIELD_BYTES,
  MAX_FILES_GROUP,
  MAX_FILE_BYTES,
  MAX_LABEL_CHARS,
  MAX_OPTIONS_BYTES,
  MAX_ROWS_PER_FILE,
  MAX_SAMPLE_COUNT,
  MAX_TOTAL_ROWS_GROUP,
  METADATA_BATCH_SIZE,
  METADATA_CONCURRENCY,
  METADATA_MAX_CANDIDATES,
  METADATA_UPSTREAM_TIMEOUT_SECONDS,
  MIN_FILES_GROUP,
  asciiLower,
  emptyMetadataSummary,
  throwIfAborted,
  unicodeLower,
  type Capabilities,
  type CoreClient,
  type FilmMetadata,
  type Filters,
  type GroupMatch,
  type GroupRequestOptions,
  type GroupWatchlistOutput,
  type MetadataCandidate,
  type MetadataCandidateList,
  type MetadataCapabilities,
  type MetadataEnrichFilm,
  type MetadataEnrichItemsRequest,
  type MetadataEnrichRequest,
  type MetadataEnrichResponse,
  type MetadataEnrichSummary,
  type MetadataMap,
  type MetadataMatchStatus,
  type ParsedWatchlistSummary,
  type ParticipantFileInput,
  type ParticipantStats,
  type RandomPickerOutput,
  type RandomRequestOptions,
  type ResultFilm,
  type TmdbMatcher,
  type WatchlistFileInput,
} from './client';
import { utf8ByteLength } from './metadata-json';
import { isCanonicalGenreId } from '../metadata/genres';

const KNOWN_WRONG_COLUMNS = new Set([
  'rating',
  'rewatch',
  'rewatched',
  'tags',
  'watched date',
  'review',
  'content',
  'comment',
  'position',
  'also known as',
  'tmdb id',
  'imdb id',
]);

type Namespace = 'boxd' | 'film';

interface FakeFilm {
  title: string;
  year: number | null;
  letterboxd_uri: string | null;
  key: string;
  fallback: string | null;
  namespace: Namespace | null;
  normalizedTitle: string;
}

interface ParsedFake {
  films: FakeFilm[];
  stats: ParsedWatchlistSummary;
}

function basename(hint: string): string {
  const parts = hint.trim().replace(/\\/g, '/').split('/');
  return (parts[parts.length - 1] ?? '').trim();
}

function capName(name: string): string {
  return Array.from(name).slice(0, MAX_DISPLAY_FILENAME_CHARS).join('');
}

function knownWrongFilename(hint: string): string | null {
  const normalized = asciiLower(hint.trim().replace(/\\/g, '/'));
  if (normalized.startsWith('deleted/') || normalized.includes('/deleted/')) {
    return 'deleted/*.csv';
  }
  if (normalized.startsWith('orphaned/') || normalized.includes('/orphaned/')) {
    return 'orphaned/*.csv';
  }
  const base = normalized.split('/').pop() ?? '';
  switch (base) {
    case 'watched.csv':
    case 'ratings.csv':
    case 'diary.csv':
    case 'reviews.csv':
    case 'comments.csv':
    case 'profile.csv':
      return base;
    case 'films.csv':
      return normalized.endsWith('likes/films.csv') ? 'likes/films.csv' : null;
    case 'lists.csv':
      return normalized.endsWith('likes/lists.csv') ? 'likes/lists.csv' : null;
    default:
      return null;
  }
}

function normalizeTitle(title: string): string {
  return unicodeLower(
    title
      .normalize('NFKC')
      .replace(/[\s\uFEFF]+/gu, ' ')
      .trim(),
  );
}

function fallbackKey(title: string, year: number | null): string | null {
  if (year === null || !Number.isInteger(year)) {
    return null;
  }
  const normalized = normalizeTitle(title);
  return normalized ? `title:${normalized}|${year}` : null;
}

function parseUriKey(raw: string): { namespace: Namespace; key: string } | null {
  const cleaned = raw.trim().replace(/^\uFEFF/, '').trim();
  if (!cleaned) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(cleaned);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }
  if (url.port || url.username || url.password) {
    return null;
  }
  let host = asciiLower(url.hostname).replace(/\.$/, '');
  if (host.startsWith('www.')) {
    host = host.slice(4);
  }
  const segments = url.pathname
    .replace(/\/+$/, '')
    .split('/')
    .filter((segment) => segment.length > 0);
  if (host === 'boxd.it') {
    if (segments.length !== 1 || !/^[A-Za-z0-9]+$/.test(segments[0])) {
      return null;
    }
    return { namespace: 'boxd', key: `boxd:${segments[0]}` };
  }
  if (host === 'letterboxd.com') {
    if (segments.length < 2 || asciiLower(segments[0]) !== 'film' || !segments[1]) {
      return null;
    }
    return { namespace: 'film', key: `film:${unicodeLower(segments[1])}` };
  }
  return null;
}

function isStrictUri(raw: string): boolean {
  const cleaned = raw.trim();
  let url: URL;
  try {
    url = new URL(cleaned);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password) {
    return false;
  }
  const host = asciiLower(url.hostname).replace(/\.$/, '');
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  if (host === 'boxd.it') {
    return segments.length === 1 && /^[A-Za-z0-9]+$/.test(segments[0]);
  }
  if (host === 'letterboxd.com' || host === 'www.letterboxd.com') {
    return segments.length >= 2 && asciiLower(segments[0]) === 'film' && segments[1].length > 0;
  }
  return false;
}

function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        inQuotes = false;
        index += 1;
        continue;
      }
      field += char;
      index += 1;
      continue;
    }
    if (char === '"' && field === '') {
      inQuotes = true;
      index += 1;
      continue;
    }
    if (char === ',') {
      row.push(field);
      field = '';
      index += 1;
      continue;
    }
    if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') {
        index += 1;
      }
      row.push(field);
      field = '';
      if (!(row.length === 1 && row[0] === '')) {
        rows.push(row);
      }
      row = [];
      index += 1;
      continue;
    }
    field += char;
    index += 1;
  }
  if (inQuotes) {
    throw new CoreError('MALFORMED_CSV', 'A quoted field is not closed.');
  }
  if (field !== '' || row.length > 0) {
    row.push(field);
    if (!(row.length === 1 && row[0] === '')) {
      rows.push(row);
    }
  }
  return rows;
}

function isStrictDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  if (month < 1 || month > 12 || day < 1) {
    return false;
  }
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDay = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= maxDay;
}

function parseWatchlistSync(filename: string, bytes: Uint8Array): ParsedFake {
  const base = basename(filename);
  const baseLower = asciiLower(base);
  const filename_display = capName(base);

  const wrong = knownWrongFilename(filename);
  if (wrong) {
    throw new CoreError(
      'WRONG_EXPORT_TYPE',
      `This file is ${wrong}, not watchlist.csv. Upload watchlist.csv from your Letterboxd export.`,
    );
  }
  if (!baseLower.endsWith('.csv')) {
    throw new CoreError('WRONG_EXPORT_TYPE', 'Only .csv watchlist exports are accepted.');
  }
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new CoreError('FILE_TOO_LARGE', `The file exceeds the ${MAX_FILE_BYTES}-byte limit.`);
  }

  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new CoreError(
      'INVALID_UTF8',
      'The file is not valid UTF-8. Re-export it from Letterboxd without editing it.',
    );
  }
  text = text.replace(/^\uFEFF/, '');
  if (text.trim() === '') {
    throw new CoreError('EMPTY_WATCHLIST', 'The file is empty or contains only whitespace.');
  }

  const rows = parseCsvText(text);
  if (rows.length === 0) {
    throw new CoreError('EMPTY_WATCHLIST', 'The file is empty or contains only whitespace.');
  }
  const headerRow = rows[0];
  if (headerRow.length > MAX_COLUMNS) {
    throw new CoreError('MALFORMED_CSV', 'Too many columns.');
  }
  if (headerRow.some((field) => new TextEncoder().encode(field).byteLength > MAX_FIELD_BYTES)) {
    throw new CoreError('FIELD_TOO_LONG', `A field exceeds the ${MAX_FIELD_BYTES}-byte limit.`);
  }
  const headers = headerRow.map((value) =>
    unicodeLower(value.trim().replace(/^\uFEFF/, '').trim()),
  );
  if (headers.some((name) => name === '')) {
    throw new CoreError('INVALID_HEADER', 'Header contains an empty column name.');
  }
  if (new Set(headers).size !== headers.length) {
    throw new CoreError('INVALID_HEADER', 'Header contains a duplicate column name.');
  }
  if (headers.some((name) => KNOWN_WRONG_COLUMNS.has(name))) {
    throw new CoreError(
      'WRONG_EXPORT_TYPE',
      'This file has columns from a different export (such as ratings, diary, reviews, or comments), not watchlist.csv.',
    );
  }
  const nameIdx = headers.indexOf('name');
  const yearIdx = headers.indexOf('year');
  const uriIdx = headers.indexOf('letterboxd uri');
  const dateIdx = headers.indexOf('date');
  const missing: string[] = [];
  if (nameIdx < 0) missing.push('Name');
  if (yearIdx < 0) missing.push('Year');
  if (uriIdx < 0) missing.push('Letterboxd URI');
  if (missing.length > 0) {
    const joined = missing.join(', ');
    throw new CoreError('MISSING_COLUMNS', `Watchlist is missing required columns: ${joined}.`, missing);
  }

  const films: FakeFilm[] = [];
  const indexByKey = new Map<string, number>();
  const stats: ParsedWatchlistSummary = {
    row_count: 0,
    valid_row_count: 0,
    unique_film_count: 0,
    duplicates_removed: 0,
    skipped_rows: 0,
    invalid_uri_rows: 0,
    missing_year_rows: 0,
    year_min: null,
    year_max: null,
    requires_confirmation: false,
    filename_display,
  };
  let strictRowOk = true;

  for (let rowIndex = 1; rowIndex < rows.length; rowIndex += 1) {
    const record = rows[rowIndex];
    stats.row_count += 1;
    if (stats.row_count > MAX_ROWS_PER_FILE) {
      throw new CoreError('TOO_MANY_ROWS', `The file exceeds the ${MAX_ROWS_PER_FILE}-row limit.`);
    }
    if (record.length !== headers.length) {
      throw new CoreError('MALFORMED_CSV', 'A row has the wrong number of columns.');
    }
    if (record.some((field) => new TextEncoder().encode(field).byteLength > MAX_FIELD_BYTES)) {
      throw new CoreError('FIELD_TOO_LONG', `A field exceeds the ${MAX_FIELD_BYTES}-byte limit.`);
    }
    const name = record[nameIdx].trim();
    const yearRaw = record[yearIdx].trim();
    const uriRaw = record[uriIdx].trim();
    const dateRaw = dateIdx >= 0 ? record[dateIdx].trim() : '';

    const year = /^\d{4}$/.test(yearRaw) ? Number(yearRaw) : null;
    if (year === null) {
      stats.missing_year_rows += 1;
    }
    if (name === '') {
      stats.skipped_rows += 1;
      strictRowOk = false;
      continue;
    }
    if (!(yearRaw === '' || /^\d{4}$/.test(yearRaw)) || !isStrictDate(dateRaw)) {
      strictRowOk = false;
    }
    const uriKey = parseUriKey(uriRaw);
    if (!uriKey) {
      stats.invalid_uri_rows += 1;
    }
    if (!isStrictUri(uriRaw)) {
      strictRowOk = false;
    }
    const fallback = fallbackKey(name, year);
    if (!uriKey && !fallback) {
      stats.skipped_rows += 1;
      continue;
    }
    const key = uriKey ? uriKey.key : (fallback as string);
    const film: FakeFilm = {
      title: name,
      year,
      letterboxd_uri: uriKey ? uriRaw : null,
      key,
      fallback,
      namespace: uriKey ? uriKey.namespace : null,
      normalizedTitle: normalizeTitle(name),
    };
    stats.valid_row_count += 1;
    const existing = indexByKey.get(key);
    if (existing !== undefined) {
      stats.duplicates_removed += 1;
      if (films[existing].year === null && film.year !== null) {
        films[existing].year = film.year;
        films[existing].fallback = fallbackKey(films[existing].title, film.year);
      }
    } else {
      indexByKey.set(key, films.length);
      films.push(film);
    }
  }

  stats.unique_film_count = films.length;
  for (const film of films) {
    if (film.year !== null) {
      stats.year_min = stats.year_min === null ? film.year : Math.min(stats.year_min, film.year);
      stats.year_max = stats.year_max === null ? film.year : Math.max(stats.year_max, film.year);
    }
  }

  const isWatchlistName = baseLower.startsWith('watchlist') && baseLower.endsWith('.csv');
  if (!isWatchlistName) {
    const exactHeader = headers.length === 4 && dateIdx >= 0;
    if (!exactHeader) {
      throw new CoreError(
        'INVALID_HEADER',
        'Renamed files must contain exactly the columns Date, Name, Year, Letterboxd URI.',
      );
    }
    if (!strictRowOk || stats.skipped_rows > 0 || stats.invalid_uri_rows > 0) {
      throw new CoreError(
        'WRONG_EXPORT_TYPE',
        'This file is not named watchlist.csv and failed strict watchlist export verification.',
      );
    }
    stats.requires_confirmation = true;
  }

  return { films, stats };
}

function normalizeLabel(raw: string): { display: string; lower: string } {
  if (/[\u0000-\u001F\u007F]/.test(raw)) {
    throw new CoreError('INVALID_LABEL', 'Invalid participant label: labels must not contain control characters.');
  }
  const display = raw
    .trim()
    .normalize('NFKC')
    .replace(/\s+/gu, ' ')
    .trim();
  const count = Array.from(display).length;
  if (count === 0) {
    throw new CoreError('INVALID_LABEL', 'Invalid participant label: a label is required for every file.');
  }
  if (count > MAX_LABEL_CHARS) {
    throw new CoreError(
      'INVALID_LABEL',
      `Invalid participant label: labels must be at most ${MAX_LABEL_CHARS} characters.`,
    );
  }
  return { display, lower: unicodeLower(display) };
}

function generateSeed(): string {
  try {
    const values = new Uint32Array(2);
    globalThis.crypto.getRandomValues(values);
    return ((BigInt(values[0]) << 32n) | BigInt(values[1])).toString();
  } catch {
    return Math.floor(Math.random() * Number.MAX_SAFE_INTEGER).toString();
  }
}

function parseSeed(seed: string | undefined): { value: bigint; text: string } {
  if (seed !== undefined) {
    const trimmed = seed.trim();
    if (!/^\d+$/.test(trimmed) || BigInt(trimmed) > 18446744073709551615n) {
      throw new CoreError('INVALID_OPTIONS', 'Invalid options: seed must be a decimal unsigned 64-bit integer.');
    }
    const value = BigInt(trimmed);
    return { value, text: value.toString() };
  }
  const value = BigInt(generateSeed());
  return { value, text: value.toString() };
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface ValidatedFilters {
  yearFrom: number | null;
  yearTo: number | null;
  decades: number[];
  runtimeFrom: number | null;
  runtimeTo: number | null;
  genres: number[];
}

export interface FakeMetadataEntry {
  status?: MetadataMatchStatus;
  metadata?: FilmMetadata;
}

export interface FakeMetadataConfig {
  enabled?: boolean;
  max_films?: number;
  batch_size?: number;
  concurrency?: number;
  upstream_timeout_seconds?: number;
  films?: Record<string, FakeMetadataEntry>;
}

export interface FakeCoreClientOptions {
  metadata?: FakeMetadataConfig;
  tmdbMatcher?: TmdbMatcher;
}

function validateFilters(filters: Filters | undefined, hasMetadata: boolean): ValidatedFilters {
  const result: ValidatedFilters = {
    yearFrom: null,
    yearTo: null,
    decades: [],
    runtimeFrom: null,
    runtimeTo: null,
    genres: [],
  };
  if (!filters) {
    return result;
  }
  const checkYear = (value: number | undefined, name: string): number | null => {
    if (value === undefined || value === null) {
      return null;
    }
    if (!Number.isInteger(value) || value < 0 || value > 9999) {
      throw new CoreError('INVALID_OPTIONS', `Invalid options: ${name} must be a four-digit year.`);
    }
    return value;
  };
  result.yearFrom = checkYear(filters.year_from, 'year_from');
  result.yearTo = checkYear(filters.year_to, 'year_to');
  if (result.yearFrom !== null && result.yearTo !== null && result.yearFrom > result.yearTo) {
    throw new CoreError('INVALID_OPTIONS', 'Invalid options: year_from must not be greater than year_to.');
  }
  if (filters.decades) {
    for (const decade of filters.decades) {
      if (!Number.isInteger(decade) || decade < 0 || decade > 9990 || decade % 10 !== 0) {
        throw new CoreError(
          'INVALID_OPTIONS',
          'Invalid options: decades must be multiples of 10 between 0 and 9990.',
        );
      }
      if (!result.decades.includes(decade)) {
        result.decades.push(decade);
      }
    }
  }
  // Core `Filters` uses `Option<String>`, so serde treats `null` as absent.
  const legacyTitle = (filters as { title_contains?: unknown }).title_contains;
  if (legacyTitle !== undefined && legacyTitle !== null) {
    throw new CoreError(
      'INVALID_OPTIONS',
      'Invalid options: title_contains is no longer supported; remove the filter.',
    );
  }
  const checkRuntime = (value: number | undefined | null, name: string): number | null => {
    if (value === undefined || value === null) {
      return null;
    }
    if (!Number.isInteger(value) || value < 1 || value > 1440) {
      throw new CoreError(
        'INVALID_OPTIONS',
        `Invalid options: ${name} must be between 1 and 1440 minutes.`,
      );
    }
    return value;
  };
  result.runtimeFrom = checkRuntime(filters.runtime_from, 'runtime_from');
  result.runtimeTo = checkRuntime(filters.runtime_to, 'runtime_to');
  if (
    result.runtimeFrom !== null &&
    result.runtimeTo !== null &&
    result.runtimeFrom > result.runtimeTo
  ) {
    throw new CoreError(
      'INVALID_OPTIONS',
      'Invalid options: runtime_from must not be greater than runtime_to.',
    );
  }
  if (filters.genres) {
    for (const id of filters.genres) {
      if (!Number.isInteger(id) || !isCanonicalGenreId(id)) {
        throw new CoreError(
          'INVALID_OPTIONS',
          'Invalid options: genres must use canonical TMDB movie genre IDs.',
        );
      }
      if (!result.genres.includes(id)) {
        result.genres.push(id);
      }
    }
    result.genres.sort((a, b) => a - b);
  }
  const hasMetadataConstraint =
    result.runtimeFrom !== null || result.runtimeTo !== null || result.genres.length > 0;
  if (hasMetadataConstraint && !hasMetadata) {
    throw new CoreError(
      'INVALID_OPTIONS',
      'Invalid options: runtime and genre filters require a metadata map.',
    );
  }
  return result;
}

function matchesFilters(
  film: FakeFilm,
  filters: ValidatedFilters,
  metadata?: MetadataMap,
): boolean {
  const hasYearConstraint =
    filters.yearFrom !== null || filters.yearTo !== null || filters.decades.length > 0;
  if (hasYearConstraint) {
    if (film.year === null) {
      return false;
    }
    if (filters.yearFrom !== null && film.year < filters.yearFrom) {
      return false;
    }
    if (filters.yearTo !== null && film.year > filters.yearTo) {
      return false;
    }
    if (
      filters.decades.length > 0 &&
      !filters.decades.some((decade) => film.year !== null && film.year >= decade && film.year <= decade + 9)
    ) {
      return false;
    }
  }
  if (filters.runtimeFrom !== null || filters.runtimeTo !== null) {
    const runtime = metadata?.[film.key]?.runtime_minutes ?? null;
    if (runtime === null || runtime === undefined) {
      return false;
    }
    if (filters.runtimeFrom !== null && runtime < filters.runtimeFrom) {
      return false;
    }
    if (filters.runtimeTo !== null && runtime > filters.runtimeTo) {
      return false;
    }
  }
  if (filters.genres.length > 0) {
    const entry = metadata?.[film.key];
    if (!entry || !(entry.genres ?? []).some((genre) => filters.genres.includes(genre.id))) {
      return false;
    }
  }
  return true;
}

function capabilities(metadataConfig: FakeMetadataConfig | null): Capabilities {
  const metadata: MetadataCapabilities | undefined = metadataConfig
    ? {
        enabled: true,
        max_films: metadataConfig.max_films ?? METADATA_MAX_CANDIDATES,
        batch_size: metadataConfig.batch_size ?? METADATA_BATCH_SIZE,
        concurrency: metadataConfig.concurrency ?? METADATA_CONCURRENCY,
        upstream_timeout_seconds:
          metadataConfig.upstream_timeout_seconds ?? METADATA_UPSTREAM_TIMEOUT_SECONDS,
      }
    : undefined;
  return {
    max_file_bytes: MAX_FILE_BYTES,
    max_files_random: 1,
    min_files_group: MIN_FILES_GROUP,
    max_files_group: MAX_FILES_GROUP,
    max_rows_per_file: MAX_ROWS_PER_FILE,
    max_total_rows_group: MAX_TOTAL_ROWS_GROUP,
    max_columns: MAX_COLUMNS,
    max_field_bytes: MAX_FIELD_BYTES,
    max_options_bytes: MAX_OPTIONS_BYTES,
    max_label_chars: MAX_LABEL_CHARS,
    max_sample_count: MAX_SAMPLE_COUNT,
    default_sample_count: 1,
    default_threshold: DEFAULT_THRESHOLD,
    max_display_filename_chars: MAX_DISPLAY_FILENAME_CHARS,
    ...(metadata ? { metadata } : {}),
  };
}

function summarize(films: MetadataEnrichFilm[]): MetadataEnrichSummary {
  const summary = emptyMetadataSummary();
  for (const film of films) {
    summary[film.status] += 1;
  }
  return summary;
}

export class FakeCoreClient implements CoreClient {
  readonly runsLocally = true;
  readonly tmdbMatcher?: TmdbMatcher;
  private readonly metadata: FakeMetadataConfig | null;

  constructor(options: FakeCoreClientOptions = {}) {
    this.metadata = options.metadata?.enabled === true ? options.metadata : null;
    if (options.tmdbMatcher) {
      this.tmdbMatcher = options.tmdbMatcher;
    }
  }

  async capabilities(): Promise<Capabilities> {
    return capabilities(this.metadata);
  }

  private lookupMetadata(film: FakeFilm): FakeMetadataEntry {
    const films = this.metadata?.films ?? {};
    return (
      films[film.key] ??
      films[film.title] ??
      films[normalizeTitle(film.title)] ?? { status: 'unmatched' }
    );
  }

  private enrichFilm(film: FakeFilm): MetadataEnrichFilm {
    const entry = this.lookupMetadata(film);
    const status: MetadataMatchStatus =
      entry.status ?? (entry.metadata ? 'matched' : 'unmatched');
    const metadata =
      status === 'matched'
        ? (entry.metadata ?? { tmdb_id: 1, runtime_minutes: null, genres: [] })
        : null;
    return {
      key: film.key,
      title: film.title,
      year: film.year,
      status,
      metadata,
    };
  }

  async listMetadataCandidates(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
  ): Promise<MetadataCandidateList> {
    throwIfAborted(signal);
    const rawFilters = (filters ?? {}) as Record<string, unknown>;
    if (
      rawFilters.runtime_from !== undefined ||
      rawFilters.runtime_to !== undefined ||
      rawFilters.genres !== undefined
    ) {
      throw new CoreError(
        'INVALID_OPTIONS',
        'Invalid options: runtime and genre filters are applied after metadata lookup.',
      );
    }
    const validated = validateFilters(filters, true);
    const parsed = parseWatchlistSync(input.filename, input.bytes);
    const seen = new Set<string>();
    const candidates = parsed.films.filter((film) => {
      if (seen.has(film.key)) {
        return false;
      }
      seen.add(film.key);
      return matchesFilters(film, validated);
    });
    return {
      total_candidates: candidates.length,
      max_candidates: BYOK_METADATA_MAX_CANDIDATES,
      films: candidates.slice(0, BYOK_METADATA_MAX_CANDIDATES).map((film) => ({
        key: film.key,
        title: film.title,
        year: film.year,
      })),
    };
  }

  async enrichMetadata(
    input: WatchlistFileInput,
    request: MetadataEnrichRequest,
    signal?: AbortSignal,
  ): Promise<MetadataEnrichResponse> {
    throwIfAborted(signal);
    const config = this.metadata;
    if (!config) {
      throw new CoreError('METADATA_UNAVAILABLE', 'Metadata service is unavailable.');
    }
    const hasKeys = request.keys !== undefined;
    const hasFilters = request.filters !== undefined;
    if (hasKeys === hasFilters) {
      throw new CoreError(
        'INVALID_OPTIONS',
        'Invalid options: provide either keys or filters.',
      );
    }
    const parsed = parseWatchlistSync(input.filename, input.bytes);
    const maxFilms = config.max_films ?? METADATA_MAX_CANDIDATES;
    if (hasKeys) {
      const rawKeys = request.keys ?? [];
      if (rawKeys.length < 1 || rawKeys.length > 10) {
        throw new CoreError(
          'INVALID_OPTIONS',
          'Invalid options: keys must contain between 1 and 10 entries.',
        );
      }
      const byKey = new Map(parsed.films.map((film) => [film.key, film]));
      const keys: string[] = [];
      for (const key of rawKeys) {
        if (!key || /[\u0000-\u001F\u007F]/.test(key)) {
          throw new CoreError(
            'INVALID_OPTIONS',
            'Invalid options: keys must be non-empty opaque identifiers.',
          );
        }
        if (!keys.includes(key)) {
          keys.push(key);
        }
      }
      const films = keys.map((key) => {
        const film = byKey.get(key);
        if (!film) {
          throw new CoreError(
            'INVALID_OPTIONS',
            'Invalid options: keys must reference films in the uploaded watchlist.',
          );
        }
        return this.enrichFilm(film);
      });
      return {
        total_candidates: films.length,
        offset: 0,
        limit: films.length,
        next_offset: null,
        max_films: maxFilms,
        films,
        summary: summarize(films),
      };
    }
    const rawFilters = (request.filters ?? {}) as Record<string, unknown>;
    if (
      rawFilters.runtime_from !== undefined ||
      rawFilters.runtime_to !== undefined ||
      rawFilters.genres !== undefined
    ) {
      throw new CoreError(
        'INVALID_OPTIONS',
        'Invalid options: runtime and genre filters are applied after metadata lookup.',
      );
    }
    const filters = validateFilters(request.filters, true);
    const seen = new Set<string>();
    const candidates = parsed.films.filter((film) => {
      if (seen.has(film.key)) {
        return false;
      }
      seen.add(film.key);
      return matchesFilters(film, filters);
    });
    if (candidates.length > maxFilms) {
      throw new CoreError(
        'METADATA_LIMIT_EXCEEDED',
        `Metadata enrichment is limited to ${maxFilms} candidate films; narrow the watchlist with CSV-native filters first.`,
        [`limit=${maxFilms}`, `candidates=${candidates.length}`],
      );
    }
    const batchSize = Math.max(1, config.batch_size ?? METADATA_BATCH_SIZE);
    const requestedLimit = request.limit ?? batchSize;
    const limit = Math.max(1, Math.min(requestedLimit, batchSize));
    const offset = request.offset ?? 0;
    const start = Math.max(0, offset);
    const end = Math.min(start + limit, candidates.length);
    const page = start >= candidates.length ? [] : candidates.slice(start, end);
    const films = page.map((film) => this.enrichFilm(film));
    return {
      total_candidates: candidates.length,
      offset: start,
      limit,
      next_offset: end < candidates.length ? end : null,
      max_films: maxFilms,
      films,
      summary: summarize(films),
    };
  }

  async enrichMetadataItems(
    items: MetadataCandidate[],
    request: MetadataEnrichItemsRequest = {},
    signal?: AbortSignal,
  ): Promise<MetadataEnrichResponse> {
    throwIfAborted(signal);
    const config = this.metadata;
    if (!config) {
      throw new CoreError('METADATA_UNAVAILABLE', 'Metadata service is unavailable.');
    }
    if (!Array.isArray(items) || items.length < 1 || items.length > 1000) {
      throw new CoreError(
        'INVALID_OPTIONS',
        'Invalid options: items must contain between 1 and 1000 entries.',
      );
    }
    const seen = new Set<string>();
    const normalized: FakeFilm[] = [];
    for (const item of items) {
      if (
        !item ||
        typeof item.key !== 'string' ||
        item.key.length < 1 ||
        utf8ByteLength(item.key) > 256 ||
        // Rust `char::is_control` covers C0, DEL, and C1 controls.
        /[\u0000-\u001F\u007F-\u009F]/.test(item.key)
      ) {
        throw new CoreError(
          'INVALID_OPTIONS',
          'Invalid options: items keys must be non-empty opaque identifiers.',
        );
      }
      if (seen.has(item.key)) {
        throw new CoreError('INVALID_OPTIONS', 'Invalid options: items keys must be unique.');
      }
      seen.add(item.key);
      const title = typeof item.title === 'string' ? item.title.trim() : '';
      if (!title || Array.from(title).length > 200) {
        throw new CoreError(
          'INVALID_OPTIONS',
          'Invalid options: items titles must be 1 to 200 characters.',
        );
      }
      if (
        item.year !== null &&
        item.year !== undefined &&
        (!Number.isInteger(item.year) || item.year < 0 || item.year > 9999)
      ) {
        throw new CoreError(
          'INVALID_OPTIONS',
          'Invalid options: items years must be between 0 and 9999.',
        );
      }
      normalized.push({
        title,
        year: item.year ?? null,
        letterboxd_uri: null,
        key: item.key,
        fallback: null,
        namespace: null,
        normalizedTitle: normalizeTitle(title),
      });
    }
    // API parity: option shape (`limit`, `offset`) is validated while parsing
    // options, before the `max_films` limit is evaluated against the item list.
    if (
      request.limit !== undefined &&
      (!Number.isInteger(request.limit) || request.limit <= 0)
    ) {
      throw new CoreError('INVALID_OPTIONS', 'Invalid options: limit must be greater than zero.');
    }
    if (
      request.offset !== undefined &&
      (!Number.isInteger(request.offset) || request.offset < 0)
    ) {
      throw new CoreError('INVALID_OPTIONS', 'Invalid options: offset must be a non-negative integer.');
    }
    const maxFilms = config.max_films ?? METADATA_MAX_CANDIDATES;
    if (normalized.length > maxFilms) {
      throw new CoreError(
        'METADATA_LIMIT_EXCEEDED',
        `Metadata enrichment is limited to ${maxFilms} candidate films; narrow the watchlist with CSV-native filters first.`,
        [`limit=${maxFilms}`, `candidates=${normalized.length}`],
      );
    }
    const batchSize = Math.max(1, config.batch_size ?? METADATA_BATCH_SIZE);
    const limit = Math.min(request.limit ?? batchSize, batchSize);
    const offset = request.offset ?? 0;
    const end = Math.min(offset + limit, normalized.length);
    const page = offset >= normalized.length ? [] : normalized.slice(offset, end);
    const films = page.map((film) => this.enrichFilm(film));
    return {
      total_candidates: normalized.length,
      offset,
      limit,
      next_offset: end < normalized.length ? end : null,
      max_films: maxFilms,
      films,
      summary: summarize(films),
    };
  }

  dispose(): void {
    // The fake core has no worker or other resources to release.
  }

  async parseWatchlist(
    input: WatchlistFileInput,
    signal?: AbortSignal,
  ): Promise<ParsedWatchlistSummary> {
    throwIfAborted(signal);
    return parseWatchlistSync(input.filename, input.bytes).stats;
  }

  async countEligible(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
    metadata?: MetadataMap,
  ): Promise<number> {
    throwIfAborted(signal);
    const parsed = parseWatchlistSync(input.filename, input.bytes);
    const validated = validateFilters(filters, metadata !== undefined);
    return parsed.films.filter((film) => matchesFilters(film, validated, metadata)).length;
  }

  async pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
    signal?: AbortSignal,
    metadata?: MetadataMap,
  ): Promise<RandomPickerOutput> {
    throwIfAborted(signal);
    const parsed = parseWatchlistSync(input.filename, input.bytes);
    const sampleCount = options.sample_count ?? 1;
    if (!Number.isInteger(sampleCount) || sampleCount < 1 || sampleCount > MAX_SAMPLE_COUNT) {
      throw new CoreError(
        'INVALID_OPTIONS',
        `Invalid options: sample_count must be between 1 and ${MAX_SAMPLE_COUNT}.`,
      );
    }
    const filters = validateFilters(options.filters, metadata !== undefined);
    const seed = parseSeed(options.seed);
    if (parsed.films.length === 0) {
      throw new CoreError('NO_VALID_FILMS', 'The watchlist contains no valid films.');
    }
    const eligible = parsed.films
      .filter((film) => matchesFilters(film, filters, metadata))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    if (sampleCount > eligible.length) {
      throw new CoreError(
        'INSUFFICIENT_ELIGIBLE_FILMS',
        `Only ${eligible.length} matching film(s) are available, but ${sampleCount} were requested.`,
      );
    }
    const random = mulberry32(Number(seed.value & 0xffffffffn));
    const indices = Array.from({ length: eligible.length }, (_, index) => index);
    for (let i = 0; i < sampleCount; i += 1) {
      const j = i + Math.floor(random() * (eligible.length - i));
      const temp = indices[i];
      indices[i] = indices[j];
      indices[j] = temp;
    }
    const results = indices.slice(0, sampleCount).map((index): ResultFilm => {
      const film = eligible[index];
      const result: ResultFilm = {
        title: film.title,
        year: film.year,
        letterboxd_uri: film.letterboxd_uri,
        key: film.key,
      };
      const entry = metadata?.[film.key];
      if (entry) {
        result.metadata = entry;
      }
      return result;
    });
    return {
      seed: seed.text,
      sample_count: sampleCount,
      eligible_count: eligible.length,
      watchlist: parsed.stats,
      results,
    };
  }

  async compareWatchlists(
    participants: ParticipantFileInput[],
    options: GroupRequestOptions,
    signal?: AbortSignal,
  ): Promise<GroupWatchlistOutput> {
    throwIfAborted(signal);
    if (participants.length < MIN_FILES_GROUP) {
      throw new CoreError(
        'INSUFFICIENT_PARTICIPANTS',
        `At least ${MIN_FILES_GROUP} watchlists are required (got ${participants.length}).`,
      );
    }
    if (participants.length > MAX_FILES_GROUP) {
      throw new CoreError(
        'TOO_MANY_FILES',
        `At most ${MAX_FILES_GROUP} watchlists are allowed (got ${participants.length}).`,
      );
    }
    const labels: string[] = [];
    const seenLabels = new Set<string>();
    for (const participant of participants) {
      const { display, lower } = normalizeLabel(participant.label);
      if (seenLabels.has(lower)) {
        throw new CoreError(
          'DUPLICATE_PARTICIPANT_LABEL',
          'Duplicate participant label: labels must be unique (case-insensitive).',
        );
      }
      seenLabels.add(lower);
      labels.push(display);
    }
    const threshold = options.threshold ?? DEFAULT_THRESHOLD;
    if (!Number.isInteger(threshold) || threshold < DEFAULT_THRESHOLD) {
      throw new CoreError(
        'INVALID_OPTIONS',
        `Invalid options: threshold must be at least ${DEFAULT_THRESHOLD}.`,
      );
    }
    if (threshold > participants.length) {
      throw new CoreError(
        'THRESHOLD_EXCEEDS_PARTICIPANTS',
        `The threshold ${threshold} exceeds the participant count ${participants.length}.`,
      );
    }
    const parsedParticipants = participants.map((participant) => ({
      label: participant.label,
      parsed: parseWatchlistSync(participant.filename, participant.bytes),
    }));
    const totalRows = parsedParticipants.reduce((sum, item) => sum + item.parsed.stats.row_count, 0);
    if (totalRows > MAX_TOTAL_ROWS_GROUP) {
      throw new CoreError('TOO_MANY_ROWS', `The file exceeds the ${MAX_TOTAL_ROWS_GROUP}-row limit.`);
    }

    interface Entry {
      title: string;
      year: number | null;
      letterboxd_uri: string | null;
      key: string;
      normalizedTitle: string;
      participants: number[];
    }

    const uriNode = (film: FakeFilm): string | null =>
      film.namespace ? `uri:${film.key}` : null;
    const fallbackNode = (film: FakeFilm): string | null =>
      film.fallback ? `fb:${film.fallback}` : null;
    const filmNode = (film: FakeFilm): string | null =>
      film.namespace ? uriNode(film) : fallbackNode(film);

    const nodeInfo = new Map<string, { boxd: string | null; film: string | null }>();
    const buckets = new Map<string, Set<string>>();
    for (const participant of parsedParticipants) {
      for (const film of participant.parsed.films) {
        const node = filmNode(film);
        if (!node) {
          continue;
        }
        const existing = nodeInfo.get(node) ?? { boxd: null, film: null };
        if (film.namespace === 'boxd') {
          existing.boxd = film.key.slice('boxd:'.length);
        } else if (film.namespace === 'film') {
          existing.film = film.key.slice('film:'.length);
        }
        nodeInfo.set(node, existing);
        if (film.fallback) {
          const bucket = buckets.get(film.fallback) ?? new Set<string>();
          bucket.add(node);
          buckets.set(film.fallback, bucket);
        }
      }
    }

    const parent = new Map<string, string>();
    const rank = new Map<string, number>();
    for (const node of Array.from(nodeInfo.keys()).sort()) {
      parent.set(node, node);
      rank.set(node, 0);
    }
    const find = (node: string): string => {
      let current = node;
      while (parent.get(current) !== current) {
        const next = parent.get(current) as string;
        parent.set(current, parent.get(next) as string);
        current = next;
      }
      return current;
    };
    const union = (a: string, b: string): void => {
      const rootA = find(a);
      const rootB = find(b);
      if (rootA === rootB) {
        return;
      }
      const rankA = rank.get(rootA) ?? 0;
      const rankB = rank.get(rootB) ?? 0;
      const [root, child] = rankA < rankB ? [rootB, rootA] : [rootA, rootB];
      parent.set(child, root);
      if (rankA === rankB) {
        rank.set(root, rankA + 1);
      }
      const rootInfo = nodeInfo.get(root) as { boxd: string | null; film: string | null };
      const childInfo = nodeInfo.get(child) as { boxd: string | null; film: string | null };
      if (rootInfo.boxd === null) {
        rootInfo.boxd = childInfo.boxd;
      }
      if (rootInfo.film === null) {
        rootInfo.film = childInfo.film;
      }
    };

    for (const fallback of Array.from(buckets.keys()).sort()) {
      const nodes = Array.from(buckets.get(fallback) as Set<string>);
      const roots: string[] = [];
      for (const node of nodes) {
        const root = find(node);
        if (!roots.includes(root)) {
          roots.push(root);
        }
      }
      if (roots.length <= 1) {
        continue;
      }
      const boxdKeys = new Set<string>();
      const filmKeys = new Set<string>();
      for (const root of roots) {
        const info = nodeInfo.get(root) as { boxd: string | null; film: string | null };
        if (info.boxd !== null) {
          boxdKeys.add(info.boxd);
        }
        if (info.film !== null) {
          filmKeys.add(info.film);
        }
      }
      if (boxdKeys.size <= 1 && filmKeys.size <= 1) {
        for (const root of roots.slice(1)) {
          union(roots[0], root);
        }
      }
    }

    interface Accumulator {
      bestParticipant: number;
      bestFilm: number;
      bestOrder: [string, number, string, string];
      minYear: number | null;
      participants: number[];
    }
    const compareOrder = (
      a: [string, number, string, string],
      b: [string, number, string, string],
    ): number => {
      if (a[0] !== b[0]) return a[0] < b[0] ? -1 : 1;
      if (a[1] !== b[1]) return a[1] - b[1];
      if (a[2] !== b[2]) return a[2] < b[2] ? -1 : 1;
      if (a[3] !== b[3]) return a[3] < b[3] ? -1 : 1;
      return 0;
    };
    const groups = new Map<string, Accumulator>();
    parsedParticipants.forEach((participant, participantIndex) => {
      participant.parsed.films.forEach((film, filmIndex) => {
        const node = filmNode(film);
        if (!node) {
          return;
        }
        const root = find(node);
        const order: [string, number, string, string] = [
          film.key,
          film.year === null ? 1 : 0,
          film.title,
          film.letterboxd_uri ?? '',
        ];
        let accumulator = groups.get(root);
        if (!accumulator) {
          accumulator = {
            bestParticipant: participantIndex,
            bestFilm: filmIndex,
            bestOrder: order,
            minYear: film.year,
            participants: [],
          };
          groups.set(root, accumulator);
        }
        if (compareOrder(order, accumulator.bestOrder) < 0) {
          accumulator.bestParticipant = participantIndex;
          accumulator.bestFilm = filmIndex;
          accumulator.bestOrder = order;
        }
        if (film.year !== null && (accumulator.minYear === null || film.year < accumulator.minYear)) {
          accumulator.minYear = film.year;
        }
        if (accumulator.participants[accumulator.participants.length - 1] !== participantIndex) {
          accumulator.participants.push(participantIndex);
        }
      });
    });

    const sortedRoots = Array.from(groups.keys()).sort();
    const entries: Entry[] = sortedRoots.map((root) => {
      const accumulator = groups.get(root) as Accumulator;
      const film = parsedParticipants[accumulator.bestParticipant].parsed.films[accumulator.bestFilm];
      return {
        title: film.title,
        year: film.year ?? accumulator.minYear,
        letterboxd_uri: film.letterboxd_uri,
        key: film.key,
        normalizedTitle: film.normalizedTitle,
        participants: accumulator.participants,
      };
    });

    const matched = entries
      .filter((entry) => entry.participants.length >= threshold)
      .sort((a, b) => {
        if (b.participants.length !== a.participants.length) {
          return b.participants.length - a.participants.length;
        }
        if (a.normalizedTitle !== b.normalizedTitle) {
          return a.normalizedTitle < b.normalizedTitle ? -1 : 1;
        }
        if (a.year !== b.year) {
          if (a.year === null) return 1;
          if (b.year === null) return -1;
          return a.year - b.year;
        }
        return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
      });

    const matches: GroupMatch[] = matched.map((entry) => ({
      title: entry.title,
      year: entry.year,
      letterboxd_uri: entry.letterboxd_uri,
      key: entry.key,
      overlap_count: entry.participants.length,
      participants: entry.participants.map((participantIndex) => labels[participantIndex]),
    }));

    const participantStats: ParticipantStats[] = parsedParticipants.map((participant, index) => ({
      index,
      label: labels[index],
      ...participant.parsed.stats,
    }));

    return {
      threshold,
      participant_count: parsedParticipants.length,
      unique_film_count: entries.length,
      match_count: matches.length,
      participants: participantStats,
      matches,
    };
  }
}
