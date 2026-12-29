export interface Filters {
  year_from?: number;
  year_to?: number;
  decades?: number[];
  runtime_from?: number;
  runtime_to?: number;
  genres?: number[];
}

export interface GenreRef {
  id: number;
  name: string;
}

export interface FilmMetadata {
  tmdb_id: number;
  runtime_minutes?: number | null;
  genres?: GenreRef[];
  director?: string | null;
  tagline?: string | null;
  overview?: string | null;
  poster_url?: string | null;
  poster_thumb_url?: string | null;
}

export type MetadataMatchStatus =
  | 'matched'
  | 'unmatched'
  | 'ambiguous'
  | 'year_mismatch'
  | 'error';

export type MetadataMap = Record<string, FilmMetadata>;

export interface MetadataEnrichFilters {
  year_from?: number;
  year_to?: number;
  decades?: number[];
}

export interface MetadataEnrichRequest {
  keys?: string[];
  filters?: MetadataEnrichFilters;
  offset?: number;
  limit?: number;
}

export interface MetadataEnrichItemsRequest {
  offset?: number;
  limit?: number;
}

export interface MetadataEnrichFilm {
  key: string;
  title: string;
  year: number | null;
  status: MetadataMatchStatus;
  metadata: FilmMetadata | null;
}

export interface MetadataEnrichSummary {
  matched: number;
  ambiguous: number;
  year_mismatch: number;
  unmatched: number;
  error: number;
}

export interface MetadataEnrichResponse {
  total_candidates: number;
  offset: number;
  limit: number;
  next_offset: number | null;
  max_films: number;
  films: MetadataEnrichFilm[];
  summary: MetadataEnrichSummary;
}

export function emptyMetadataSummary(): MetadataEnrichSummary {
  return { matched: 0, ambiguous: 0, year_mismatch: 0, unmatched: 0, error: 0 };
}

export function addMetadataSummaries(
  a: MetadataEnrichSummary,
  b: MetadataEnrichSummary,
): MetadataEnrichSummary {
  return {
    matched: a.matched + b.matched,
    ambiguous: a.ambiguous + b.ambiguous,
    year_mismatch: a.year_mismatch + b.year_mismatch,
    unmatched: a.unmatched + b.unmatched,
    error: a.error + b.error,
  };
}

export interface MetadataCapabilities {
  enabled: boolean;
  max_films?: number;
  batch_size?: number;
  concurrency?: number;
  upstream_timeout_seconds?: number;
}

export interface MetadataCandidate {
  key: string;
  title: string;
  year: number | null;
}

export interface MetadataCandidateList {
  total_candidates: number;
  max_candidates: number;
  films: MetadataCandidate[];
}

export type TmdbLookupPrep =
  | { kind: 'search'; url: string }
  | { kind: 'done'; status: MetadataMatchStatus };

export type TmdbSearchDecision =
  | {
      kind: 'details';
      tmdb_id: number;
      details_url: string;
      expected_year: number | null;
    }
  | { kind: 'retry_without_year'; url: string }
  | { kind: 'done'; status: MetadataMatchStatus };

export interface TmdbItemResolution {
  status: MetadataMatchStatus;
  metadata: FilmMetadata | null;
}

export interface TmdbMatcher {
  prepareLookup(title: string, year: number | null): Promise<TmdbLookupPrep>;
  resolveSearch(
    searchJson: string,
    title: string,
    year: number | null,
  ): Promise<TmdbSearchDecision>;
  resolveDetails(
    detailsJson: string,
    requestedId: number,
    title: string,
    expectedYear: number | null,
  ): Promise<TmdbItemResolution>;
}

export interface RandomRequestOptions {
  sample_count?: number;
  seed?: string;
  filters?: Filters;
}

export interface GroupRequestOptions {
  threshold?: number;
}

export interface WatchlistStats {
  row_count: number;
  valid_row_count: number;
  unique_film_count: number;
  duplicates_removed: number;
  skipped_rows: number;
  invalid_uri_rows: number;
  missing_year_rows: number;
  year_min: number | null;
  year_max: number | null;
  requires_confirmation: boolean;
  filename_display: string;
}

export type ParsedWatchlistSummary = WatchlistStats;

export interface ResultFilm {
  title: string;
  year: number | null;
  letterboxd_uri: string | null;
  key?: string;
  metadata?: FilmMetadata | null;
}

export interface RandomPickerOutput {
  seed: string;
  sample_count: number;
  eligible_count: number;
  watchlist: WatchlistStats;
  results: ResultFilm[];
}

export interface ParticipantStats extends WatchlistStats {
  index: number;
  label: string;
}

