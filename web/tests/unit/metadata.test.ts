import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { FakeCoreClient, type MetadataEnrichResponse } from '../../src/lib/core';
import {
  CANONICAL_GENRES,
  GENRE_OPTIONS,
  canonicalGenreName,
  isCanonicalGenreId,
} from '../../src/lib/metadata/genres';
import { deriveDedupeKey, deriveResultKeys, normalizeTitleForKey } from '../../src/lib/metadata/keys';
import { isAllowedPosterUrl } from '../../src/lib/poster';

function findFixture(): string {
  const candidates = [
    resolve(process.cwd(), '..', 'crates', 'core', 'tests', 'fixtures', 'tmdb_movie_genres.json'),
    resolve(process.cwd(), 'crates', 'core', 'tests', 'fixtures', 'tmdb_movie_genres.json'),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) {
    throw new Error('tmdb_movie_genres.json fixture not found');
  }
  return path;
}

describe('canonical metadata genres', () => {
  it('matches the core genre fixture exactly and exposes an alphabetically sorted UI list', () => {
    const fixture = JSON.parse(readFileSync(findFixture(), 'utf8')) as Array<{
      id: number;
      name: string;
    }>;
    expect(CANONICAL_GENRES).toEqual(fixture);
    expect(CANONICAL_GENRES).toHaveLength(19);
    expect(new Set(CANONICAL_GENRES.map((genre) => genre.id)).size).toBe(19);
    const sorted = [...fixture].sort((a, b) => {
      const left = a.name.toLowerCase();
      const right = b.name.toLowerCase();
      return left < right ? -1 : left > right ? 1 : 0;
    });
    expect(GENRE_OPTIONS.map((genre) => genre.id)).toEqual(sorted.map((genre) => genre.id));
    expect([...GENRE_OPTIONS].sort((a, b) => a.id - b.id)).toEqual([...CANONICAL_GENRES].sort((a, b) => a.id - b.id));
    expect(GENRE_OPTIONS[0].name).toBe('Action');
    expect(GENRE_OPTIONS[GENRE_OPTIONS.length - 1].name).toBe('Western');
  });

  it('looks up canonical IDs and names', () => {
    expect(isCanonicalGenreId(878)).toBe(true);
    expect(isCanonicalGenreId(999_999)).toBe(false);
    expect(canonicalGenreName(10770)).toBe('TV Movie');
    expect(canonicalGenreName(1)).toBeUndefined();
  });
});

describe('dedupe key derivation', () => {
  it('normalizes titles like the core fallback key', () => {
    expect(normalizeTitleForKey('  WALL·E  ')).toBe('wall·e');
    expect(normalizeTitleForKey('Ame\u0301lie')).toBe('amélie');
    expect(normalizeTitleForKey('  A   B  ')).toBe('a b');
  });

  it('matches Rust whitespace semantics for U+0085 and U+FEFF', () => {
    expect(normalizeTitleForKey('A\u0085B')).toBe('a b');
    expect(normalizeTitleForKey('\u0085  Dune  \u0085')).toBe('dune');
    expect(normalizeTitleForKey('\uFEFFDune\uFEFF')).toBe('dune');
    expect(normalizeTitleForKey('Dune\uFEFFPart')).toBe('dune\uFEFFpart');
    expect(deriveDedupeKey({ title: 'Dune\u0085Part', year: 2021, letterboxd_uri: null })).toBe(
      'title:dune part|2021',
    );
  });

  it('derives URI keys and title/year fallback keys', () => {
    expect(deriveDedupeKey({ title: 'First Light', year: 2001, letterboxd_uri: 'https://boxd.it/aa01' })).toBe(
      'boxd:aa01',
    );
    expect(
      deriveDedupeKey({
        title: 'Parasite',
        year: 2019,
        letterboxd_uri: 'https://letterboxd.com/film/Parasite-2019/',
      }),
    ).toBe('film:parasite-2019');
    expect(deriveDedupeKey({ title: '  WALL·E ', year: 2008, letterboxd_uri: 'https://example.test/x' })).toBe(
      'title:wall·e|2008',
    );
    expect(deriveDedupeKey({ title: 'No Year', year: null, letterboxd_uri: null })).toBe('');
  });

  it('matches the FakeCoreClient keys returned by enrichment', async () => {
    const bytes = new TextEncoder().encode(
      'Date,Name,Year,Letterboxd URI\n' +
        '2024-01-01,First Light,2001,https://boxd.it/aa01\n' +
        '2024-01-02,Slug Film,2019,https://letterboxd.com/film/Slug-Film/\n' +
        '2024-01-03,WALL·E,2008,https://example.test/not-letterboxd\n',
    );
    const client = new FakeCoreClient({ metadata: { enabled: true, films: {} } });
    const response: MetadataEnrichResponse = await client.enrichMetadata!(
      { filename: 'watchlist.csv', bytes },
      { filters: {} },
    );
    expect(response.films.map((film) => film.key)).toEqual([
      'boxd:aa01',
      'film:slug-film',
      'title:wall·e|2008',
    ]);
    const results = response.films.map((film) => ({
      title: film.title,
      year: film.year,
      letterboxd_uri:
        film.key === 'boxd:aa01'
          ? 'https://boxd.it/aa01'
          : film.key === 'film:slug-film'
            ? 'https://letterboxd.com/film/Slug-Film/'
            : 'https://example.test/not-letterboxd',
    }));
    expect(deriveResultKeys(results)).toEqual(response.films.map((film) => film.key));
  });
});

describe('poster URL allowlist', () => {
  it('accepts only HTTPS TMDB poster URLs under /t/p/', () => {
    expect(isAllowedPosterUrl('https://image.tmdb.org/t/p/w500/abc.jpg')).toBe(true);
    expect(isAllowedPosterUrl('https://image.tmdb.org/t/p/w342/abc.jpg')).toBe(true);
    expect(isAllowedPosterUrl('http://image.tmdb.org/t/p/w500/abc.jpg')).toBe(false);
    expect(isAllowedPosterUrl('https://example.test/t/p/w500/abc.jpg')).toBe(false);
    expect(isAllowedPosterUrl('https://image.tmdb.org/other/abc.jpg')).toBe(false);
    expect(isAllowedPosterUrl('https://user:pass@image.tmdb.org/t/p/w500/abc.jpg')).toBe(false);
    expect(isAllowedPosterUrl('https://image.tmdb.org:444/t/p/w500/abc.jpg')).toBe(false);
    expect(isAllowedPosterUrl('javascript:alert(1)')).toBe(false);
    expect(isAllowedPosterUrl(null)).toBe(false);
    expect(isAllowedPosterUrl('')).toBe(false);
  });
});
