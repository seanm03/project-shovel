import type { FilmMetadata, SummaryError } from '../core/client';

/**
 * Shared client-side metadata filter parsing and matching. Mirrors
 * `FilterSpec::matches_with_metadata` in `crates/core/src/filters.rs` so
 * Group post-enrichment filtering keeps the same semantics as core.
 */
export interface MetadataFilterValues {
  yearFrom: string | number | null | undefined;
  yearTo: string | number | null | undefined;
  requireKnownYear: boolean;
  runtimeMin: string | number | null | undefined;
  runtimeMax: string | number | null | undefined;
  genres: readonly number[];
}

export interface ParsedMetadataFilters {
  yearFrom: number | null;
  yearTo: number | null;
  requireKnownYear: boolean;
  runtimeFrom: number | null;
  runtimeTo: number | null;
  genres: number[];
  errors: SummaryError[];
  hasYear: boolean;
  hasRuntime: boolean;
  hasGenre: boolean;
  hasActive: boolean;
  /** Any populated filter input, including invalid values (drives Reset reachability). */
  hasInput: boolean;
}

export function parseYearField(raw: string | number | null | undefined): number | null | 'invalid' {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = String(raw).trim();
  if (trimmed === '') {
    return null;
  }
  if (!/^\d+$/.test(trimmed)) {
    return 'invalid';
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 0 || value > 9999) {
    return 'invalid';
  }
  return value;
}

export function parseRuntimeField(
  raw: string | number | null | undefined,
): number | null | 'invalid' {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = String(raw).trim();
  if (trimmed === '') {
    return null;
  }
  if (!/^\d+$/.test(trimmed)) {
    return 'invalid';
  }
  const value = Number(trimmed);
  if (!Number.isInteger(value) || value < 1 || value > 1440) {
    return 'invalid';
  }
  return value;
}

export function parseMetadataFilters(values: MetadataFilterValues): ParsedMetadataFilters {
  const errors: SummaryError[] = [];

  const parsedYearFrom = parseYearField(values.yearFrom);
  const parsedYearTo = parseYearField(values.yearTo);
  if (parsedYearFrom === 'invalid') {
    errors.push({ id: 'year-from', text: 'Enter a release year between 0 and 9999.' });
  }
  if (parsedYearTo === 'invalid') {
    errors.push({ id: 'year-to', text: 'Enter a release year between 0 and 9999.' });
  }
  const yearRangeInvalid =
    typeof parsedYearFrom === 'number' &&
    typeof parsedYearTo === 'number' &&
    parsedYearFrom > parsedYearTo;
  if (yearRangeInvalid) {
    errors.push({ id: 'year-from', text: 'The "from" year must not be after the "to" year.' });
  }
  const yearInvalid =
    parsedYearFrom === 'invalid' || parsedYearTo === 'invalid' || yearRangeInvalid;
  const yearFrom = !yearInvalid && typeof parsedYearFrom === 'number' ? parsedYearFrom : null;
  const yearTo = !yearInvalid && typeof parsedYearTo === 'number' ? parsedYearTo : null;
  const requireKnownYear = values.requireKnownYear === true;
  const hasYear = !yearInvalid && (requireKnownYear || yearFrom !== null || yearTo !== null);

  const parsedRuntimeFrom = parseRuntimeField(values.runtimeMin);
  const parsedRuntimeTo = parseRuntimeField(values.runtimeMax);
  if (parsedRuntimeFrom === 'invalid') {
    errors.push({
      id: 'runtime-min',
      text: 'Enter runtime in whole minutes between 1 and 1440.',
    });
  }
  if (parsedRuntimeTo === 'invalid') {
    errors.push({
      id: 'runtime-max',
      text: 'Enter runtime in whole minutes between 1 and 1440.',
    });
  }
  const runtimeRangeInvalid =
    typeof parsedRuntimeFrom === 'number' &&
    typeof parsedRuntimeTo === 'number' &&
    parsedRuntimeFrom > parsedRuntimeTo;
  if (runtimeRangeInvalid) {
    errors.push({
      id: 'runtime-min',
      text: 'The runtime "from" value must not be greater than the "to" value.',
    });
  }
  const runtimeInvalid =
    parsedRuntimeFrom === 'invalid' || parsedRuntimeTo === 'invalid' || runtimeRangeInvalid;
  const runtimeFrom =
    !runtimeInvalid && typeof parsedRuntimeFrom === 'number' ? parsedRuntimeFrom : null;
  const runtimeTo = !runtimeInvalid && typeof parsedRuntimeTo === 'number' ? parsedRuntimeTo : null;
  const hasRuntime = !runtimeInvalid && (runtimeFrom !== null || runtimeTo !== null);

  const genres = [...new Set(values.genres)].sort((a, b) => a - b);
  const hasGenre = genres.length > 0;
  const hasText = (value: string | number | null | undefined): boolean =>
    value !== null && value !== undefined && String(value).trim() !== '';
  const hasInput =
    requireKnownYear ||
    hasText(values.yearFrom) ||
    hasText(values.yearTo) ||
    hasText(values.runtimeMin) ||
    hasText(values.runtimeMax) ||
    values.genres.length > 0;

  return {
    yearFrom,
    yearTo,
    requireKnownYear,
    runtimeFrom,
    runtimeTo,
    genres,
    errors,
    hasYear,
    hasRuntime,
    hasGenre,
    hasActive: hasYear || hasRuntime || hasGenre,
    hasInput,
  };
}