export interface GroupMatch {
  title: string;
  year: number | null;
  letterboxd_uri: string | null;
  key?: string;
  overlap_count: number;
  participants: string[];
}

export interface GroupWatchlistOutput {
  threshold: number;
  participant_count: number;
  unique_film_count: number;
  match_count: number;
  participants: ParticipantStats[];
  matches: GroupMatch[];
}

export interface Capabilities {
  max_file_bytes: number;
  max_files_random: number;
  min_files_group: number;
  max_files_group: number;
  max_rows_per_file: number;
  max_total_rows_group: number;
  max_columns: number;
  max_field_bytes: number;
  max_options_bytes: number;
  max_label_chars: number;
  max_sample_count: number;
  default_sample_count: number;
  default_threshold: number;
  max_display_filename_chars: number;
  metadata?: MetadataCapabilities;
}

export interface WatchlistFileInput {
  filename: string;
  bytes: Uint8Array;
}

export interface ParticipantFileInput extends WatchlistFileInput {
  label: string;
}

export class CoreError extends Error {
  readonly code: string;
  readonly details: string[];

  constructor(code: string, message: string, details: string[] = []) {
    super(message);
    this.name = 'CoreError';
    this.code = code;
    this.details = details;
  }
}

export interface CoreClient {
  readonly runsLocally: boolean;
  tmdbMatcher?: TmdbMatcher;
  capabilities(): Promise<Capabilities>;
  parseWatchlist(input: WatchlistFileInput, signal?: AbortSignal): Promise<ParsedWatchlistSummary>;
  countEligible(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
    metadata?: MetadataMap,
  ): Promise<number>;
  pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
    signal?: AbortSignal,
    metadata?: MetadataMap,
  ): Promise<RandomPickerOutput>;
  compareWatchlists(
    participants: ParticipantFileInput[],
    options: GroupRequestOptions,
    signal?: AbortSignal,
  ): Promise<GroupWatchlistOutput>;
  enrichMetadata?(
    input: WatchlistFileInput,
    request: MetadataEnrichRequest,
    signal?: AbortSignal,
  ): Promise<MetadataEnrichResponse>;
  enrichMetadataItems?(
    items: MetadataCandidate[],
    request?: MetadataEnrichItemsRequest,
    signal?: AbortSignal,
  ): Promise<MetadataEnrichResponse>;
  listMetadataCandidates?(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
  ): Promise<MetadataCandidateList>;
  dispose?(): void;
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new CoreError('CANCELLED', 'The operation was cancelled.');
  }
}

export interface SummaryError {
  id: string;
  text: string;
}

export interface ErrorEnvelope {
  error?: {
    code?: string;
    message?: string;
    details?: string[];
  };
}

export function decodeCoreResponse<T>(raw: string): T {
  let parsed: T & ErrorEnvelope;
  try {
    parsed = JSON.parse(raw) as T & ErrorEnvelope;
  } catch {
    throw new CoreError('INTERNAL_ERROR', 'The core returned an unreadable response.');
  }
  if (parsed && parsed.error) {
    throw new CoreError(
      parsed.error.code ?? 'INTERNAL_ERROR',
      parsed.error.message ?? 'The request could not be completed.',
      parsed.error.details ?? [],
    );
  }
  return parsed;
}

export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_ROWS_PER_FILE = 10_000;
export const MAX_TOTAL_ROWS_GROUP = 50_000;
export const MAX_COLUMNS = 64;
export const MAX_FIELD_BYTES = 4_096;
export const MAX_OPTIONS_BYTES = 16 * 1024;
export const MAX_SAMPLE_COUNT = 10;
export const METADATA_MAX_CANDIDATES = 250;
export const BYOK_METADATA_MAX_CANDIDATES = 10_000;
export const METADATA_BATCH_SIZE = 25;
export const METADATA_CONCURRENCY = 4;
export const METADATA_UPSTREAM_TIMEOUT_SECONDS = 4;
export const MIN_FILES_GROUP = 2;
export const MAX_FILES_GROUP = 10;
export const MAX_LABEL_CHARS = 50;
export const MAX_DISPLAY_FILENAME_CHARS = 100;
export const DEFAULT_THRESHOLD = 2;

export function unicodeLower(value: string): string {
  return Array.from(value)
    .map((char) => char.toLowerCase())
    .join('');
}

export function asciiLower(value: string): string {
  return value.replace(/[A-Z]/g, (char) => char.toLowerCase());
}

export function capDisplayName(name: string): string {
  return Array.from(name).slice(0, MAX_DISPLAY_FILENAME_CHARS).join('');
}

export function fileToBytes(file: File): Promise<Uint8Array> {
  return file.arrayBuffer().then((buffer) => new Uint8Array(buffer));
}
