#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CI_WORKFLOW_RELATIVE_PATH = '.github/workflows/ci.yml';
export const ACTIONLINT_REPOSITORY = 'rhysd/actionlint';

const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

export function parseActionlintPin(yaml) {
  const version = /^\s*ACTIONLINT_VERSION:\s*(\S+)\s*$/m.exec(yaml)?.[1] ?? null;
  const sha256 = /^\s*ACTIONLINT_SHA256:\s*(\S+)\s*$/m.exec(yaml)?.[1] ?? null;
  return { version, sha256 };
}

export function validateActionlintPin(pin, yaml) {
  const findings = [];
  const add = (rule, detail) => findings.push({ rule, detail });
  if (!pin.version || !pin.sha256) {
    add('missing-pin', 'ACTIONLINT_VERSION and ACTIONLINT_SHA256 must both be set in ci.yml');
  }
  if (pin.version && !VERSION_PATTERN.test(pin.version)) {
    add('invalid-version', pin.version);
  }
  if (pin.sha256 && !SHA256_PATTERN.test(pin.sha256)) {
    add('invalid-sha256', pin.sha256);
  }
  if (pin.version) {
    const archive = `actionlint_\${ACTIONLINT_VERSION}_linux_amd64.tar.gz`;
    if (!yaml.includes(`releases/download/v\${ACTIONLINT_VERSION}/${archive}`)) {
      add('url-mismatch', 'the download URL must embed v${ACTIONLINT_VERSION} and the linux_amd64 archive name');
    }
  }
  if (pin.sha256 && !/\$\{ACTIONLINT_SHA256\}.*sha256sum -c -/.test(yaml)) {
    add('checksum-wiring-missing', 'the installed archive must be verified against ACTIONLINT_SHA256');
  }
  return findings;
}

export function upstreamActionlintFindings(pin, { latestTag, checksums }) {
  const findings = [];
  const add = (rule, detail) => findings.push({ rule, detail });
  const latest = (latestTag ?? '').replace(/^v/, '');
  if (latest && pin.version !== latest) {
    add('actionlint-outdated', `pinned ${pin.version}, latest ${latest}`);
  }
  const archive = `actionlint_${pin.version}_linux_amd64.tar.gz`;
  const line = checksums
    .split(/\r?\n/)
    .find((entry) => entry.trim().endsWith(archive));
  if (!line) {
    add('checksum-asset-missing', archive);
    return findings;
  }
  const checksum = line.trim().split(/\s+/)[0];
  if (checksum !== pin.sha256) {
    add('checksum-mismatch', `pinned ${pin.sha256}, upstream ${checksum}`);
  }
  return findings;
}

export function auditActionlintPin({ root = process.cwd() } = {}) {
  const path = join(root, CI_WORKFLOW_RELATIVE_PATH);
  if (!existsSync(path)) {
    return { pin: { version: null, sha256: null }, findings: [{ rule: 'missing-workflow', detail: CI_WORKFLOW_RELATIVE_PATH }] };
  }
  const yaml = readFileSync(path, 'utf8');
  const pin = parseActionlintPin(yaml);
  return { pin, findings: validateActionlintPin(pin, yaml) };
}

function fetchLatestActionlint() {
  const release = JSON.parse(
    execFileSync('gh', ['api', `repos/${ACTIONLINT_REPOSITORY}/releases/latest`], { encoding: 'utf8' }),
  );
  const checksumsAsset = (release.assets ?? []).find((asset) => /_checksums\.txt$/.test(asset.name));
  return { latestTag: release.tag_name, checksumsAsset };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const rootArg = args.find((arg) => arg.startsWith('--root='));
  const root = rootArg ? rootArg.slice('--root='.length) : process.cwd();
  const result = auditActionlintPin({ root });
  const messages = result.findings.map((finding) => `${finding.rule}${finding.detail ? ` (${finding.detail})` : ''}`);
  if (args.includes('--live') && result.pin.version && result.pin.sha256) {
    const { latestTag, checksumsAsset } = fetchLatestActionlint();
    if (!checksumsAsset) {
      messages.push('checksum-asset-unavailable (no *_checksums.txt asset on the latest release)');
    } else {
      const checksums = await (await fetch(checksumsAsset.browser_download_url)).text();
      for (const finding of upstreamActionlintFindings(result.pin, { latestTag, checksums })) {
        messages.push(`${finding.rule}${finding.detail ? ` (${finding.detail})` : ''}`);
      }
    }
  }
  const unique = [...new Set(messages)].sort();
  if (unique.length > 0) {
    for (const message of unique) {
      console.error(`check-actionlint-pin: ${message}`);
    }
    console.error(`check-actionlint-pin: ${unique.length} finding(s).`);
    process.exit(1);
  }
  console.log(
    `check-actionlint-pin: pinned actionlint ${result.pin.version} (sha256 ${result.pin.sha256.slice(0, 12)}…) passed${args.includes('--live') ? ' (latest upstream)' : ''}.`,
  );
}
