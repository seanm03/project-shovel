import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PAGES, ROBOTS_TOKENS, runDistCheck } from './check-dist.mjs';
import { auditDist } from './check-ui-guard.mjs';

const VALID_PAGE = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '<meta charset="utf-8" />',
  '<meta name="robots" content="noindex, nofollow" />',
  '<meta name="referrer" content="no-referrer" />',
  '<meta name="Bingbot" content="ai-grounding:disallow" />',
  '<meta name="Bingbot" content="ai-training:disallow" />',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; img-src \'self\' data: https://image.tmdb.org; connect-src \'self\' https://api.themoviedb.org; worker-src \'self\'" />',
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
    .replace(
      '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; img-src \'self\' data: https://image.tmdb.org; connect-src \'self\' https://api.themoviedb.org; worker-src \'self\'" />',
      '',
    )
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

test('flags CSP placement and grouped or wildcard robots blocks', () => {
  const files = validFiles();
  files['index.html'] = VALID_PAGE.replace(
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; img-src \'self\' data: https://image.tmdb.org; connect-src \'self\' https://api.themoviedb.org; worker-src \'self\'" />',
    '',
  ).replace(
    '<link rel="stylesheet" href="/project-shovel/assets/app.css" />',
    '<link rel="stylesheet" href="/project-shovel/assets/app.css" />\n<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; img-src \'self\' data: https://image.tmdb.org; connect-src \'self\' https://api.themoviedb.org; worker-src \'self\'" />',
  );
  files['robots.txt'] = [
    'User-agent: *',
    'Disallow: /',
    '',
    ...ROBOTS_TOKENS.flatMap((token) => [`User-agent: ${token}`, 'Disallow: /', '']),
  ].join('\n');
  withFixture(files, (root) => {
    const result = runDistCheck({
      distDir: root,
      expectedBase: '/project-shovel/',
      repositorySlug: 'seanm03/project-shovel',
    });
    const rules = new Set(result.findings.map((finding) => finding.split(':')[0]));
    assert.ok(rules.has('csp-order'));
    assert.ok(rules.has('robots-wildcard'));
  });

  const grouped = validFiles();
  grouped['robots.txt'] = [
    'User-agent: Googlebot',
    'User-agent: GPTBot',
    'User-agent: OAI-SearchBot',
    'Disallow: /',
    '',
    ...ROBOTS_TOKENS.filter((token) => !['GPTBot', 'OAI-SearchBot'].includes(token)).flatMap(
      (token) => [`User-agent: ${token}`, 'Disallow: /', ''],
    ),
  ].join('\n');
  withFixture(grouped, (root) => {
    const result = runDistCheck({
      distDir: root,
      expectedBase: '/project-shovel/',
      repositorySlug: 'seanm03/project-shovel',
    });
    const rules = new Set(result.findings.map((finding) => finding.split(':')[0]));
    assert.ok(rules.has('robots-wildcard'));
    assert.ok(!rules.has('robots-token'));
  });
});

test('requires the exact TMDB API connect-src directive on every built page', () => {
  const approved = "'self' https://api.themoviedb.org";
  const cases = [
    {
      html: VALID_PAGE.replace(`connect-src ${approved}`, "connect-src 'self'"),
      rule: 'csp-connect-src',
    },
    {
      html: VALID_PAGE.replace(`connect-src ${approved}`, "connect-src 'self' https://*.themoviedb.org"),
      rule: 'csp-connect-src',
    },
    {
      html: VALID_PAGE.replace(`connect-src ${approved}`, "connect-src 'self' https:"),
      rule: 'csp-connect-src',
    },
    {
      html: VALID_PAGE.replace(
        `connect-src ${approved}`,
        "connect-src 'self' https://api.themoviedb.org https://evil.example",
      ),
      rule: 'csp-connect-src',
    },
    {
      html: VALID_PAGE.replace(`connect-src ${approved}`, "connect-src 'self' https://api.example.test"),
      rule: 'csp-connect-src',
    },
    {
      html: VALID_PAGE.replace(`; connect-src ${approved}`, ''),
      rule: 'csp-connect-src',
    },
    {
      html: VALID_PAGE.replace(
        `connect-src ${approved}`,
        `connect-src 'self' https://evil.example; connect-src ${approved}`,
      ),
      rule: 'csp-connect-src',
    },
    {
      html: VALID_PAGE.replace(
        "img-src 'self' data: https://image.tmdb.org",
        "img-src 'self' data: https://image.tmdb.org https://api.themoviedb.org",
      ),
      rule: 'csp-img-src',
    },
  ];
  for (const testCase of cases) {
    const files = validFiles();
    files['index.html'] = testCase.html;
    withFixture(files, (root) => {
      const result = runDistCheck({
        distDir: root,
        expectedBase: '/project-shovel/',
        repositorySlug: 'seanm03/project-shovel',
      });
      assert.ok(
        result.findings.some((finding) => finding.startsWith(`${testCase.rule}:`)),
        `expected ${testCase.rule} in ${result.findings.join('; ')}`,
      );
    });
  }
});

