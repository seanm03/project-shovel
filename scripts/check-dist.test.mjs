import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PAGES, ROBOTS_TOKENS, runDistCheck } from './check-dist.mjs';

const VALID_PAGE = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '<meta charset="utf-8" />',
  '<meta name="robots" content="noindex, nofollow" />',
  '<meta name="referrer" content="no-referrer" />',
  '<meta name="Bingbot" content="ai-grounding:disallow" />',
  '<meta name="Bingbot" content="ai-training:disallow" />',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; connect-src \'self\'" />',
  '<link rel="stylesheet" href="/project-shovel/assets/app.css" />',
  '</head>',
  '<body><main><h1>Project Shovel</h1></main></body>',
  '</html>',
].join('\n');

const VALID_ROBOTS = ROBOTS_TOKENS.flatMap((token) => [
  `User-agent: ${token}`,
  'Disallow: /',
  '',
]).join('\n');

function writeTree(root, files) {
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = join(root, relativePath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content);
  }
}

function validFiles() {
  const files = { 'robots.txt': VALID_ROBOTS };
  for (const page of PAGES) {
    files[page] = VALID_PAGE;
  }
  files['assets/app.js'] = 'export const ready = true;\n';
  return files;
}

function withFixture(files, run) {
  const root = mkdtempSync(join(tmpdir(), 'check-dist-'));
  try {
    writeTree(root, files);
    return run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test('passes a valid built distribution for the configured base path', () => {
  withFixture(validFiles(), (root) => {
    const result = runDistCheck({
      distDir: root,
      expectedBase: '/project-shovel/',
      repositorySlug: 'seanm03/project-shovel',
    });
    assert.equal(result.missing, false);
    assert.deepEqual(result.findings, []);
    assert.ok(result.files >= PAGES.length + 2);
  });
});

test('flags missing pages and a non-directory dist path', () => {
  const files = validFiles();
  delete files['404.html'];
  withFixture(files, (root) => {
    const result = runDistCheck({ distDir: root, repositorySlug: 'seanm03/project-shovel' });
    assert.ok(result.findings.some((finding) => finding.startsWith('missing-page: 404.html')));
  });
  const missing = runDistCheck({ distDir: join(tmpdir(), 'check-dist-does-not-exist') });
  assert.equal(missing.missing, true);
  assert.deepEqual(missing.findings, []);
});

test('flags robots tokens, CSP, inline markup, base paths, and remote URLs', () => {
  const files = validFiles();
  files['robots.txt'] = VALID_ROBOTS.replace('User-agent: GPTBot', 'User-agent: OtherBot');
  files['index.html'] = VALID_PAGE.replace(
    '</main>',
    '</main><div style="color: red" onclick="go()"><a href="javascript:go()">x</a></div>',
  )
    .replace('<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; connect-src \'self\'" />', '')
    .replace('/project-shovel/assets/app.css', '/assets/app.css')
    .replace('<main>', '<main><img src="https://cdn.example.test/x.png" alt="" />');
  withFixture(files, (root) => {
    const result = runDistCheck({
      distDir: root,
      expectedBase: '/project-shovel/',
      repositorySlug: 'seanm03/project-shovel',
    });
    const rules = new Set(result.findings.map((finding) => finding.split(':')[0]));
    for (const rule of [
      'robots-token',
      'csp-count',
      'inline-style',
      'inline-handler',
      'javascript-url',
      'base-path',
      'remote-url',
    ]) {
      assert.ok(rules.has(rule), `expected ${rule} in ${[...rules].join(', ')}`);
    }
  });
});

test('flags forbidden built assets, source URLs, debug logs, and source paths', () => {
  const files = validFiles();
  files['assets/app.js'] = [
    'console.log("debug");',
    'const url = "https://github.com/seanm03/project-shovel/blob/main/secret.ts";',
    'const path = "/src/routes/group/GroupPage.svelte";',
    'const map = "sourceMappingURL=app.js.map";',
  ].join('\n');
  files['assets/logo.png'] = 'binary';
  files['assets/app.js.map'] = '{}';
  files['sitemap.xml'] = '<urlset />';
  withFixture(files, (root) => {
    const result = runDistCheck({
      distDir: root,
      expectedBase: '/project-shovel/',
      repositorySlug: 'seanm03/project-shovel',
    });
    const rules = new Set(result.findings.map((finding) => finding.split(':')[0]));
    for (const rule of [
      'debug-console',
      'source-url',
      'source-path',
      'source-map-url',
      'raster-asset',
      'source-map',
      'sitemap',
    ]) {
      assert.ok(rules.has(rule), `expected ${rule} in ${[...rules].join(', ')}`);
    }
  });
});
