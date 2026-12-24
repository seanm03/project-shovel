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

test('token contract includes required semantic roles and motion tokens', () => {
  const realTokens = readFileSync(new URL('../web/src/styles/tokens.css', import.meta.url), 'utf8');
  assert.deepEqual(checkTokenContract(realTokens), []);
  const missing = checkTokenContract(':root { --color-bg: #000; }');
  assert.ok(rules(missing).includes('missing-token'));
  assert.ok(missing.some((finding) => finding.detail === '--duration-fast'));
});
