import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generateCsv } from './csv';

const tempDirs: string[] = [];

export function cleanupLargeFixtures(): void {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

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

export function largeFixturePath(rows: number, prefix = 'synthetic'): string {
  const dir = mkdtempSync(join(tmpdir(), 'project-shovel-'));
  tempDirs.push(dir);
  const path = join(dir, `watchlist-${rows}.csv`);
  writeFileSync(path, generateCsv(rows, prefix), 'utf8');
  return path;
}
