#!/usr/bin/env node
/**
 * Install the local git hooks used by the architecture-doc workflow.
 * The hook is not tracked by git; run this after a fresh clone.
 */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const hook = [
  '#!/bin/sh',
  '# Local reminder: keep the gitignored project-architecture-doc.md in sync with HEAD.',
  '# Installed by `node scripts/install-git-hooks.mjs`; re-run it after a fresh clone.',
  'root="$(git rev-parse --show-toplevel)" || exit 0',
  'command -v node >/dev/null 2>&1 || exit 0',
  'node "$root/scripts/check-architecture-doc.mjs" || true',
  '',
].join('\n');

const hooksDir = resolve(
  root,
  execFileSync('git', ['rev-parse', '--git-path', 'hooks'], {
    cwd: root,
    encoding: 'utf8',
  }).trim(),
);
const hookPath = resolve(hooksDir, 'post-commit');

mkdirSync(hooksDir, { recursive: true });
writeFileSync(hookPath, hook, 'utf8');
try {
  chmodSync(hookPath, 0o755);
} catch {
  // Windows filesystems do not use POSIX permission bits.
}

console.log(`Installed post-commit hook at ${hookPath}`);
console.log('It runs `node scripts/check-architecture-doc.mjs` after every commit.');
