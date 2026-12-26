import type { GenreRef } from '../core/client';

/**
 * Canonical TMDB movie genres in the same order as
 * `crates/core/tests/fixtures/tmdb_movie_genres.json`.
 */
export const CANONICAL_GENRES: readonly GenreRef[] = Object.freeze([
  { id: 28, name: 'Action' },
  { id: 12, name: 'Adventure' },
  { id: 16, name: 'Animation' },
  { id: 35, name: 'Comedy' },
  { id: 80, name: 'Crime' },
  { id: 99, name: 'Documentary' },
  { id: 18, name: 'Drama' },
  { id: 10751, name: 'Family' },
  { id: 14, name: 'Fantasy' },
  { id: 36, name: 'History' },
  { id: 27, name: 'Horror' },
  { id: 10402, name: 'Music' },
  { id: 9648, name: 'Mystery' },
  { id: 10749, name: 'Romance' },
  { id: 878, name: 'Science Fiction' },
  { id: 10770, name: 'TV Movie' },
  { id: 53, name: 'Thriller' },
  { id: 10752, name: 'War' },
  { id: 37, name: 'Western' },
]);

function byName(a: GenreRef, b: GenreRef): number {
  const left = a.name.toLowerCase();
  const right = b.name.toLowerCase();
  return left < right ? -1 : left > right ? 1 : 0;
}

/** All 19 canonical genres sorted alphabetically for filter checkboxes. */
export const GENRE_OPTIONS: readonly GenreRef[] = Object.freeze(
  [...CANONICAL_GENRES].sort(byName),
);

export function isCanonicalGenreId(id: number): boolean {
  return CANONICAL_GENRES.some((genre) => genre.id === id);
}

export function canonicalGenreName(id: number): string | undefined {
  return CANONICAL_GENRES.find((genre) => genre.id === id)?.name;
}
