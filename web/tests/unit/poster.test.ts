import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/svelte';
import FilmPoster from '../../src/lib/components/FilmPoster.svelte';
import { POSTER_PALETTE_COUNT, posterPaletteIndex } from '../../src/lib/poster';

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
});
