import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function fixturePath(name: string): string {
  return fileURLToPath(new URL(`../../../fixtures/csv/${name}`, import.meta.url));
}

export function watchlistPayload(name: string, uploadName = 'watchlist.csv') {
  return {
    name: uploadName,
    mimeType: 'text/csv',
    buffer: readFileSync(fixturePath(name)),
  };
}

export function csvPayload(text: string, uploadName = 'watchlist.csv') {
  return {
    name: uploadName,
    mimeType: 'text/csv',
    buffer: Buffer.from(text, 'utf8'),
  };
}

export function generateCsv(rows: number, prefix = 'Synthetic'): string {
  const lines = ['Date,Name,Year,Letterboxd URI'];
  for (let i = 0; i < rows; i += 1) {
    const year = 1950 + (i % 76);
    lines.push(`2024-01-01,${prefix} Film ${i},${year},https://boxd.it/${prefix}${String(i).padStart(5, '0')}`);
  }
  return `${lines.join('\n')}\n`;
}

export function largeFixturePath(rows: number, prefix = 'synthetic'): string {
  const dir = mkdtempSync(join(tmpdir(), 'project-shovel-'));
  const path = join(dir, `watchlist-${rows}.csv`);
  writeFileSync(path, generateCsv(rows, prefix), 'utf8');
  return path;
}
