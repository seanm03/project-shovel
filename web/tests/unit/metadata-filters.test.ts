import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  genreSummary,
  matchesMetadataFilters,
  parseMetadataFilters,
  parseRuntimeField,
  parseYearField,
  type MetadataFilterValues,
} from '../../src/lib/metadata/filters';
import type { FilmMetadata, GenreRef } from '../../src/lib/core';

function genre(id: number, name = 'Action'): GenreRef {
  return { id, name };
}

function meta(runtime_minutes: number | null, genres: GenreRef[] = []): FilmMetadata {
  return { tmdb_id: 1, runtime_minutes, genres };
}

function filters(overrides: Partial<MetadataFilterValues> = {}) {
  return parseMetadataFilters({
    yearFrom: '',
    yearTo: '',
    requireKnownYear: false,
    runtimeMin: '',
    runtimeMax: '',
    genres: [],
    ...overrides,
  });
}

describe('metadata filter parsing', () => {
  it('parses year and runtime fields with blank and boundary handling', () => {
    expect(parseYearField(null)).toBeNull();
    expect(parseYearField(undefined)).toBeNull();
    expect(parseYearField('')).toBeNull();
    expect(parseYearField('   ')).toBeNull();
    expect(parseYearField('0')).toBe(0);
    expect(parseYearField(9999)).toBe(9999);
    expect(parseYearField(' 2001 ')).toBe(2001);
    expect(parseYearField('10000')).toBe('invalid');
    expect(parseYearField('-1')).toBe('invalid');
    expect(parseYearField('2001.5')).toBe('invalid');
    expect(parseYearField('abc')).toBe('invalid');

    expect(parseRuntimeField('')).toBeNull();
    expect(parseRuntimeField(null)).toBeNull();
    expect(parseRuntimeField(0)).toBe('invalid');
    expect(parseRuntimeField('1')).toBe(1);
    expect(parseRuntimeField(1440)).toBe(1440);
    expect(parseRuntimeField(1441)).toBe('invalid');
    expect(parseRuntimeField('1.5')).toBe('invalid');
    expect(parseRuntimeField('90 minutes')).toBe('invalid');
  });

  it('reports inline errors for invalid fields and inverted ranges', () => {
    const years = filters({ yearFrom: '2005', yearTo: '2000' });
    expect(years.errors).toEqual([
      { id: 'year-from', text: 'The "from" year must not be after the "to" year.' },
    ]);
    expect(years.hasYear).toBe(false);
    expect(years.hasActive).toBe(false);
    // Populated-but-invalid input keeps Reset reachable while predicates stay inactive.
    expect(years.hasInput).toBe(true);
    expect(filters().hasInput).toBe(false);
    expect(filters({ requireKnownYear: true }).hasInput).toBe(true);
    expect(filters({ genres: [28] }).hasInput).toBe(true);

    const invalidYear = filters({ yearFrom: 'nope' });
    expect(invalidYear.errors).toEqual([
      { id: 'year-from', text: 'Enter a release year between 0 and 9999.' },
    ]);
    expect(invalidYear.hasYear).toBe(false);
    expect(invalidYear.hasActive).toBe(false);
    expect(invalidYear.hasInput).toBe(true);

    const runtimeRange = filters({ runtimeMin: '120', runtimeMax: '90' });
    expect(runtimeRange.errors).toEqual([
      {
        id: 'runtime-min',
        text: 'The runtime "from" value must not be greater than the "to" value.',
      },
    ]);
    expect(runtimeRange.hasRuntime).toBe(false);
    expect(runtimeRange.hasInput).toBe(true);

    const invalidRuntime = filters({ runtimeMin: '0', runtimeMax: '1441' });
    expect(invalidRuntime.errors).toEqual([
      { id: 'runtime-min', text: 'Enter runtime in whole minutes between 1 and 1440.' },
      { id: 'runtime-max', text: 'Enter runtime in whole minutes between 1 and 1440.' },
    ]);
    expect(invalidRuntime.hasRuntime).toBe(false);
  });

  it('keeps valid sibling categories active when one category is invalid', () => {
    const parsed = filters({
      yearFrom: '2001',
      yearTo: '2003',
      runtimeMin: 'nope',
      genres: [18, 28],
    });
    expect(parsed.errors.map((error) => error.id)).toEqual(['runtime-min']);
    expect(parsed.hasYear).toBe(true);
    expect(parsed.runtimeFrom).toBeNull();
    expect(parsed.runtimeTo).toBeNull();
    expect(parsed.hasRuntime).toBe(false);
    expect(parsed.hasGenre).toBe(true);
    expect(parsed.hasActive).toBe(true);
    expect(parsed.genres).toEqual([18, 28]);
  });

  it('sets active flags for known-year, runtime, and genre selections', () => {
    expect(filters().hasActive).toBe(false);
    const known = filters({ requireKnownYear: true });
    expect(known.hasYear).toBe(true);
    expect(known.yearFrom).toBeNull();
    expect(known.yearTo).toBeNull();
    expect(known.hasActive).toBe(true);
    const runtime = filters({ runtimeMin: '90', runtimeMax: '120' });
    expect(runtime.hasRuntime).toBe(true);
    expect(runtime.runtimeFrom).toBe(90);
    expect(runtime.runtimeTo).toBe(120);
    const genres = filters({ genres: [28, 28, 18] });
    expect(genres.hasGenre).toBe(true);
    expect(genres.genres).toEqual([18, 28]);
    expect(genres.hasActive).toBe(true);
  });

  it('summarizes selected genres', () => {
    expect(genreSummary([])).toBe('All genres');
    expect(genreSummary([28])).toBe('1 genre selected');
    expect(genreSummary([28, 18, 35])).toBe('3 genres selected');
  });
});

