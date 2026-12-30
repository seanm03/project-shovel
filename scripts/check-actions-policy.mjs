#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const REGISTRY_RELATIVE_PATH = '.github/actions-policies.json';
export const WORKFLOWS_RELATIVE_PATH = '.github/workflows';

// GitHub's default Actions policy blocks pull_request_target in public
// repositories. A workflow that triggers on it only starts when the repository
// registers an Actions policy that allows the event for that workflow path.
export const DEFAULT_BLOCKED_EVENTS = ['pull_request_target'];

function stripComment(line) {
  return line.replace(/(^|\s)#.*$/, '').trim();
}

export function parseTriggerEvents(yaml) {
  const events = new Set();
  const lines = yaml.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^on\s*:\s*(.*)$/.exec(lines[index]);
    if (!match) {
      continue;
    }
    const inline = stripComment(match[1]);
    if (inline) {
      if (inline.startsWith('[')) {
        for (const part of inline.replace(/^\[|\]$/g, '').split(',')) {
          const name = part.trim().replace(/^['"]|['"]$/g, '');
          if (name) {
            events.add(name);
          }
        }
      } else {
        events.add(inline.replace(/^['"]|['"]$/g, ''));
      }
      return events;
    }
    let blockIndent = null;
    for (let inner = index + 1; inner < lines.length; inner += 1) {
      const current = lines[inner];
      if (/^\S/.test(current) && !current.startsWith('#')) {
        break;
      }
      const trimmed = stripComment(current);
      if (!trimmed) {
        continue;
      }
      const indent = current.length - current.trimStart().length;
      if (blockIndent === null) {
        blockIndent = indent;
      }
      if (indent > blockIndent) {
        continue;
      }
      if (indent < blockIndent) {
        break;
      }
      const listItem = /^-\s*(['"]?)([A-Za-z0-9_-]+)\1\s*$/.exec(trimmed);
      if (listItem) {
        events.add(listItem[2]);
        continue;
      }
      const mappingKey = /^(['"]?)([A-Za-z0-9_-]+)\1\s*:/.exec(trimmed);
      if (mappingKey) {
        events.add(mappingKey[2]);
      }
    }
    return events;
  }
  return events;
}

export function hasTopLevelPermissions(yaml) {
  return /^permissions\s*:/m.test(yaml);
}

export function readRegistry(root) {
  const path = join(root, REGISTRY_RELATIVE_PATH);
  if (!existsSync(path)) {
    return { policies: [], missing: true };
  }
  return { policies: JSON.parse(readFileSync(path, 'utf8')).policies ?? [], missing: false };
}

export function auditActionsPolicies({ root, blockedEvents = DEFAULT_BLOCKED_EVENTS } = {}) {
  const findings = [];
  const add = (file, rule, detail) => findings.push({ file, rule, detail });
  let registry;
  try {
    registry = readRegistry(root);
  } catch (error) {
    add(REGISTRY_RELATIVE_PATH, 'invalid-policy-registry', error.message);
    return { findings, workflowCount: 0, policyCount: 0 };
  }
  if (registry.missing) {
    add(REGISTRY_RELATIVE_PATH, 'missing-policy-registry', 'expected a policies array');
  }
  const policies = Array.isArray(registry.policies) ? registry.policies : [];
  const workflowDir = join(root, WORKFLOWS_RELATIVE_PATH);
  const workflowFiles = existsSync(workflowDir)
    ? readdirSync(workflowDir)
        .filter((name) => /\.ya?ml$/i.test(name))
        .map((name) => `${WORKFLOWS_RELATIVE_PATH}/${name}`)
    : [];

  const policyByWorkflow = new Map();
  for (const policy of policies) {
    if (!policy || typeof policy.name !== 'string' || !policy.name.trim()) {
      add(REGISTRY_RELATIVE_PATH, 'policy-entry-invalid', 'policy is missing a name');
      continue;
    }
    if (typeof policy.workflow !== 'string' || !workflowFiles.includes(policy.workflow)) {
      add(REGISTRY_RELATIVE_PATH, 'policy-missing-workflow', `${policy.name} -> ${policy.workflow}`);
      continue;
    }
    if (!Array.isArray(policy.allowedEvents) || policy.allowedEvents.length === 0) {
      add(REGISTRY_RELATIVE_PATH, 'policy-entry-invalid', `${policy.name} is missing allowedEvents`);
      continue;
    }
    policyByWorkflow.set(policy.workflow, policy);
  }

  for (const workflow of workflowFiles) {
    const yaml = readFileSync(join(root, workflow), 'utf8');
    const events = parseTriggerEvents(yaml);
    const blocked = blockedEvents.filter((event) => events.has(event));
    if (blocked.length === 0) {
      continue;
    }
    const policy = policyByWorkflow.get(workflow);
    for (const event of blocked) {
      if (!policy) {
        add(workflow, 'unregistered-event', `${event} is blocked by the default public-repo Actions policy`);
      } else if (!policy.allowedEvents.includes(event)) {
        add(workflow, 'policy-missing-event', `${policy.name} does not allow ${event}`);
      }
    }
    if (!hasTopLevelPermissions(yaml)) {
      add(workflow, 'missing-permissions', 'workflows using blocked events need explicit least-privilege permissions');
    }
  }

  return { findings, workflowCount: workflowFiles.length, policyCount: policies.length };
}

export function livePolicyFindings(entries, livePolicies) {
  const findings = [];
  for (const entry of entries) {
    const live = livePolicies.find((policy) => policy.name === entry.name);
    if (!live) {
      findings.push({ file: REGISTRY_RELATIVE_PATH, rule: 'live-policy-missing', detail: entry.name });
      continue;
    }
    const include = live.conditions?.workflow_path?.include ?? [];
    if (!include.includes(entry.workflow)) {
      findings.push({ file: REGISTRY_RELATIVE_PATH, rule: 'live-policy-workflow-mismatch', detail: entry.name });
    }
    if (live.enforcement !== 'active') {
      findings.push({ file: REGISTRY_RELATIVE_PATH, rule: 'live-policy-inactive', detail: entry.name });
    }
    const allowed = (live.rules ?? [])
      .filter((rule) => rule.type === 'restrict_action_events')
      .flatMap((rule) => rule.parameters?.allowed_events ?? []);
    for (const event of entry.allowedEvents) {
      if (!allowed.includes(event)) {
        findings.push({
          file: REGISTRY_RELATIVE_PATH,
          rule: 'live-policy-missing-event',
          detail: `${entry.name} -> ${event}`,
        });
      }
    }
  }
  return findings;
}

function ghPolicyApi(path) {
  return JSON.parse(
    execFileSync('gh', ['api', path, '-H', 'X-GitHub-Api-Version: 2026-03-10'], { encoding: 'utf8' }),
  );
}

function fetchLivePolicies(repository) {
  // The list endpoint omits conditions and rules, so read each policy by id.
  return (ghPolicyApi(`repos/${repository}/actions/policies`).policies ?? []).map((policy) =>
    ghPolicyApi(`repos/${repository}/actions/policies/${policy.id}`),
  );
}

function formatFinding(finding) {
  return `${finding.file}:${finding.rule}${finding.detail ? ` (${finding.detail})` : ''}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const rootArg = args.find((arg) => arg.startsWith('--root='));
  const repositoryArg = args.find((arg) => arg.startsWith('--repository='));
  const root = rootArg ? rootArg.slice('--root='.length) : process.cwd();
  const result = auditActionsPolicies({ root });
  const findings = [...result.findings];
  if (args.includes('--live')) {
    const repository = repositoryArg
      ? repositoryArg.slice('--repository='.length)
      : process.env.GITHUB_REPOSITORY || 'seanm03/project-shovel';
    let entries = [];
    try {
      entries = readRegistry(root).policies ?? [];
    } catch {
      // The static audit already reports an unreadable registry.
    }
    if (entries.length > 0) {
      findings.push(...livePolicyFindings(entries, fetchLivePolicies(repository)));
    }
  }
  const messages = [...new Set(findings.map(formatFinding))].sort();
  if (messages.length > 0) {
    for (const message of messages) {
      console.error(`check-actions-policy: ${message}`);
    }
    console.error(`check-actions-policy: ${messages.length} finding(s).`);
    process.exit(1);
  }
  console.log(
    `check-actions-policy: ${result.workflowCount} workflows and ${result.policyCount} registered policies passed${args.includes('--live') ? ' (live check included)' : ''}.`,
  );
}
