import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkTokenContract, scanSourceFile } from './check-ui-guard.mjs';

const rules = (findings) => findings.map((finding) => finding.rule);

test('allows raw values in tokens.css and flags raw colors elsewhere', () => {
  assert.deepEqual(rules(scanSourceFile('web/src/styles/tokens.css', ':root { --x: #fff; --y: 4px; }')), []);
  assert.ok(
    rules(scanSourceFile('web/src/styles/base.css', '.a { color: #ffffff; }')).includes('raw-color'),
  );
  assert.ok(
    rules(scanSourceFile('web/src/styles/base.css', '.a { background: rgb(1, 2, 3); }')).includes(
      'raw-color',
    ),
  );
});

test('flags raw design values but allows zero, 100%, 1px, vars, and media conditions', () => {
  const flagged = scanSourceFile('web/src/styles/base.css', '.a { font-size: 1rem; padding: 12px; }');
  assert.deepEqual(rules(flagged), ['raw-design-value', 'raw-design-value']);
  const allowed = scanSourceFile(
    'web/src/styles/base.css',
    [
      '@media (min-width: 599px) {',
      '  .a { padding: 0; width: 100%; height: 1px; margin: -1px; width: var(--x); }',
      '  .b { font-size: var(--text-small); border-radius: var(--radius-card); }',
      '}',
    ].join('\n'),
  );
  assert.deepEqual(allowed, []);
});

test('flags unitless raw line-height, stroke-width, and z-index values except tokens', () => {
  const flagged = scanSourceFile(
    'web/src/styles/base.css',
    '.a { line-height: 1.4; stroke-width: 2; z-index: 1; }',
  );
  assert.deepEqual(rules(flagged), ['raw-design-value', 'raw-design-value', 'raw-design-value']);
  const allowed = scanSourceFile(
    'web/src/styles/base.css',
    '.a { line-height: var(--leading-input); stroke-width: var(--stroke-icon); z-index: var(--z-scrim); }',
  );
  assert.deepEqual(allowed, []);
});

test('flags named CSS color keywords while allowing transparent and currentColor', () => {
  const flagged = scanSourceFile(
    'web/src/styles/base.css',
    '.a { color: red; background: white; border: 1px solid rebeccapurple; }',
  );
  assert.deepEqual(rules(flagged), ['raw-color', 'raw-color', 'raw-color']);
  const allowed = scanSourceFile(
    'web/src/styles/base.css',
    '.a { color: transparent; background: currentColor; }',
  );
  assert.deepEqual(allowed, []);
});

test('flags inline styles, style directives, html injection, handlers, and javascript URLs', () => {
  const html = '<div style="color: red"><button onclick="go()">x</button><a href="javascript:go()">y</a></div>';
  assert.deepEqual(rules(scanSourceFile('web/index.html', html)).sort(), [
    'inline-handler',
    'inline-style',
    'javascript-url',
  ]);
  const svelte = '<div style:color="red" onclick={() => go()}>{@html value}</div>\n<style>.x { color: var(--color-text); }</style>';
  assert.deepEqual(rules(scanSourceFile('web/src/App.svelte', svelte)).sort(), [
    'html-injection',
    'inline-style-directive',
  ]);
  const scriptBlock = '<p>ok</p>\n<script>alert(1)</script>';
  assert.ok(rules(scanSourceFile('web/index.html', scriptBlock)).includes('inline-script'));
  assert.deepEqual(rules(scanSourceFile('web/index.html', '<script src="/assets/app.js"></script>')), []);
});

test('allows SVG namespaces and the URI allow-list while flagging remote assets', () => {
  assert.deepEqual(
    rules(scanSourceFile('web/index.html', '<svg xmlns="http://www.w3.org/2000/svg"></svg>')),
    [],
  );
  assert.deepEqual(
    rules(
      scanSourceFile(
        'web/src/lib/core/uri.ts',
        "const r = /^https?:\\/\\/(?:boxd\\.it\\/[A-Za-z0-9]+|www\\.letterboxd\\.com\\/film\\/[^/]+)$/;",
      ),
    ),
    [],
  );
  assert.deepEqual(
    rules(scanSourceFile('web/src/lib/core/other.ts', "const u = 'https://boxd.it/abc';")),
    ['remote-url'],
  );
  assert.ok(
    rules(scanSourceFile('web/index.html', '<link href="https://cdn.example/x.css" />')).includes(
      'remote-url',
    ),
  );
  assert.ok(
    rules(scanSourceFile('web/src/styles/base.css', '@font-face { src: url(data:font/woff2;base64,xx); }')).includes(
      'remote-font',
    ),
  );
});