const AUDIT_PAGE = [
  '<!doctype html>',
  '<html lang="en">',
  '<head>',
  '<meta charset="utf-8" />',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'" />',
  '<link rel="stylesheet" href="/assets/global-abc.css" />',
  '</head>',
  '<body><main><h1>Project Shovel</h1></main></body>',
  '</html>',
].join('\n');

function auditFiles() {
  const files = {
    'web/dist/assets/global-abc.css': '.a { color: var(--color-text); }\n',
    'web/dist/assets/main-abc.js': 'export const ready = true;\n',
  };
  for (const page of PAGES) {
    files[`web/dist/${page}`] = AUDIT_PAGE;
  }
  return files;
}

test('auditDist enforces HTML, CSS, JS, font, WASM, and base-path budgets', () => {
  const files = auditFiles();
  files['web/dist/404.html'] = AUDIT_PAGE.replace(
    '</head>',
    `<meta name="pad" content="${'x'.repeat(8_300)}" />\n</head>`,
  );
  files['web/dist/assets/global-abc.css'] = `${'a'.repeat(47_000)}\n`;
  files['web/dist/assets/random-abc.js'] = `const x=1;${'x'.repeat(46_010)}\n`;
  files['web/dist/assets/shared-abc.js'] = `${'a'.repeat(220_000)}\n`;
  files['web/dist/wasm/toolboxd_wasm.js'] = `${'g'.repeat(26_010)}\n`;
  files['web/dist/assets/latin-wght-normal-abc.woff2'] = Buffer.alloc(205_000, 1);
  files['web/public/wasm/toolboxd_wasm_bg.wasm'] = Buffer.alloc(591_000, 1);
  withFixture(files, (root) => {
    const rules = new Set(auditDist(root, '/').findings.map((finding) => finding.rule));
    for (const rule of [
      'html-budget',
      'css-budget',
      'route-js-budget',
      'shared-js-budget',
      'wasm-glue-js-budget',
      'total-js-budget',
      'font-budget',
      'wasm-budget',
    ]) {
      assert.ok(rules.has(rule), `expected ${rule} in ${[...rules].join(', ')}`);
    }
    const baseRules = new Set(
      auditDist(root, '/project-shovel/').findings.map((finding) => finding.rule),
    );
    assert.ok(baseRules.has('base-path'));
  });
});

test('auditDist bounds generated WASM glue separately from authored shared JS', () => {
  const files = auditFiles();
  files['web/dist/assets/shared-abc.js'] = `${'s'.repeat(140_000)}\n`;
  files['web/dist/wasm/toolboxd_wasm.js'] = `${'g'.repeat(22_668)}\n`;
  withFixture(files, (root) => {
    const rules = new Set(auditDist(root, '/').findings.map((finding) => finding.rule));
    assert.ok(!rules.has('shared-js-budget'), [...rules].join(', '));
    assert.ok(!rules.has('wasm-glue-js-budget'), [...rules].join(', '));
  });
  files['web/dist/wasm/toolboxd_wasm.js'] = `${'g'.repeat(26_010)}\n`;
  withFixture(files, (root) => {
    const rules = new Set(auditDist(root, '/').findings.map((finding) => finding.rule));
    assert.ok(rules.has('wasm-glue-js-budget'), [...rules].join(', '));
    assert.ok(!rules.has('shared-js-budget'), [...rules].join(', '));
  });
});

test('auditDist reports the shared forbidden-file and content rules', () => {
  const files = auditFiles();
  files['web/dist/assets/app.js.map'] = '{}';
  files['web/dist/assets/logo.png'] = 'binary';
  files['web/dist/nested/sitemap.xml'] = '<urlset />';
  files['web/dist/.git/config'] = 'x';
  files['web/dist/assets/bad.js'] = [
    'console.log("debug");',
    '//# sourceMappingURL=bad.js.map',
    'const url = "https://github.com/seanm03/project-shovel/blob/main/x.ts";',
    'const path = "/src/routes/group/GroupPage.svelte";',
  ].join('\n');
  files['web/dist/group/index.html'] = `${AUDIT_PAGE}\n<!-- /src/lib/core/http.ts -->\n`;
  withFixture(files, (root) => {
    const rules = new Set(auditDist(root, '/').findings.map((finding) => finding.rule));
    for (const rule of [
      'source-map',
      'raster-asset',
      'sitemap',
      'git-metadata',
      'debug-console',
      'source-map-url',
      'source-url',
      'source-path',
    ]) {
      assert.ok(rules.has(rule), `expected ${rule} in ${[...rules].join(', ')}`);
    }
  });
});
