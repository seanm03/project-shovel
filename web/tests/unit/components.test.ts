import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/svelte';
import ExportGuidance from '../../src/lib/components/ExportGuidance.svelte';
import FileCard from '../../src/lib/components/FileCard.svelte';
import HeroArt from '../../src/lib/components/HeroArt.svelte';
import type { WatchlistStats } from '../../src/lib/core';

const stats: WatchlistStats = {
  row_count: 1,
  valid_row_count: 1,
  unique_film_count: 1,
  duplicates_removed: 0,
  skipped_rows: 0,
  invalid_uri_rows: 0,
  missing_year_rows: 0,
  year_min: 2000,
  year_max: 2000,
  requires_confirmation: false,
  filename_display: 'watchlist.csv',
};

describe('shared components and static copy', () => {
  it('gives HeroArt SVG defs unique ids across instances and variants', () => {
    const first = render(HeroArt, { props: { variant: 'decide' } });
    const second = render(HeroArt, { props: { variant: 'compare' } });
    const third = render(HeroArt, { props: { variant: 'decide' } });
    const containers = [first.container, second.container, third.container];
    const ids = containers.flatMap((container) =>
      Array.from(container.querySelectorAll('svg [id]')).map((element) => element.id),
    );
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
    for (const container of containers) {
      const gradientId = container.querySelector('linearGradient')?.id;
      const patternId = container.querySelector('pattern')?.id;
      const fills = Array.from(container.querySelectorAll('rect')).map(
        (rect) => rect.getAttribute('fill') ?? '',
      );
      expect(gradientId).toBeTruthy();
      expect(patternId).toBeTruthy();
      expect(fills).toContain(`url(#${gradientId})`);
      expect(fills).toContain(`url(#${patternId})`);
    }
  });

  it('renders ExportGuidance with the guidance hook classes and copy', () => {
    const { container } = render(ExportGuidance);
    const guidance = container.querySelector('p.ps-guidance.hint');
    expect(guidance).not.toBeNull();
    expect(guidance?.textContent).toContain('watchlist.csv');
  });

  it('renders the ready status badge in FileCard', () => {
    const file = new File(['x'], 'watchlist.csv', { type: 'text/csv' });
    const { container } = render(FileCard, {
      props: {
        inputId: 'file',
        label: 'Watchlist CSV',
        file,
        status: 'ready',
        stats,
        onfile: vi.fn(),
        onerror: vi.fn(),
        onconfirm: vi.fn(),
      },
    });
    const badge = container.querySelector('.ps-file-status');
    expect(badge?.textContent).toBe('Ready');
  });

  it('states OFL-1.1 font licensing and unofficial affiliation on the landing page', () => {
    const candidates = [
      resolve(process.cwd(), 'index.html'),
      resolve(process.cwd(), 'web', 'index.html'),
    ];
    const path = candidates.find((candidate) => existsSync(candidate));
    expect(path).toBeTruthy();
    const html = readFileSync(path!, 'utf8');
    expect(html).toContain('OFL-1.1');
    expect(html).toContain(
      'not affiliated with, endorsed by, or sponsored by Toolboxd or Letterboxd Limited',
    );
    expect(html).toContain('licenses/FONTS.txt');
  });
});