test('allows only the approved TMDB image origin inside the uniform CSP meta directive', () => {
  const approved =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; img-src \'self\' data: https://image.tmdb.org; connect-src \'self\' https://api.themoviedb.org" />';
  assert.deepEqual(rules(scanSourceFile('web/index.html', approved)), []);
  const otherOrigin = approved.replace('https://image.tmdb.org', 'https://cdn.example.test');
  assert.ok(rules(scanSourceFile('web/index.html', otherOrigin)).includes('remote-url'));
  const wildcard = approved.replace('https://image.tmdb.org', 'https://*.tmdb.org');
  assert.ok(rules(scanSourceFile('web/index.html', wildcard)).includes('remote-url'));
  const directiveOnly = '<img src="https://image.tmdb.org/t/p/w500/x.jpg" alt="" />';
  assert.ok(rules(scanSourceFile('web/index.html', directiveOnly)).includes('remote-url'));
  const missingDirective = approved.replace("img-src 'self' data: https://image.tmdb.org", "img-src 'self' https://image.tmdb.org");
  assert.ok(rules(scanSourceFile('web/index.html', missingDirective)).includes('remote-url'));
});

test('allows only the exact TMDB API connect-src literal and scoped BYOK URLs', () => {
  const cspLine =
    '<meta http-equiv="Content-Security-Policy" content="default-src \'self\'; img-src \'self\' data: https://image.tmdb.org; connect-src \'self\' https://api.themoviedb.org; worker-src \'self\'" />';
  assert.deepEqual(rules(scanSourceFile('web/index.html', cspLine)), []);
  for (const bad of [
    cspLine.replace('https://api.themoviedb.org', 'https://*.themoviedb.org'),
    cspLine.replace('https://api.themoviedb.org', 'https:'),
    cspLine.replace('https://api.themoviedb.org', 'https://api.themoviedb.org https://evil.example'),
    cspLine.replace("connect-src 'self' https://api.themoviedb.org", "connect-src 'self'"),
    cspLine.replace("connect-src 'self' https://api.themoviedb.org; ", ''),
    cspLine.replace(
      "img-src 'self' data: https://image.tmdb.org",
      "img-src 'self' data: https://image.tmdb.org https://api.themoviedb.org",
    ),
  ]) {
    assert.ok(rules(scanSourceFile('web/index.html', bad)).includes('remote-url'), bad);
  }
  assert.deepEqual(
    rules(
      scanSourceFile(
        'web/src/lib/core/tmdb-byok.ts',
        "const a = 'https://api.themoviedb.org/3/'; const b = 'https://api.themoviedb.org/3/configuration';",
      ),
    ),
    [],
  );
  for (const bad of [
    "const u = 'https://api.themoviedb.org/3';",
    "const u = 'https://api.themoviedb.org/2/search';",
    "const u = 'https://api.themoviedb.org.evil/3/';",
    "const u = 'https://evil.example/https://api.themoviedb.org/3/';",
  ]) {
    assert.ok(
      rules(scanSourceFile('web/src/lib/core/tmdb-byok.ts', bad)).includes('remote-url'),
      bad,
    );
  }
  assert.ok(
    rules(
      scanSourceFile(
        'web/src/lib/core/other.ts',
        "const u = 'https://api.themoviedb.org/3/configuration';",
      ),
    ).includes('remote-url'),
  );
  assert.deepEqual(
    rules(
      scanSourceFile(
        'web/src/lib/components/TmdbKeyPanel.svelte',
        '<a href="https://www.themoviedb.org/settings/api">x</a>',
      ),
    ),
    [],
  );
  assert.ok(
    rules(
      scanSourceFile(
        'web/src/lib/components/TmdbKeyPanel.svelte',
        '<a href="https://www.themoviedb.org/settings/api/regenerate">x</a>',
      ),
    ).includes('remote-url'),
  );
  assert.ok(
    rules(
      scanSourceFile(
        'web/src/lib/components/other.svelte',
        '<a href="https://www.themoviedb.org/settings/api">x</a>',
      ),
    ).includes('remote-url'),
  );
  assert.ok(
    rules(scanSourceFile('web/src/lib/core/tmdb-byok.ts', "localStorage.getItem('x');")).includes(
      'privacy-network-api',
    ),
  );
  assert.deepEqual(
    rules(
      scanSourceFile(
        'web/src/lib/core/tmdb-byok.ts',
        ['// ui-guard-allow: BYOK transport only', 'fetch(url);'].join('\n'),
      ),
    ),
    [],
  );
  assert.ok(
    rules(
      scanSourceFile(
        'web/src/lib/core/other.ts',
        ['// ui-guard-allow: not allowed', 'fetch(url);'].join('\n'),
      ),
    ).includes('privacy-network-api'),
  );
});