describe('metadata filter matching (core parity)', () => {
  it('returns true with no constraints regardless of missing metadata', () => {
    const parsed = filters();
    expect(matchesMetadataFilters({ year: 2000 }, undefined, parsed)).toBe(true);
    expect(matchesMetadataFilters({ year: null }, null, parsed)).toBe(true);
    expect(matchesMetadataFilters({ year: 2000 }, null, parsed)).toBe(true);
  });

  it('applies inclusive year bounds and excludes unknown years while active', () => {
    const parsed = filters({ yearFrom: '1990', yearTo: '1999' });
    expect(matchesMetadataFilters({ year: 1990 }, null, parsed)).toBe(true);
    expect(matchesMetadataFilters({ year: 1999 }, null, parsed)).toBe(true);
    expect(matchesMetadataFilters({ year: 1989 }, null, parsed)).toBe(false);
    expect(matchesMetadataFilters({ year: 2000 }, null, parsed)).toBe(false);
    expect(matchesMetadataFilters({ year: null }, null, parsed)).toBe(false);

    const knownOnly = filters({ requireKnownYear: true });
    expect(matchesMetadataFilters({ year: 2000 }, null, knownOnly)).toBe(true);
    expect(matchesMetadataFilters({ year: null }, null, knownOnly)).toBe(false);
  });

  it('treats runtime bounds as inclusive and excludes missing runtime metadata', () => {
    const parsed = filters({ runtimeMin: '90', runtimeMax: '120' });
    expect(matchesMetadataFilters({ year: 2000 }, meta(90), parsed)).toBe(true);
    expect(matchesMetadataFilters({ year: 2000 }, meta(120), parsed)).toBe(true);
    expect(matchesMetadataFilters({ year: 2000 }, meta(89), parsed)).toBe(false);
    expect(matchesMetadataFilters({ year: 2000 }, meta(121), parsed)).toBe(false);
    expect(matchesMetadataFilters({ year: 2000 }, meta(null), parsed)).toBe(false);
    expect(matchesMetadataFilters({ year: 2000 }, undefined, parsed)).toBe(false);
  });

  it('ORs genres within the selection and ANDs categories', () => {
    const parsed = filters({
      yearFrom: '1990',
      yearTo: '1999',
      runtimeMin: '100',
      runtimeMax: '150',
      genres: [28, 878],
    });
    expect(matchesMetadataFilters({ year: 1999 }, meta(120, [genre(28)]), parsed)).toBe(true);
    expect(matchesMetadataFilters({ year: 1999 }, meta(120, [genre(878)]), parsed)).toBe(true);
    expect(matchesMetadataFilters({ year: 1999 }, meta(120, [genre(35)]), parsed)).toBe(false);
    expect(matchesMetadataFilters({ year: 1999 }, meta(120, []), parsed)).toBe(false);
    expect(matchesMetadataFilters({ year: 1999 }, undefined, parsed)).toBe(false);
    expect(matchesMetadataFilters({ year: 2001 }, meta(120, [genre(28)]), parsed)).toBe(false);
    expect(matchesMetadataFilters({ year: 1999 }, meta(90, [genre(28)]), parsed)).toBe(false);
  });

  it('suppresses only metadata constraints when applyMetadataConstraints is false', () => {
    const parsed = filters({
      yearFrom: '2000',
      yearTo: '2005',
      runtimeMin: '100',
      runtimeMax: '120',
      genres: [28],
    });
    expect(
      matchesMetadataFilters({ year: 2002 }, undefined, parsed, {
        applyMetadataConstraints: false,
      }),
    ).toBe(true);
    expect(
      matchesMetadataFilters({ year: 2002 }, meta(30, [genre(35)]), parsed, {
        applyMetadataConstraints: false,
      }),
    ).toBe(true);
    expect(
      matchesMetadataFilters({ year: 1999 }, meta(110, [genre(28)]), parsed, {
        applyMetadataConstraints: false,
      }),
    ).toBe(false);
    expect(
      matchesMetadataFilters({ year: null }, meta(110, [genre(28)]), parsed, {
        applyMetadataConstraints: false,
      }),
    ).toBe(false);
  });
});

