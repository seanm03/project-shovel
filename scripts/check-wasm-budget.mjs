#!/usr/bin/env node
import { existsSync, readFileSync, statSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { WASM_BUDGET } from './guard-shared.mjs';

export const WASM_RAW_BUDGET_BYTES = WASM_BUDGET.raw;
export const WASM_GZIP_BUDGET_BYTES = WASM_BUDGET.gzip;

const candidates = [
  process.env.WASM_PATH,
  'web/public/wasm/toolboxd_wasm_bg.wasm',
  'web/dist/wasm/toolboxd_wasm_bg.wasm',
].filter(Boolean);

const allowMissing = process.argv.includes('--allow-missing');
const artifactPath = candidates.find((candidate) => existsSync(candidate));

if (!artifactPath) {
  const message = `WASM budget check: artifact not found (looked in ${candidates.join(', ')}).`;
  if (allowMissing) {
    console.log(`${message} Skipping because --allow-missing was passed.`);
    process.exit(0);
  }
  console.error(message);
  process.exit(2);
}

const rawBytes = statSync(artifactPath).size;
const gzipBytes = gzipSync(readFileSync(artifactPath), { level: 9 }).length;
const format = (value) => value.toLocaleString('en-US');
const passed = rawBytes <= WASM_RAW_BUDGET_BYTES && gzipBytes <= WASM_GZIP_BUDGET_BYTES;

console.log(
  `WASM budget check: ${artifactPath} is ${format(rawBytes)} B raw (budget <= ${format(
    WASM_RAW_BUDGET_BYTES,
  )} B) and ${format(gzipBytes)} B gzip level 9 (budget <= ${format(WASM_GZIP_BUDGET_BYTES)} B).`,
);

if (!passed) {
  console.error('WASM budget check failed: the WASM artifact exceeds its size guard.');
  process.exit(1);
}
console.log('WASM budget check passed.');