test('flags privacy, network, logging, and obsolete display names but allows valid labels', () => {
  const ts = "fetch('/api');\nlocalStorage.setItem('a', 'b');\nconsole.log('x');";
  assert.deepEqual(rules(scanSourceFile('web/src/lib/core/http.ts', ts)), [
    'privacy-network-api',
    'privacy-network-api',
    'privacy-network-api',
  ]);
  assert.deepEqual(
    rules(scanSourceFile('web/index.html', '<button>Pick for me!</button>')),
    [],
  );
  assert.ok(
    rules(scanSourceFile('web/index.html', '<button>Pick a film for me</button>')).includes(
      'obsolete-display-name',
    ),
  );
});

test('honors reasoned allow annotations and rejects empty annotations', () => {
  const ts = [
    '// ui-guard-allow: opt-in HTTP mode only',
    "const response = await fetch(url);",
    'const ok = 1;',
  ].join('\n');
  assert.deepEqual(scanSourceFile('web/src/lib/core/http.ts', ts), []);

  const empty = ['// ui-guard-allow:', 'fetch(url);'].join('\n');
  assert.ok(rules(scanSourceFile('web/src/lib/core/http.ts', empty)).includes('guard-annotation-missing-reason'));
});

test('strips HTML comments ending with --> and --!>', () => {
  assert.deepEqual(
    rules(scanSourceFile('web/index.html', '<!-- <div style="color: red"> -->')),
    [],
  );
  assert.deepEqual(
    rules(scanSourceFile('web/index.html', '<!-- <div style="color: red"> --!>')),
    [],
  );
});

test('recognizes script and style end tags with whitespace or attributes in Svelte files', () => {
  const scriptEnd = "<script>const s = 'style: red';</script >\n<p>ok</p>";
  assert.deepEqual(rules(scanSourceFile('web/src/App.svelte', scriptEnd)), []);
  const scriptAttrs = "<script>const s = 'style: red';</script\t\n bar>\n<p>ok</p>";
  assert.deepEqual(rules(scanSourceFile('web/src/App.svelte', scriptAttrs)), []);
  const styleEnd = '<p>ok</p>\n<style>.x { color: #ffffff; }</style >';
  assert.deepEqual(rules(scanSourceFile('web/src/App.svelte', styleEnd)), ['raw-color']);
});

test('treats --!> as an annotation terminator', () => {
  const text = ['<!-- ui-guard-allow: --!>', 'fetch(url);'].join('\n');
  assert.ok(
    rules(scanSourceFile('web/src/lib/core/http.ts', text)).includes('guard-annotation-missing-reason'),
  );
});

test('reports Svelte script and style findings at full-file line numbers', () => {
  const svelte = [
    '<script lang="ts">',
    '  const a = 1;',
    "  fetch('/api');",
    '</script>',
    '<p>ok</p>',
    '<style>',
    '.x { color: #ffffff; }',
    '</style>',
  ].join('\n');
  const findings = scanSourceFile('web/src/App.svelte', svelte);
  assert.deepEqual(
    findings.map((finding) => [finding.rule, finding.line]).sort((a, b) => a[1] - b[1]),
    [
      ['privacy-network-api', 3],
      ['raw-color', 7],
    ],
  );
});

