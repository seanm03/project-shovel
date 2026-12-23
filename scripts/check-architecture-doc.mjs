#!/usr/bin/env node
/**
 * Check whether the local-only project-architecture-doc.md matches HEAD.
 * Exits 0 when the document's baseline commit equals HEAD, otherwise lists
 * newer commits and exits 1. See .github/copilot-instructions.md.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const docPath = resolve(root, 'project-architecture-doc.md');

function git(args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
}

let doc;
try {
  doc = readFileSync(docPath, 'utf8');
} catch {
  console.error(
    'Architecture doc check: project-architecture-doc.md is missing at the repository root.',
  );
  process.exit(1);
}

const match = doc.match(/^\|\s*Baseline commit\s*\|\s*`([0-9a-f]{7,40})`/m);
if (!match) {
  console.error(
    'Architecture doc check: no `Baseline commit` row with a commit hash found in project-architecture-doc.md.',
  );
  process.exit(1);
}

const baseline = match[1];
let baselineFull;
let head;
try {
  baselineFull = git(['rev-parse', '--verify', `${baseline}^{commit}`]);
  head = git(['rev-parse', 'HEAD']);
} catch {
  console.error(
    `Architecture doc check: cannot resolve baseline commit "${baseline}" or HEAD in this repository.`,
  );
  process.exit(1);
}

if (baselineFull === head) {
  console.log(`Architecture doc is up to date at ${head.slice(0, 7)}.`);
  process.exit(0);
}

const commits = git(['log', '--oneline', `${baselineFull}..HEAD`]);
console.error(
  `Architecture doc is stale: baseline ${baselineFull.slice(0, 7)} but HEAD is ${head.slice(0, 7)}.`,
);
if (commits) {
  console.error('Commits not yet reflected in project-architecture-doc.md:');
  console.error(
    commits
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n'),
  );
}
console.error(
  'Update the document (baseline commit, affected sections, Change Log), then re-run this check.',
);
process.exit(1);
