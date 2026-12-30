#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const EXPECTED_SETTINGS_RELATIVE_PATH = '.github/repo-settings.json';
export const GITHUB_ACTIONS_INTEGRATION_ID = 15368;

export function readExpectedSettings(root) {
  const path = join(root, EXPECTED_SETTINGS_RELATIVE_PATH);
  if (!existsSync(path)) {
    return null;
  }
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function validateExpectedSettings(expected) {
  const findings = [];
  const add = (rule, detail) => findings.push({ rule, detail });
  if (!expected || typeof expected !== 'object') {
    add('invalid-settings', 'expected an object');
    return findings;
  }
  if (typeof expected.defaultBranch !== 'string' || !expected.defaultBranch) {
    add('invalid-settings', 'defaultBranch is required');
  }
  if (typeof expected.autoMerge !== 'boolean') {
    add('invalid-settings', 'autoMerge must be a boolean');
  }
  const ruleset = expected.ruleset ?? {};
  if (typeof ruleset.name !== 'string' || !ruleset.name) {
    add('invalid-settings', 'ruleset.name is required');
  }
  if (!Array.isArray(ruleset.rules) || ruleset.rules.length === 0) {
    add('invalid-settings', 'ruleset.rules must list rule types');
  }
  if (!Array.isArray(ruleset.requiredStatusChecks) || ruleset.requiredStatusChecks.length === 0) {
    add('invalid-settings', 'ruleset.requiredStatusChecks must list check contexts');
  }
  return findings;
}

export function repositoryFindings(expected, liveRepo) {
  const findings = [];
  const add = (rule, detail) => findings.push({ rule, detail });
  if (liveRepo.default_branch !== expected.defaultBranch) {
    add('default-branch-mismatch', `expected ${expected.defaultBranch}, live ${liveRepo.default_branch}`);
  }
  if (Boolean(liveRepo.allow_auto_merge) !== expected.autoMerge) {
    add('auto-merge-mismatch', `expected ${expected.autoMerge}, live ${Boolean(liveRepo.allow_auto_merge)}`);
  }
  return findings;
}

export function rulesetFindings(expected, liveRuleset) {
  const findings = [];
  const add = (rule, detail) => findings.push({ rule, detail });
  if (!liveRuleset) {
    add('ruleset-missing', expected.name);
    return findings;
  }
  if (liveRuleset.name !== expected.name) {
    add('ruleset-name-mismatch', `expected ${expected.name}, live ${liveRuleset.name}`);
  }
  if (liveRuleset.enforcement !== expected.enforcement) {
    add('ruleset-enforcement-mismatch', `expected ${expected.enforcement}, live ${liveRuleset.enforcement}`);
  }

  const liveRules = (liveRuleset.rules ?? []).map((rule) => rule.type).sort();
  const expectedRules = [...expected.rules].sort();
  if (JSON.stringify(liveRules) !== JSON.stringify(expectedRules)) {
    add('ruleset-rules-mismatch', `expected ${expectedRules.join(', ')}, live ${liveRules.join(', ')}`);
  }

  const statusRule = (liveRuleset.rules ?? []).find((rule) => rule.type === 'required_status_checks');
  const parameters = statusRule?.parameters ?? {};
  const liveChecks = parameters.required_status_checks ?? [];
  const liveContexts = liveChecks.map((check) => check.context).sort();
  const expectedContexts = [...expected.requiredStatusChecks].sort();
  if (JSON.stringify(liveContexts) !== JSON.stringify(expectedContexts)) {
    add(
      'required-checks-mismatch',
      `expected ${expectedContexts.join(', ')}, live ${liveContexts.join(', ') || '(none)'}`,
    );
  }
  for (const check of liveChecks) {
    if (check.integration_id !== GITHUB_ACTIONS_INTEGRATION_ID) {
      add('required-check-integration-mismatch', `${check.context} -> ${check.integration_id}`);
    }
  }
  if (Boolean(parameters.strict_required_status_checks_policy) !== expected.strictRequiredStatusChecks) {
    add(
      'strict-status-checks-mismatch',
      `expected ${expected.strictRequiredStatusChecks}, live ${Boolean(parameters.strict_required_status_checks_policy)}`,
    );
  }
  return findings;
}

export function auditRepoSettings({ root, live }) {
  const expected = readExpectedSettings(root);
  if (!expected) {
    return [{ rule: 'missing-expected-settings', detail: EXPECTED_SETTINGS_RELATIVE_PATH }];
  }
  const staticFindings = validateExpectedSettings(expected);
  if (staticFindings.length > 0 || !live) {
    return staticFindings;
  }
  const ruleset = (live.rulesets ?? []).find((entry) => entry.name === expected.ruleset.name);
  return [
    ...repositoryFindings(expected, live.repository ?? {}),
    ...rulesetFindings(expected.ruleset, ruleset),
  ];
}

function ghApi(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8' }));
}

function fetchLive(repository) {
  return {
    repository: ghApi(`repos/${repository}`),
    rulesets: ghApi(`repos/${repository}/rulesets`).map((ruleset) => ghApi(`repos/${repository}/rulesets/${ruleset.id}`)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const rootArg = args.find((arg) => arg.startsWith('--root='));
  const repositoryArg = args.find((arg) => arg.startsWith('--repository='));
  const root = rootArg ? rootArg.slice('--root='.length) : process.cwd();
  if (!args.includes('--live')) {
    console.error('check-repo-settings: pass --live to compare against the repository (requires gh admin access).');
    process.exit(2);
  }
  const repository = repositoryArg
    ? repositoryArg.slice('--repository='.length)
    : process.env.GITHUB_REPOSITORY || 'seanm03/project-shovel';
  const findings = auditRepoSettings({ root, live: fetchLive(repository) });
  const messages = [...new Set(findings.map((finding) => `${finding.rule}${finding.detail ? ` (${finding.detail})` : ''}`))].sort();
  if (messages.length > 0) {
    for (const message of messages) {
      console.error(`check-repo-settings: ${message}`);
    }
    console.error(`check-repo-settings: ${messages.length} finding(s).`);
    process.exit(1);
  }
  console.log(`check-repo-settings: ${repository} matches ${EXPECTED_SETTINGS_RELATIVE_PATH}.`);
}