test('looks up annotations by full-file line inside Svelte blocks', () => {
  const svelte = [
    '<script lang="ts">',
    '  // ui-guard-allow: misplaced annotation',
    "  fetch('/api');",
    '</script>',
    '<p>ok</p>',
  ].join('\n');
  const findings = scanSourceFile('web/src/App.svelte', svelte);
  const rules = findings.map((finding) => `${finding.rule}:${finding.line}`);
  assert.ok(rules.includes('guard-annotation-not-allowed:2'));
  assert.ok(rules.includes('privacy-network-api:3'));
});

test('strips inline trailing line comments without hiding string URLs or code', () => {
  const ts = [
    'const x = 1; // console.log(x)',
    'const u = 1; // https://example.test/doc',
    "const keep = 'https://example.test/live';",
    "const pair = 'a//b'; // localStorage.setItem('x', 'y')",
  ].join('\n');
  assert.deepEqual(rules(scanSourceFile('web/src/lib/core/other.ts', ts)), ['remote-url']);
  const ok = ['const x = 1; // fetch(url)'].join('\n');
  assert.deepEqual(scanSourceFile('web/src/lib/core/other.ts', ok), []);
});

test('treats regex literals containing slashes or // classes as code, not comments', () => {
  const regexAfterAssignment = [
    "const re = /\\/\\//; fetch('/api');",
    'const cls = /[//]/; localStorage.getItem("x");',
    'const ok = /a\\/b/;',
  ].join('\n');
  assert.deepEqual(
    rules(scanSourceFile('web/src/lib/core/other.ts', regexAfterAssignment)).sort(),
    ['privacy-network-api', 'privacy-network-api'],
  );
});

test('deduplicates annotation findings from multiple Svelte and CSS passes', () => {
  const svelte = [
    '<script lang="ts">',
    '  // ui-guard-allow: misplaced annotation',
    "  fetch('/api');",
    '</script>',
    '<style>',
    '.x { color: #ffffff; }',
    '</style>',
  ].join('\n');
  const annotations = scanSourceFile('web/src/App.svelte', svelte).filter((finding) =>
    finding.rule.startsWith('guard-annotation'),
  );
  assert.equal(annotations.length, 1);
  const css = ['/* ui-guard-allow: */', '.x { color: #fff; }'].join('\n');
  const cssAnnotations = scanSourceFile('web/src/styles/base.css', css).filter((finding) =>
    finding.rule.startsWith('guard-annotation'),
  );
  assert.equal(cssAnnotations.length, 1);
});

test('restricts allow annotations to the explicit file and rule allowlist', () => {
  const misplaced = ['// ui-guard-allow: not allowed here', "fetch('/api');"].join('\n');
  assert.deepEqual(rules(scanSourceFile('web/src/lib/core/other.ts', misplaced)).sort(), [
    'guard-annotation-not-allowed',
    'privacy-network-api',
  ]);
  const wrongRule = [
    '// ui-guard-allow: only covers privacy rule',
    "const u = 'https://example.test/x';",
  ].join('\n');
  assert.deepEqual(
    rules(scanSourceFile('web/src/lib/core/http.ts', wrongRule)).sort(),
    ['guard-annotation-not-allowed', 'remote-url'],
  );
  const missing = ['// ui-guard-allow:', "fetch('/api');"].join('\n');
  assert.ok(
    rules(scanSourceFile('web/src/lib/core/http.ts', missing)).includes(
      'guard-annotation-missing-reason',
    ),
  );
});

test('token contract includes required semantic roles and motion tokens', () => {
  const realTokens = readFileSync(new URL('../web/src/styles/tokens.css', import.meta.url), 'utf8');
  assert.deepEqual(checkTokenContract(realTokens), []);
  const missing = checkTokenContract(':root { --color-bg: #000; }');
  assert.ok(rules(missing).includes('missing-token'));
  assert.ok(missing.some((finding) => finding.detail === '--duration-fast'));
});
