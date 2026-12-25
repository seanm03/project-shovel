#!/usr/bin/env node
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '..');
const fixturesDir = join(repoRoot, 'fixtures', 'csv');
const fuzzDir = join(repoRoot, 'fuzz');
const parseCorpus = join(fuzzDir, 'corpus', 'parse_watchlist');
const keyCorpus = join(fuzzDir, 'corpus', 'canonical_key');
const KEY_FIXTURES = [
  'uri_variants.csv',
  'slug_uri.csv',
  'unicode_titles.csv',
  'valid_small.csv',
  'formula_injection_titles.csv',
];

function parseCsvLine(line) {
  const fields = [];
  let cell = '';
  let inQuotes = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (inQuotes) {
      if (char === '"' && line[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      fields.push(cell);
      cell = '';
    } else {
      cell += char;
    }
  }
  fields.push(cell);
  return fields;
}

for (const target of [parseCorpus, keyCorpus]) {
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
}

let parseSeeds = 0;
if (existsSync(fixturesDir)) {
  for (const entry of (await import('node:fs')).readdirSync(fixturesDir)) {
    if (!entry.toLowerCase().endsWith('.csv')) {
      continue;
    }
    cpSync(join(fixturesDir, entry), join(parseCorpus, entry));
    parseSeeds += 1;
  }
}

let keySeeds = 0;
for (const fixture of KEY_FIXTURES) {
  const path = join(fixturesDir, fixture);
  if (!existsSync(path)) {
    continue;
  }
  const lines = readFileSync(path, 'utf8').split(/\r?\n/);
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) {
      continue;
    }
    writeFileSync(join(keyCorpus, `${fixture.replace(/\.csv$/i, '')}-line-${index}.txt`), line, 'utf8');
    keySeeds += 1;
    const fields = parseCsvLine(line);
    for (let fieldIndex = 0; fieldIndex < fields.length; fieldIndex += 1) {
      const value = fields[fieldIndex];
      if (!value.trim()) {
        continue;
      }
      writeFileSync(
        join(keyCorpus, `${fixture.replace(/\.csv$/i, '')}-${index}-${fieldIndex}.txt`),
        value,
        'utf8',
      );
      keySeeds += 1;
    }
  }
}

const REGRESSION_KEY_SEEDS = [
  'https:xn--erHboTTPSqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq:/Mu/B.0xX\u0000W\u030ADXSd000com/',
  'W\u030A',
  '  W\u030A  ',
];
for (const [index, value] of REGRESSION_KEY_SEEDS.entries()) {
  writeFileSync(join(keyCorpus, `regression-${index}.txt`), value, 'utf8');
  keySeeds += 1;
}

console.log(`prepare-fuzz-corpus: seeded ${parseSeeds} parse_watchlist files and ${keySeeds} canonical_key inputs.`);