export interface RuntimeGenreConstraint {
  runtimeFrom: number | null;
  runtimeTo: number | null;
  genres: readonly number[];
}

/**
 * Runtime/genre-only filter check for a single film's metadata. Mirrors
 * `FilterSpec::matches_with_metadata` in `crates/core/src/filters.rs`: missing
 * runtime or genre metadata is excluded while that constraint is active.
 */
export function metadataMatchesRuntimeGenres(
  metadata: FilmMetadata | null | undefined,
  constraint: RuntimeGenreConstraint,
): boolean {
  if (constraint.runtimeFrom !== null || constraint.runtimeTo !== null) {
    const runtime = metadata?.runtime_minutes;
    if (runtime === null || runtime === undefined) {
      return false;
    }
    if (constraint.runtimeFrom !== null && runtime < constraint.runtimeFrom) {
      return false;
    }
    if (constraint.runtimeTo !== null && runtime > constraint.runtimeTo) {
      return false;
    }
  }
  if (constraint.genres.length > 0) {
    const genres = metadata?.genres;
    if (!genres || !genres.some((genre) => constraint.genres.includes(genre.id))) {
      return false;
    }
  }
  return true;
}

export function genreSummary(genres: readonly number[]): string {
  if (genres.length === 0) {
    return 'All genres';
  }
  if (genres.length === 1) {
    return '1 genre selected';
  }
  return `${genres.length} genres selected`;
}

/**
 * Apply parsed filters to a CSV matching row and optional metadata entry.
 * Runtime and genre constraints are inactive when `applyMetadataConstraints`
 * is `false` (metadata not ready, above the limit, or incomplete); the year
 * constraint still applies.
 */
export function matchesMetadataFilters(
  match: { year: number | null; key?: string | null },
  metadata: FilmMetadata | null | undefined,
  filters: ParsedMetadataFilters,
  options?: { applyMetadataConstraints?: boolean },
): boolean {
  if (filters.hasYear) {
    if (match.year === null) {
      return false;
    }
    if (filters.yearFrom !== null && match.year < filters.yearFrom) {
      return false;
    }
    if (filters.yearTo !== null && match.year > filters.yearTo) {
      return false;
    }
  }
  if (options?.applyMetadataConstraints !== false) {
    if (filters.hasRuntime) {
      const runtime = metadata?.runtime_minutes;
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
    if (filters.hasGenre) {
      const genres = metadata?.genres;
      if (!genres || !genres.some((genre) => filters.genres.includes(genre.id))) {
        return false;
      }
    }
  }
  return true;
}
