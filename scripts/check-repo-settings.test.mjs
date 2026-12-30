import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GITHUB_ACTIONS_INTEGRATION_ID,
  repositoryFindings,
  rulesetFindings,
  validateExpectedSettings,
} from './check-repo-settings.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXPECTED = JSON.parse(readFileSync(join(ROOT, '.github/repo-settings.json'), 'utf8'));

function liveRuleset(overrides = {}) {
  return {
    name: 'main-branch-protection',
    enforcement: 'active',
    rules: [
      { type: 'deletion' },
      { type: 'non_fast_forward' },
      { type: 'required_linear_history' },
      {
        type: 'required_status_checks',
        parameters: {
          strict_required_status_checks_policy: true,
          required_status_checks: EXPECTED.ruleset.requiredStatusChecks.map((context) => ({
            context,
            integration_id: GITHUB_ACTIONS_INTEGRATION_ID,
          })),
        },
      },
    ],
    ...overrides,
  };
}

test('the committed manifest is well formed', () => {
  assert.deepEqual(validateExpectedSettings(EXPECTED), []);
});

test('passes when the live ruleset and repository match the manifest', () => {
  assert.deepEqual(rulesetFindings(EXPECTED.ruleset, liveRuleset()), []);
  assert.deepEqual(repositoryFindings(EXPECTED, { default_branch: 'main', allow_auto_merge: true }), []);
});

test('reports a missing ruleset and repository drift', () => {
  assert.deepEqual(
    rulesetFindings(EXPECTED.ruleset, undefined).map((finding) => finding.rule),
    ['ruleset-missing'],
  );
  assert.deepEqual(
    repositoryFindings(EXPECTED, { default_branch: 'master', allow_auto_merge: false }).map((finding) => finding.rule),
    ['default-branch-mismatch', 'auto-merge-mismatch'],
  );
});

test('reports a dropped required check, strict-mode drift, and a non-Actions integration', () => {
  const drifted = liveRuleset();
  const parameters = drifted.rules.find((rule) => rule.type === 'required_status_checks').parameters;
  parameters.strict_required_status_checks_policy = false;
  parameters.required_status_checks = parameters.required_status_checks
    .filter((check) => check.context !== 'dependency-review')
    .map((check, index) => (index === 0 ? { ...check, integration_id: 1 } : check));
  const byRule = Object.fromEntries(
    rulesetFindings(EXPECTED.ruleset, drifted).map((finding) => [finding.rule, finding.detail]),
  );
  assert.match(byRule['required-checks-mismatch'], /dependency-review/);
  assert.equal(byRule['strict-status-checks-mismatch'], 'expected true, live false');
  assert.ok(byRule['required-check-integration-mismatch']);
});

test('reports enforcement and rule-type drift', () => {
  const drifted = liveRuleset({ enforcement: 'disabled', rules: [{ type: 'deletion' }] });
  const rules = rulesetFindings(EXPECTED.ruleset, drifted).map((finding) => finding.rule).sort();
  assert.deepEqual(rules, [
    'required-checks-mismatch',
    'ruleset-enforcement-mismatch',
    'ruleset-rules-mismatch',
    'strict-status-checks-mismatch',
  ]);
});
