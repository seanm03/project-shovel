import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/svelte';
import FilmMonogram from '../../src/lib/components/FilmMonogram.svelte';
import FilmPoster from '../../src/lib/components/FilmPoster.svelte';
import ResultsTable from '../../src/lib/components/ResultsTable.svelte';
import {
  GROUP_MONOGRAM_ROW_THRESHOLD,
  POSTER_PALETTE_COUNT,
  monogramInitials,
  posterPaletteIndex,
  shouldUseMonogram,
} from '../../src/lib/poster';
import { GROUP_TABLE_PAGINATION_THRESHOLD } from '../../src/lib/pagination';

describe('large-table thresholds', () => {
  it('keeps the monogram and pagination thresholds identical', () => {
    expect(GROUP_MONOGRAM_ROW_THRESHOLD).toBe(GROUP_TABLE_PAGINATION_THRESHOLD);
    expect(shouldUseMonogram(GROUP_MONOGRAM_ROW_THRESHOLD)).toBe(false);
    expect(shouldUseMonogram(GROUP_MONOGRAM_ROW_THRESHOLD + 1)).toBe(true);
  });
});

describe('posterPaletteIndex', () => {
  it('matches the deterministic FNV-1a reference values', () => {
    expect(posterPaletteIndex('Amélie', 2001)).toBe(5);
    expect(posterPaletteIndex('千と千尋の神隠し', 2001)).toBe(2);
    expect(posterPaletteIndex('🎬 Synthetic Emoji', 2020)).toBe(0);
    expect(posterPaletteIndex('فيلم اصطناعي', 2010)).toBe(3);
    expect(posterPaletteIndex('סרט סינתטי', 2011)).toBe(1);
    expect(posterPaletteIndex('A'.repeat(200), 2000)).toBe(5);
    expect(posterPaletteIndex('', null)).toBe(7);
  });

  it('normalizes Unicode, case, and surrounding whitespace', () => {
    const composed = 'Amélie';
    const decomposed = 'Ame\u0301lie';
    expect(posterPaletteIndex(decomposed, 2001)).toBe(posterPaletteIndex(composed, 2001));
    expect(posterPaletteIndex('  AMÉLIE  ', 2001)).toBe(posterPaletteIndex(composed, 2001));
  });

  it('always returns an integer palette index inside the finite palette range', () => {
    for (const [title, year] of [
      ['Alpha', 1999],
      ['Beta', null],
      ['日本語のタイトル', 2024],
      ['Long title '.repeat(40), 0],
      ['', 9999],
    ] as Array<[string, number | null]>) {
      const index = posterPaletteIndex(title, year);
      expect(Number.isInteger(index)).toBe(true);
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(POSTER_PALETTE_COUNT);
    }
  });
});

