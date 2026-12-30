import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  auditActionsPolicies,
  livePolicyFindings,
  parseTriggerEvents,
} from './check-actions-policy.mjs';

const PR_TARGET_WORKFLOW = [
  'name: auto-merge',
  'on:',
  '  pull_request_target:',
  '    branches: [main]',
  'permissions:',
  '  contents: write',
  'jobs: {}',
  '',
].join('\n');

function withFixture(files, run) {
  const root = mkdtempSync(join(tmpdir(), 'actions-policy-'));
  try {
    for (const [relativePath, content] of Object.entries(files)) {
      const fullPath = join(root, relativePath);
      mkdirSync(dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, typeof content === 'string' ? content : JSON.stringify(content));
    }
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const REGISTERED = {
  policies: [
    {
      name: 'auto-merge',
      id: 1,
      workflow: '.github/workflows/auto-merge.yml',
      allowedEvents: ['pull_request_target'],
    },
  ],
};

test('passes a registered pull_request_target workflow with explicit permissions', () => {
  withFixture(
    {
      '.github/actions-policies.json': REGISTERED,
      '.github/workflows/auto-merge.yml': PR_TARGET_WORKFLOW,
    },
    (root) => {
      const result = auditActionsPolicies({ root });
      assert.deepEqual(result.findings, []);
      assert.equal(result.workflowCount, 1);
      assert.equal(result.policyCount, 1);
    },
  );
});

test('reports a pull_request_target workflow that has no Actions policy entry', () => {
  withFixture(
    {
      '.github/actions-policies.json': { policies: [] },
      '.github/workflows/auto-merge.yml': PR_TARGET_WORKFLOW,
    },
    (root) => {
      const rules = auditActionsPolicies({ root }).findings.map((finding) => finding.rule);
      assert.deepEqual(rules, ['unregistered-event']);
    },
  );
});

test('reports a policy entry that does not allow the blocked event', () => {
  withFixture(
    {
      '.github/actions-policies.json': {
        policies: [
          {
            name: 'auto-merge',
            id: 1,
            workflow: '.github/workflows/auto-merge.yml',
            allowedEvents: ['push'],
          },
        ],
      },
      '.github/workflows/auto-merge.yml': PR_TARGET_WORKFLOW,
    },
    (root) => {
      const rules = auditActionsPolicies({ root }).findings.map((finding) => finding.rule);
      assert.deepEqual(rules, ['policy-missing-event']);
    },
  );
});

test('reports missing top-level permissions on a blocked-event workflow', () => {
  const workflow = PR_TARGET_WORKFLOW.replace('permissions:\n  contents: write\n', '');
  withFixture(
    {
      '.github/actions-policies.json': REGISTERED,
      '.github/workflows/auto-merge.yml': workflow,
    },
    (root) => {
      const rules = auditActionsPolicies({ root }).findings.map((finding) => finding.rule);
      assert.deepEqual(rules, ['missing-permissions']);
    },
  );
});

test('reports a registry entry that points at a missing workflow file', () => {
  withFixture(
    {
      '.github/actions-policies.json': REGISTERED,
      '.github/workflows/other.yml': 'name: other\non: push\njobs: {}\n',
    },
    (root) => {
      const rules = auditActionsPolicies({ root }).findings.map((finding) => finding.rule);
      assert.deepEqual(rules, ['policy-missing-workflow']);
    },
  );
});

test('reports a missing registry file', () => {
  withFixture({ '.github/workflows/other.yml': 'name: other\non: push\njobs: {}\n' }, (root) => {
    const rules = auditActionsPolicies({ root }).findings.map((finding) => finding.rule);
    assert.deepEqual(rules, ['missing-policy-registry']);
  });
});

test('parses blocked events from block, list, and inline trigger forms', () => {
  assert.deepEqual([...parseTriggerEvents(PR_TARGET_WORKFLOW)], ['pull_request_target']);
  assert.deepEqual(
    [...parseTriggerEvents('on:\n  - pull_request_target # comment\n  - push\n')],
    ['pull_request_target', 'push'],
  );
  assert.deepEqual([...parseTriggerEvents('on: [pull_request_target, workflow_dispatch]\n')], [
    'pull_request_target',
    'workflow_dispatch',
  ]);
  assert.deepEqual([...parseTriggerEvents('on: pull_request\n')], ['pull_request']);
});

test('compares registry entries with live repository Actions policies', () => {
  const entries = REGISTERED.policies;
  const compliant = [
    {
      name: 'auto-merge',
      enforcement: 'active',
      conditions: { workflow_path: { include: ['.github/workflows/auto-merge.yml'], exclude: [] } },
      rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['pull_request_target'] } }],
    },
  ];
  assert.deepEqual(livePolicyFindings(entries, compliant), []);

  const rules = livePolicyFindings(entries, []).map((finding) => finding.rule);
  assert.deepEqual(rules, ['live-policy-missing']);

  const drifted = [
    {
      ...compliant[0],
      enforcement: 'disabled',
      conditions: { workflow_path: { include: ['.github/workflows/other.yml'], exclude: [] } },
      rules: [{ type: 'restrict_action_events', parameters: { allowed_events: ['push'] } }],
    },
  ];
  assert.deepEqual(
    livePolicyFindings(entries, drifted).map((finding) => finding.rule).sort(),
    ['live-policy-inactive', 'live-policy-missing-event', 'live-policy-workflow-mismatch'],
  );
});
