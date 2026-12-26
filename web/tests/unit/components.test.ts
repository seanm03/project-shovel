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

function findRepoFile(...segments: string[]) {
  const candidates = [
    resolve(process.cwd(), ...segments),
    resolve(process.cwd(), 'web', ...segments),
    resolve(process.cwd(), '..', ...segments),
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  if (!path) {
    throw new Error(`missing test fixture: ${segments.join('/')}`);
  }
  return path;
}

describe('shared components and static copy', () => {
  it('gives HeroArt unique pattern ids and variant-specific reel, die, and ribbon structure', () => {
    const first = render(HeroArt, { props: { variant: 'decide' } });
    const second = render(HeroArt, { props: { variant: 'compare' } });
    const third = render(HeroArt, { props: { variant: 'decide' } });
    const containers = [first.container, second.container, third.container];
    const ids = containers.flatMap((container) =>
      Array.from(container.querySelectorAll('svg [id]')).map((element) => element.id),
    );
    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    for (const container of containers) {
      const patternId = container.querySelector('pattern')?.id;
      expect(patternId).toMatch(/^ps-sprocket-(decide|compare)-/);
      expect(container.querySelectorAll('linearGradient')).toHaveLength(0);
      const art = container.querySelector('.ps-hero__art');
      expect(art?.getAttribute('aria-hidden')).toBe('true');
      expect(container.querySelector('.ps-hero__art > .ps-hero__dots')).not.toBeNull();
      const svg = container.querySelector('svg.ps-hero-art__svg');
      expect(svg?.getAttribute('aria-hidden')).toBe('true');
      expect(svg?.getAttribute('focusable')).toBe('false');
      const fills = Array.from(container.querySelectorAll('rect')).map(
        (rect) => rect.getAttribute('fill') ?? '',
      );
      expect(fills).toContain(`url(#${patternId})`);
      expect(container.querySelectorAll('.ps-hero-art__ribbon')).toHaveLength(1);
      expect(container.querySelectorAll('.ps-hero-art__frame, .ps-hero-art__stop')).toHaveLength(0);
    }
    const [decide, compare] = containers;
    expect(decide.querySelectorAll('.ps-hero-art__reel')).toHaveLength(1);
    expect(decide.querySelectorAll('.ps-hero-art__dice')).toHaveLength(1);
    expect(decide.querySelectorAll('.ps-hero-art__accent')).toHaveLength(0);
    expect(compare.querySelectorAll('.ps-hero-art__reel')).toHaveLength(2);
    expect(compare.querySelectorAll('.ps-hero-art__dice')).toHaveLength(0);
    expect(compare.querySelectorAll('.ps-hero-art__accent')).toHaveLength(1);
  });

  it('ships one identical decorative garden spade mark in every header copy', () => {
    const copies = [
      findRepoFile('index.html'),
      findRepoFile('404.html'),
      findRepoFile('src', 'lib', 'components', 'AppShell.svelte'),
    ];
    const markPattern = /<svg class="brand-mark"[\s\S]*?<\/svg>/g;
    const marks = copies.map((path) => {
      const content = readFileSync(path, 'utf8');
      const matches = content.match(markPattern) ?? [];
      expect(matches, path).toHaveLength(1);
      expect(content).toContain('<span class="brand-wordmark">Project Shovel</span>');
      expect(content).toContain('<span class="badge">Unofficial</span>');
      return matches[0];
    });
    expect(new Set(marks).size).toBe(1);
    const [mark] = marks;
    expect(mark).toContain('aria-hidden="true"');
    expect(mark).toContain('focusable="false"');
    for (const className of ['grip', 'shaft', 'head', 'ridge', 'soil']) {
      expect(mark).toContain(`class="brand-mark__${className}"`);
    }
    expect(mark).not.toMatch(/brand-mark__(?:frame|blade|handle|notch)/);

    const shellCss = readFileSync(findRepoFile('src', 'styles', 'shell.css'), 'utf8');
    for (const className of ['grip', 'shaft', 'head', 'ridge', 'soil']) {
      expect(shellCss).toContain(`.brand-mark__${className}`);
    }
    expect(shellCss).not.toMatch(/\.brand-mark__(?:frame|blade|handle|notch)/);
  });

  it('keeps one landing choice surface in a Tools nav with no header tool nav', () => {
    const html = readFileSync(findRepoFile('index.html'), 'utf8');
    const header = html.match(/<header class="site-header">[\s\S]*?<\/header>/)?.[0] ?? '';
    expect(header).not.toContain('<nav');
    expect(header).toContain('class="brand-mark"');
    expect(html).not.toContain('ps-hero__actions');
    expect(html).not.toContain('Two ways to pick');
    expect(html).not.toContain('title filters');
    expect(html).toContain('<nav class="ps-tool-grid ps-hero__tools" aria-label="Tools">');
    expect(html.match(/href="\.\/random\/"/g)).toHaveLength(1);
    expect(html.match(/href="\.\/group\/"/g)).toHaveLength(1);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('<h2>Random Movie Picker</h2>');
    expect(html).toContain('<h2>Group Watchlist Picker</h2>');
    expect(html.match(/<script\b/g)).toBeNull();
  });

  it('syncs the landing inline hero art with the decide variant and dot layer', () => {
    const html = readFileSync(findRepoFile('index.html'), 'utf8');
    const heroSvelte = readFileSync(findRepoFile('src', 'lib', 'components', 'HeroArt.svelte'), 'utf8');
    const sharedGeometry = [
      'transform="rotate(-16 826 240)"',
      'x="596" y="214" width="460" height="52" rx="10"',
      'cx="770" cy="164" r="70"',
      'M770 94v140M700 164h140M720 114l100 100M820 114 720 214"',
      'transform="rotate(12 880 288)"',
      'x="838" y="246" width="84" height="84" rx="14"',
    ];
    for (const snippet of sharedGeometry) {
      expect(html).toContain(snippet);
      expect(heroSvelte).toContain(snippet);
    }
    expect(html).toContain('class="ps-hero__dots"');
    expect(html).toContain('id="ps-sprocket-landing"');
    expect(html).not.toContain('ps-hero-art__frame');
    expect(html).not.toContain('ps-hero-art__stop');
    expect(html).not.toContain('linearGradient');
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