describe('FilmPoster', () => {
  it('renders a decorative CSS/HTML placeholder without img, svg, or inline styles', () => {
    const { container } = render(FilmPoster, { props: { title: 'Amélie', year: 2001 } });
    const poster = container.querySelector('.film-poster');
    expect(poster).not.toBeNull();
    expect(poster?.getAttribute('aria-hidden')).toBe('true');
    expect(poster?.getAttribute('data-poster-palette')).toBe('5');
    expect(poster?.getAttribute('data-poster-variant')).toBe('card');
    expect(poster?.getAttribute('data-poster-placeholder')).toBe('true');
    expect(poster?.textContent).toContain('Amélie');
    expect(poster?.textContent).toContain('2001');
    expect(poster?.querySelector('.film-poster__kicker')).toBeNull();
    expect(poster?.textContent).not.toContain('Watchlist');
    expect(poster?.querySelector('img, svg')).toBeNull();
    expect(container.querySelector('[style]')).toBeNull();
  });

  it('renders honest fallbacks for unknown years, empty titles, and thumbnails', () => {
    const { container } = render(FilmPoster, {
      props: { title: '   ', year: null, variant: 'thumb' },
    });
    const poster = container.querySelector('.film-poster');
    expect(poster?.getAttribute('data-poster-variant')).toBe('thumb');
    expect(poster?.querySelector('.film-poster__title')?.textContent).toBe('—');
    expect(poster?.querySelector('.film-poster__year')?.textContent).toBe('—');
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('renders an allowlisted poster image with decorative attributes and eager/lazy loading', () => {
    const { container } = render(FilmPoster, {
      props: {
        title: 'First Light',
        year: 2001,
        posterUrl: 'https://image.tmdb.org/t/p/w500/abc.jpg',
        eager: true,
      },
    });
    const poster = container.querySelector('.film-poster');
    expect(poster?.getAttribute('data-poster-image')).toBe('true');
    expect(poster?.getAttribute('data-poster-placeholder')).toBeNull();
    expect(poster?.getAttribute('aria-hidden')).toBe('true');
    const img = container.querySelector<HTMLImageElement>('img.film-poster__image');
    expect(img).not.toBeNull();
    expect(img?.getAttribute('src')).toBe('https://image.tmdb.org/t/p/w500/abc.jpg');
    expect(img?.getAttribute('alt')).toBe('');
    expect(img?.getAttribute('loading')).toBe('eager');
    expect(img?.getAttribute('decoding')).toBe('async');
    expect(img?.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(container.querySelector('[style]')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();

    const lazy = render(FilmPoster, {
      props: { title: 'Second Wind', year: 2002, posterUrl: 'https://image.tmdb.org/t/p/w500/def.jpg' },
    });
    expect(lazy.container.querySelector('img')?.getAttribute('loading')).toBe('lazy');
  });

  it('swaps back to the deterministic poster when the image errors', async () => {
    const { container } = render(FilmPoster, {
      props: {
        title: 'First Light',
        year: 2001,
        posterUrl: 'https://image.tmdb.org/t/p/w500/abc.jpg',
      },
    });
    const img = container.querySelector('img');
    expect(img).not.toBeNull();
    await fireEvent.error(img!);
    await Promise.resolve();
    expect(container.querySelector('img')).toBeNull();
    const fallback = container.querySelector('.film-poster');
    expect(fallback?.getAttribute('data-poster-placeholder')).toBe('true');
    expect(fallback?.getAttribute('data-poster-palette')).toBe('2');
    expect(fallback?.textContent).toContain('First Light');
    expect(fallback?.textContent).toContain('2001');
  });

  it('ignores non-allowlisted poster URLs and keeps the fallback', () => {
    for (const posterUrl of [
      'http://image.tmdb.org/t/p/w500/abc.jpg',
      'https://example.test/t/p/w500/abc.jpg',
      'https://image.tmdb.org/t/p/w780/abc.jpg',
      'javascript:alert(1)',
      '',
    ]) {
      const { container, unmount } = render(FilmPoster, {
        props: { title: 'Fallback Film', year: 2000, posterUrl },
      });
      expect(container.querySelector('img')).toBeNull();
      expect(container.querySelector('.film-poster')?.getAttribute('data-poster-placeholder')).toBe('true');
      unmount();
    }
  });
});

describe('FilmMonogram', () => {
  it('switches to monograms only above the 1,000-row threshold', () => {
    expect(GROUP_MONOGRAM_ROW_THRESHOLD).toBe(1000);
    expect(shouldUseMonogram(0)).toBe(false);
    expect(shouldUseMonogram(1000)).toBe(false);
    expect(shouldUseMonogram(1001)).toBe(true);
    expect(shouldUseMonogram(10_000)).toBe(true);
  });

  it('derives deterministic initials for latin, unicode, and empty titles', () => {
    expect(monogramInitials('amélie')).toBe('A');
    expect(monogramInitials('Star Wars')).toBe('SW');
    expect(monogramInitials('千と千尋の神隠し')).toBe('千');
    expect(monogramInitials('🎬 Synthetic Emoji')).toBe('🎬S');
    expect(monogramInitials('   ')).toBe('?');
  });

  it('renders a decorative palette-matched monogram without img, svg, or inline styles', () => {
    const { container } = render(FilmMonogram, { props: { title: 'Amélie', year: 2001 } });
    const monogram = container.querySelector('.film-monogram');
    expect(monogram).not.toBeNull();
    expect(monogram?.getAttribute('aria-hidden')).toBe('true');
    expect(monogram?.getAttribute('data-poster-palette')).toBe('5');
    expect(monogram?.getAttribute('data-poster-monogram')).toBe('true');
    expect(monogram?.textContent).toBe('A');
    expect(container.querySelector('img, svg, [style]')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('uses monograms and the first 500-row page in the results table above 1,000 rows', () => {
    const matches = Array.from({ length: 1001 }, (_, index) => ({
      title: `Film ${index}`,
      year: 2000,
      letterboxd_uri: null,
      overlap_count: 2,
      participants: ['Alice', 'Bob'],
      originalIndex: index,
    }));
    const { container } = render(ResultsTable, {
      props: {
        matches,
        threshold: 2,
        participantCount: 2,
        sortKey: 'overlap',
        sortDir: 'descending',
        ontoggle: () => {},
      },
    });
    expect(container.querySelectorAll('tbody tr')).toHaveLength(500);
    expect(container.querySelectorAll('.film-monogram')).toHaveLength(500);
    expect(container.querySelectorAll('.film-poster')).toHaveLength(0);
    expect(container.querySelector('table caption')?.textContent).toContain(
      'Films that appear in at least 2 of 2 watchlists',
    );
    expect(container.querySelector('table')).not.toBeNull();
    expect(container.querySelector('table img, table svg, table [style]')).toBeNull();
    expect(
      container.querySelector('nav[aria-label="Overlap results pages"] .ps-pagination__status')
        ?.textContent,
    ).toContain('Page 1 of 3');
  });

  it('does not paginate at or below 1,000 rows', () => {
    const matches = Array.from({ length: 1000 }, (_, index) => ({
      title: `Film ${index}`,
      year: 2000,
      letterboxd_uri: null,
      overlap_count: 2,
      participants: ['Alice', 'Bob'],
      originalIndex: index,
    }));
    const { container } = render(ResultsTable, {
      props: {
        matches,
        threshold: 2,
        participantCount: 2,
        sortKey: 'overlap',
        sortDir: 'descending',
        ontoggle: () => {},
      },
    });
    expect(container.querySelectorAll('tbody tr')).toHaveLength(1000);
    expect(container.querySelector('.ps-pagination')).toBeNull();
  });

  it('uses totalCount rather than filtered rows for the monogram threshold', () => {
    const filtered = Array.from({ length: 3 }, (_, index) => ({
      title: `Film ${index}`,
      year: 2000,
      letterboxd_uri: null,
      overlap_count: 2,
      participants: ['Alice', 'Bob'],
      originalIndex: index,
    }));
    const above = render(ResultsTable, {
      props: {
        matches: filtered,
        totalCount: 1001,
        threshold: 2,
        participantCount: 2,
        sortKey: 'overlap',
        sortDir: 'descending',
        ontoggle: () => {},
      },
    });
    expect(above.container.querySelectorAll('.film-monogram')).toHaveLength(3);
    expect(above.container.querySelectorAll('.film-poster')).toHaveLength(0);
    above.unmount();

    const large = Array.from({ length: 1001 }, (_, index) => ({
      title: `Film ${index}`,
      year: 2000,
      letterboxd_uri: null,
      overlap_count: 2,
      participants: ['Alice', 'Bob'],
      originalIndex: index,
    }));
    const below = render(ResultsTable, {
      props: {
        matches: large,
        totalCount: 1000,
        threshold: 2,
        participantCount: 2,
        sortKey: 'overlap',
        sortDir: 'descending',
        ontoggle: () => {},
      },
    });
    expect(below.container.querySelectorAll('.film-monogram')).toHaveLength(0);
    expect(below.container.querySelectorAll('.film-poster')).toHaveLength(500);
  });
});
