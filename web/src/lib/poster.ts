import { GROUP_TABLE_PAGINATION_THRESHOLD } from './pagination';

export const POSTER_PALETTE_COUNT = 8;
export const GROUP_MONOGRAM_ROW_THRESHOLD = GROUP_TABLE_PAGINATION_THRESHOLD;

const TMDB_POSTER_HOST = 'image.tmdb.org';

/** Accepts only server-built HTTPS TMDB poster URLs at fixed sizes. */
export function isAllowedPosterUrl(raw: string | null | undefined): raw is string {
  if (!raw) {
    return false;
  }
  try {
    const url = new URL(raw);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      url.hostname !== TMDB_POSTER_HOST ||
      url.search ||
      url.hash
    ) {
      return false;
    }
    const segments = url.pathname.split('/').filter((segment) => segment.length > 0);
    if (segments.length < 4 || segments[0] !== 't' || segments[1] !== 'p') {
      return false;
    }
    if (segments[2] !== 'w500' && segments[2] !== 'w342') {
      return false;
    }
    return segments
      .slice(3)
      .every((segment) => segment !== '.' && segment !== '..' && /^[A-Za-z0-9._-]+$/.test(segment));
  } catch {
    return false;
  }
}

export function shouldUseMonogram(rowCount: number): boolean {
  return rowCount > GROUP_MONOGRAM_ROW_THRESHOLD;
}

function firstGrapheme(value: string): string {
  const Segmenter = (Intl as unknown as {
    Segmenter?: new (
      locales?: string | string[],
      options?: { granularity: 'grapheme' },
    ) => { segment(input: string): Iterable<{ segment: string }> };
  }).Segmenter;
  if (typeof Segmenter === 'function') {
    const iterator = new Segmenter(undefined, { granularity: 'grapheme' })
      .segment(value)
      [Symbol.iterator]();
    const first = iterator.next();
    if (!first.done && first.value.segment) {
      return first.value.segment;
    }
  }
  return Array.from(value)[0] ?? '';
}

export function monogramInitials(title: string): string {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return '?';
  }
  const first = firstGrapheme(words[0]);
  const second = words.length > 1 ? firstGrapheme(words[1]) : '';
  return `${first}${second}`.toLocaleUpperCase() || '?';
}

export function posterPaletteIndex(title: string, year: number | null): number {
  const normalizedTitle = title.normalize('NFC').trim().toLowerCase();
  const yearPart = year === null ? 'unknown' : String(year);
  const input = `${normalizedTitle}\u0000${yearPart}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % POSTER_PALETTE_COUNT;
}
