import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CANONICAL_GENRES,
  GENRE_OPTIONS,
  canonicalGenreName,
  isCanonicalGenreId,
} from '../../src/lib/metadata/genres';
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
