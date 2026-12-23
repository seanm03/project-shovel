/**
 * Deterministic fake core used for local development and tests only.
 * It mirrors the Rust core contract closely enough to exercise UI flows
 * without compiling Rust; production builds use the WASM adapter.
 */
import {
  CoreError,
  DEFAULT_THRESHOLD,
  MAX_DISPLAY_FILENAME_CHARS,
  MAX_FILES_GROUP,
  MAX_FILE_BYTES,
  MAX_LABEL_CHARS,
  MAX_SAMPLE_COUNT,
  MAX_TOTAL_ROWS_GROUP,
  MIN_FILES_GROUP,
  type Capabilities,
  type CoreClient,
  type Filters,
  type GroupMatch,
  type GroupRequestOptions,
  type GroupWatchlistOutput,
  type ParsedWatchlistSummary,
  type ParticipantFileInput,
  type ParticipantStats,
  type RandomPickerOutput,
  type RandomRequestOptions,
  type WatchlistFileInput,
} from './client';

const MAX_ROWS_PER_FILE = 10_000;
const MAX_FIELD_BYTES = 4_096;
const MAX_COLUMNS = 64;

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
  const normalized = hint.trim().replace(/\\/g, '/').toLowerCase();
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
  return title
    .normalize('NFKC')
    .replace(/[\s\uFEFF]+/gu, ' ')
    .trim()
    .toLowerCase();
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
  let host = url.hostname.toLowerCase().replace(/\.$/, '');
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
    if (segments.length < 2 || segments[0].toLowerCase() !== 'film' || !segments[1]) {
      return null;
    }
    return { namespace: 'film', key: `film:${segments[1].toLowerCase()}` };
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
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
  if (host === 'boxd.it') {
    return segments.length === 1 && /^[A-Za-z0-9]+$/.test(segments[0]);
  }
  if (host === 'letterboxd.com' || host === 'www.letterboxd.com') {
    return segments.length >= 2 && segments[0].toLowerCase() === 'film' && segments[1].length > 0;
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
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function parseWatchlistSync(filename: string, bytes: Uint8Array): ParsedFake {
  const base = basename(filename);
  const baseLower = base.toLowerCase();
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
  const headers = headerRow.map((value) => value.trim().replace(/^\uFEFF/, '').trim().toLowerCase());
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

function filmMatches(a: FakeFilm, b: FakeFilm): boolean {
  if (a.namespace && b.namespace) {
    if (a.namespace === b.namespace) {
      return a.key === b.key;
    }
    return a.fallback !== null && a.fallback === b.fallback;
  }
  return a.fallback !== null && a.fallback === b.fallback;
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
  return { display, lower: display.toLowerCase() };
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
    return { value: BigInt(trimmed), text: trimmed };
  }
  const generated = generateSeed();
  return { value: BigInt(generated), text: generated };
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
  titleContains: string | null;
}

function validateFilters(filters: Filters | undefined): ValidatedFilters {
  const result: ValidatedFilters = {
    yearFrom: null,
    yearTo: null,
    decades: [],
    titleContains: null,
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
  if (filters.title_contains !== undefined && filters.title_contains !== null) {
    const trimmed = filters.title_contains.trim();
    const count = Array.from(trimmed).length;
    if (count === 0 || count > 100) {
      throw new CoreError('INVALID_OPTIONS', 'Invalid options: title_contains must be 1 to 100 characters.');
    }
    const normalized = normalizeTitle(trimmed);
    if (!normalized) {
      throw new CoreError('INVALID_OPTIONS', 'Invalid options: title_contains must contain visible characters.');
    }
    result.titleContains = normalized;
  }
  return result;
}

function matchesFilters(film: FakeFilm, filters: ValidatedFilters): boolean {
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
  if (filters.titleContains !== null && !film.normalizedTitle.includes(filters.titleContains)) {
    return false;
  }
  return true;
}

function capabilities(): Capabilities {
  return {
    max_file_bytes: MAX_FILE_BYTES,
    max_files_random: 1,
    min_files_group: MIN_FILES_GROUP,
    max_files_group: MAX_FILES_GROUP,
    max_rows_per_file: MAX_ROWS_PER_FILE,
    max_total_rows_group: MAX_TOTAL_ROWS_GROUP,
    max_columns: MAX_COLUMNS,
    max_field_bytes: MAX_FIELD_BYTES,
    max_options_bytes: 16 * 1024,
    max_label_chars: MAX_LABEL_CHARS,
    max_sample_count: MAX_SAMPLE_COUNT,
    default_sample_count: 1,
    default_threshold: DEFAULT_THRESHOLD,
    max_display_filename_chars: MAX_DISPLAY_FILENAME_CHARS,
  };
}

export class FakeCoreClient implements CoreClient {
  readonly runsLocally = true;

  async capabilities(): Promise<Capabilities> {
    return capabilities();
  }

  async parseWatchlist(input: WatchlistFileInput): Promise<ParsedWatchlistSummary> {
    return parseWatchlistSync(input.filename, input.bytes).stats;
  }

  async pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
  ): Promise<RandomPickerOutput> {
    const sampleCount = options.sample_count ?? 1;
    if (!Number.isInteger(sampleCount) || sampleCount < 1 || sampleCount > MAX_SAMPLE_COUNT) {
      throw new CoreError(
        'INVALID_OPTIONS',
        `Invalid options: sample_count must be between 1 and ${MAX_SAMPLE_COUNT}.`,
      );
    }
    const filters = validateFilters(options.filters);
    const seed = parseSeed(options.seed);
    const parsed = parseWatchlistSync(input.filename, input.bytes);
    if (parsed.films.length === 0) {
      throw new CoreError('NO_VALID_FILMS', 'The watchlist contains no valid films.');
    }
    const eligible = parsed.films
      .filter((film) => matchesFilters(film, filters))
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
    const results = indices.slice(0, sampleCount).map((index) => {
      const film = eligible[index];
      return {
        title: film.title,
        year: film.year,
        letterboxd_uri: film.letterboxd_uri,
      };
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
  ): Promise<GroupWatchlistOutput> {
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
      fallback: string | null;
      namespace: Namespace | null;
      normalizedTitle: string;
      participants: number[];
    }
    const entries: Entry[] = [];
    const byKey = new Map<string, number>();
    const byFallback = new Map<string, number[]>();

    parsedParticipants.forEach((participant, participantIndex) => {
      for (const film of participant.parsed.films) {
        let found = byKey.get(film.key);
        if (found === undefined && film.fallback) {
          const candidates = byFallback.get(film.fallback) ?? [];
          for (const candidate of candidates) {
            if (filmMatches(entries[candidate], film)) {
              found = candidate;
              break;
            }
          }
        }
        let index = found;
        if (index === undefined) {
          index = entries.length;
          entries.push({
            title: film.title,
            year: film.year,
            letterboxd_uri: film.letterboxd_uri,
            key: film.key,
            fallback: film.fallback,
            namespace: film.namespace,
            normalizedTitle: film.normalizedTitle,
            participants: [],
          });
          byKey.set(film.key, index);
          if (film.fallback) {
            const list = byFallback.get(film.fallback) ?? [];
            list.push(index);
            byFallback.set(film.fallback, list);
          }
        }
        if (!byKey.has(film.key)) {
          byKey.set(film.key, index);
        }
        const entry = entries[index];
        if (entry.year === null && film.year !== null) {
          entry.year = film.year;
        }
        if (entry.participants[entry.participants.length - 1] !== participantIndex) {
          entry.participants.push(participantIndex);
        }
      }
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
