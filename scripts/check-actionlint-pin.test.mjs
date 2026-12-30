import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  auditActionlintPin,
  parseActionlintPin,
  upstreamActionlintFindings,
  validateActionlintPin,
} from './check-actionlint-pin.mjs';

const SHA = 'a'.repeat(64);

const VALID_WORKFLOW = [
  'jobs:',
  '  workflows:',
  '    steps:',
  '      - name: Install actionlint',
  '        env:',
  '          ACTIONLINT_VERSION: 1.7.12',
  `          ACTIONLINT_SHA256: ${SHA}`,
  '        run: |',
  '          curl -sSfL "https://github.com/rhysd/actionlint/releases/download/v${ACTIONLINT_VERSION}/actionlint_${ACTIONLINT_VERSION}_linux_amd64.tar.gz" -o "$RUNNER_TEMP/actionlint.tar.gz"',
  '          echo "${ACTIONLINT_SHA256}  $RUNNER_TEMP/actionlint.tar.gz" | sha256sum -c -',
  '',
].join('\n');

test('parses and validates a well-formed actionlint pin', () => {
  const pin = parseActionlintPin(VALID_WORKFLOW);
  assert.deepEqual(pin, { version: '1.7.12', sha256: SHA });
  assert.deepEqual(validateActionlintPin(pin, VALID_WORKFLOW), []);
});

test('reports malformed version, checksum, and unwired download steps', () => {
  const broken = VALID_WORKFLOW.replace('ACTIONLINT_VERSION: 1.7.12', 'ACTIONLINT_VERSION: 1.7')
    .replace(`ACTIONLINT_SHA256: ${SHA}`, 'ACTIONLINT_SHA256: not-a-sha')
    .replace('releases/download/v${ACTIONLINT_VERSION}', 'releases/download/latest')
    .replace('sha256sum -c -', 'cat');
  const pin = parseActionlintPin(broken);
  const rules = validateActionlintPin(pin, broken).map((finding) => finding.rule).sort();
  assert.deepEqual(rules, ['checksum-wiring-missing', 'invalid-sha256', 'invalid-version', 'url-mismatch']);
});

test('reports a missing pin without extra noise', () => {
  const rules = validateActionlintPin({ version: null, sha256: null }, 'jobs: {}').map((finding) => finding.rule);
  assert.deepEqual(rules, ['missing-pin']);
});

test('detects outdated pins and checksum mismatches against upstream', () => {
  const pin = { version: '1.7.12', sha256: SHA };
  const checksums = `${SHA}  actionlint_1.7.12_linux_amd64.tar.gz\n`;
  assert.deepEqual(upstreamActionlintFindings(pin, { latestTag: 'v1.7.12', checksums }), []);

  assert.deepEqual(
    upstreamActionlintFindings(pin, { latestTag: 'v1.8.0', checksums }).map((finding) => finding.rule),
    ['actionlint-outdated'],
  );
  assert.deepEqual(
    upstreamActionlintFindings(pin, { latestTag: 'v1.7.12', checksums: `${'b'.repeat(64)}  actionlint_1.7.12_linux_amd64.tar.gz\n` }).map(
      (finding) => finding.rule,
    ),
    ['checksum-mismatch'],
  );
  assert.deepEqual(
    upstreamActionlintFindings(pin, { latestTag: 'v1.7.12', checksums: 'other  file.tar.gz\n' }).map(
      (finding) => finding.rule,
    ),
    ['checksum-asset-missing'],
  );
});

test('the committed ci.yml pin is internally consistent', () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  assert.deepEqual(auditActionlintPin({ root }).findings, []);
});