interface ParityCase {
  name: string;
  filters?: {
    year_from?: number | null;
    year_to?: number | null;
    require_known_year?: boolean;
    runtime_from?: number | null;
    runtime_to?: number | null;
    genres?: number[];
  };
  apply_metadata_constraints?: boolean;
  film: { year: number | null };
  metadata: { runtime_minutes: number | null; genres?: number[] } | null;
  expected: boolean;
}

function findParityFixture(): string {
  const candidates = [
    resolve(process.cwd(), '..', 'crates', 'core', 'tests', 'fixtures', 'group_metadata_filter_parity.json'),
    resolve(process.cwd(), 'crates', 'core', 'tests', 'fixtures', 'group_metadata_filter_parity.json'),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) {
    throw new Error('group_metadata_filter_parity.json fixture not found');
  }
  return path;
}

// Shared cross-language parity fixture evaluated by both this suite and the
// Rust core test in crates/core/tests/group_filter_parity.rs.
describe('Group metadata filter cross-language parity fixture', () => {
  const fixture = JSON.parse(readFileSync(findParityFixture(), 'utf8')) as {
    cases: ParityCase[];
  };

  it('covers a substantial matrix of year, runtime, and genre cases', () => {
    expect(fixture.cases.length).toBeGreaterThanOrEqual(20);
    expect(new Set(fixture.cases.map((item) => item.name)).size).toBe(fixture.cases.length);
  });

  it.each(fixture.cases.map((item) => [item.name, item] as const))(
    'matches the core predicate: %s',
    (_name, item) => {
      const filters = item.filters ?? {};
      const parsed = parseMetadataFilters({
        yearFrom: filters.year_from ?? '',
        yearTo: filters.year_to ?? '',
        requireKnownYear: filters.require_known_year ?? false,
        runtimeMin: filters.runtime_from ?? '',
        runtimeMax: filters.runtime_to ?? '',
        genres: filters.genres ?? [],
      });
      expect(parsed.errors).toEqual([]);
      const metadata: FilmMetadata | null = item.metadata
        ? {
            tmdb_id: 1,
            runtime_minutes: item.metadata.runtime_minutes,
            genres: (item.metadata.genres ?? []).map((id) => ({ id, name: `Genre ${id}` })),
          }
        : null;
      const actual = matchesMetadataFilters({ year: item.film.year }, metadata, parsed, {
        applyMetadataConstraints: item.apply_metadata_constraints !== false,
      });
      expect(actual).toBe(item.expected);
    },
  );
});
