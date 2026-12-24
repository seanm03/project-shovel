#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export const CSS_BUDGET = { raw: 44_000, gzip: 9_000 };
export const HTML_BUDGET = 8_192;
export const JS_BUDGET = {
  routeRaw: 25_000,
  routeGzip: 10_000,
  sharedRaw: 90_000,
  sharedGzip: 35_000,
  totalRaw: 130_000,
  totalGzip: 50_000,
};
export const FONT_BUDGET = { total: 204_800, latinInitial: 117_760 };
export const WASM_BUDGET = { raw: 565_000, gzip: 260_000 };

const HTML_ENTRIES = ['web/index.html', 'web/404.html', 'web/random/index.html', 'web/group/index.html'];
const RASTER_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico'];
const RAW_VALUE_PROPERTIES =
  /^(?:padding|margin|inset|border|border-(?:top|right|bottom|left|radius|width)|border-(?:block|inline)(?:-start|-end)?|width|height|min-(?:width|height)|max-(?:width|height)|gap|row-gap|column-gap|top|right|bottom|left|font-size|letter-spacing|line-height|transition|animation(?:-duration)?|box-shadow|filter|flex|grid-template-columns|z-index|outline-width|outline-offset|background-size|text-underline-offset|text-decoration-thickness)/i;
const UNITS = /(?<![-\w])-?\d*\.?\d+(?:px|rem|em|ch|ms|s|vw|vh|cqw|%)(?![\w-])/g;
const PRIVACY_APIS =
  /\b(?:fetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|document\.cookie|console\.(?:log|debug|info)\s*\(|analytics\b|gtag\b)/;
const REMOTE_URL = /https?:\/\/[^\s"'`<>)]+/g;
const OBSOLETE_NAMES = [
  'Pick a film for me',
  'Pick for me - Project Shovel',
  'Find common films - Project Shovel',
  '>Pick for me</a>',
];
const REQUIRED_TOKENS = [
  '--color-surface-active',
  '--color-table-hover',
  '--color-table-selected',
  '--color-border-control-hover',
  '--color-border-control-active',
  '--color-text-inverse',
  '--color-accent-green-active',
  '--color-accent-orange',
  '--color-accent-orange-hover',
  '--color-accent-orange-active',
  '--color-accent-orange-ink',
  '--color-accent-blue',
  '--color-accent-blue-hover',
  '--color-accent-blue-active',
  '--color-accent-blue-ink',
  '--color-danger-hover',
  '--color-danger-active',
  '--color-danger-fill',
  '--color-danger-ink',
  '--color-link-green',
  '--color-link-orange',
  '--color-link-blue',
  '--color-link-danger',
  '--radius-xs',
  '--content-narrow',
  '--space-10',
  '--space-12',
  '--space-16',
  '--space-20',
  '--space-24',
  '--z-sticky',
  '--z-overlay',
  '--duration-fast',
  '--duration-base',
  '--duration-slow',
  '--duration-reveal',
  '--ease-standard',
  '--ease-out',
  '--ease-in-out',
];

function normalizePath(path) {
  return path.split(sep).join('/');
}

function isTokensFile(file) {
  return file.endsWith('web/src/styles/tokens.css');
}

function annotationReason(lines, index) {
  for (const line of [lines[index], lines[index - 1]]) {
    if (!line || !line.includes('ui-guard-allow')) {
      continue;
    }
    const match = line.match(/ui-guard-allow:\s*(.*)$/);
    if (match) {
      return match[1].replace(/\*\/|--!?>/g, '').trim();
    }
  }
  return null;
}

function stripBlockComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?--!?>/g, (match) => match.replace(/[^\n]/g, ' '));
}

function stripLineComments(lines) {
  return lines.map((line) => (/^\s*\/\//.test(line) ? '' : line));
}

function makeFinding(file, line, rule, extra = {}) {
  return { file, line, rule, ...extra };
}

function scanDeclarations(file, lines, offset, findings, rawLines) {
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('@')) {
      continue;
    }
    const reason = annotationReason(rawLines, offset + index);
    if (reason !== null) {
      if (!reason) {
        findings.push(makeFinding(file, offset + index + 1, 'guard-annotation-missing-reason'));
      }
      continue;
    }
    if (!isTokensFile(file) && /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(line)) {
      findings.push(makeFinding(file, offset + index + 1, 'raw-color'));
    }
    const declaration = /(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/gi;
    let match;
    while ((match = declaration.exec(line)) !== null) {
      if (!RAW_VALUE_PROPERTIES.test(match[1])) {
        continue;
      }
      let value = match[2];
      let previous;
      do {
        previous = value;
        value = value.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '');
      } while (value !== previous);
      const numbers = value.match(UNITS) ?? [];
      const disallowed = numbers.filter((token) => !['0', '100%', '1px', '-1px'].includes(token));
      if (disallowed.length > 0) {
        findings.push(
          makeFinding(file, offset + index + 1, 'raw-design-value', {
            detail: `${match[1]}: ${disallowed.join(', ')}`,
          }),
        );
      }
    }
  }
}

function scanCommonText(file, lines, findings, rawLines, { markup = false } = {}) {
  const allowUriRegex = file === 'web/src/lib/core/uri.ts';
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const reason = annotationReason(rawLines, index);
    if (reason !== null) {
      if (!reason) {
        findings.push(makeFinding(file, index + 1, 'guard-annotation-missing-reason'));
      }
      continue;
    }
    if (!allowUriRegex) {
      for (const match of line.matchAll(REMOTE_URL)) {
        if (match[0].startsWith('http://www.w3.org/')) {
          continue;
        }
        findings.push(makeFinding(file, index + 1, 'remote-url', { detail: match[0] }));
      }
    }
    if (PRIVACY_APIS.test(line)) {
      findings.push(makeFinding(file, index + 1, 'privacy-network-api'));
    }
    if (/fonts\.googleapis|fonts\.gstatic|data:font\//i.test(line)) {
      findings.push(makeFinding(file, index + 1, 'remote-font'));
    }
    for (const name of OBSOLETE_NAMES) {
      if (line.includes(name)) {
        findings.push(makeFinding(file, index + 1, 'obsolete-display-name', { detail: name }));
      }
    }
    if (/\{@html\b/.test(line)) {
      findings.push(makeFinding(file, index + 1, 'html-injection'));
    }
    if (/\bjavascript\s*:/i.test(line)) {
      findings.push(makeFinding(file, index + 1, 'javascript-url'));
    }
    if (markup) {
      if (/\sstyle\s*=/i.test(line)) {
        findings.push(makeFinding(file, index + 1, 'inline-style'));
      }
      if (/(?<![-\w])style\s*:/.test(line)) {
        findings.push(makeFinding(file, index + 1, 'inline-style-directive'));
      }
      if (/\son[a-z]+\s*=\s*["']/i.test(line)) {
        findings.push(makeFinding(file, index + 1, 'inline-handler'));
      }
    }
  }
}

export function scanSourceFile(file, content) {
  const normalizedFile = normalizePath(file);
  const findings = [];
  const rawText = content;
  const rawLines = rawText.split(/\r?\n/);
  if (normalizedFile.endsWith('.css')) {
    const stripped = stripBlockComments(rawText);
    const lines = stripLineComments(stripped.split(/\r?\n/));
    scanDeclarations(normalizedFile, lines, 0, findings, rawLines);
    scanCommonText(normalizedFile, lines, findings, rawLines);
    return findings;
  }
  if (normalizedFile.endsWith('.svelte')) {
    const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style\b[^>]*>/gi;
    const scriptRegex = /<script\b[^>]*>([\s\S]*?)<\/script\b[^>]*>/gi;
    styleRegex.lastIndex = 0;
    let styleMatch;
    while ((styleMatch = styleRegex.exec(rawText)) !== null) {
      const styleStartLine = rawText.slice(0, styleMatch.index).split(/\r?\n/).length - 1;
      const styleText = stripBlockComments(styleMatch[1]);
      const styleLines = stripLineComments(styleText.split(/\r?\n/));
      scanDeclarations(normalizedFile, styleLines, styleStartLine, findings, rawLines);
      scanCommonText(normalizedFile, styleLines, findings, rawLines);
    }
    const markup = rawText
      .replace(/<style\b[^>]*>[\s\S]*?<\/style\b[^>]*>/gi, (match) => match.replace(/[^\n]/g, ' '))
      .replace(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/gi, (match) => match.replace(/[^\n]/g, ' '));
    const markupLines = stripHtmlComments(markup).split(/\r?\n/);
    scanCommonText(normalizedFile, markupLines, findings, rawLines, { markup: true });
    scriptRegex.lastIndex = 0;
    let scriptMatch;
    while ((scriptMatch = scriptRegex.exec(rawText)) !== null) {
      const scriptStartLine = rawText.slice(0, scriptMatch.index).split(/\r?\n/).length - 1;
      const scriptText = stripBlockComments(scriptMatch[1]);
      const scriptLines = stripLineComments(scriptText.split(/\r?\n/));
      const localFindings = [];
      scanCommonText(normalizedFile, scriptLines, localFindings, rawLines);
      for (const finding of localFindings) {
        // Script offsets are relative to the full Svelte file.
        if (scriptStartLine > 0) {
          finding.line += scriptStartLine + 1;
        }
        findings.push(finding);
      }
    }
    return findings;
  }
  if (normalizedFile.endsWith('.ts')) {
    const stripped = stripBlockComments(rawText);
    const lines = stripLineComments(stripped.split(/\r?\n/));
    scanCommonText(normalizedFile, lines, findings, rawLines);
    return findings;
  }
  if (normalizedFile.endsWith('.html')) {
    const stripped = stripHtmlComments(rawText);
    const lines = stripped.split(/\r?\n/);
    scanCommonText(normalizedFile, lines, findings, rawLines, { markup: true });
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (/<style\b/i.test(line)) {
        findings.push(makeFinding(normalizedFile, index + 1, 'style-block'));
      }
      for (const match of line.matchAll(/<script\b([^>]*)>/gi)) {
        if (!/\bsrc\s*=/.test(match[1])) {
          findings.push(makeFinding(normalizedFile, index + 1, 'inline-script'));
        }
      }
    }
    return findings;
  }
  return findings;
}

export function checkTokenContract(content) {
  const findings = [];
  for (const token of REQUIRED_TOKENS) {
    const pattern = new RegExp(`${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*[^;\\s][^;]*;`);
    if (!pattern.test(content)) {
      findings.push(makeFinding('web/src/styles/tokens.css', 0, 'missing-token', { detail: token }));
    }
  }
  return findings;
}

function collectSourceFiles(root) {
  const files = [...HTML_ENTRIES.filter((entry) => existsSync(join(root, entry)))];
  const srcRoot = join(root, 'web/src');
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      const rel = normalizePath(relative(root, path));
      if (entry.isDirectory()) {
        if (rel.endsWith('web/src/assets/fonts')) {
          continue;
        }
        walk(path);
      } else if (/\.(ts|svelte|css)$/.test(entry.name)) {
        files.push(rel);
      }
    }
  };
  if (existsSync(srcRoot)) {
    walk(srcRoot);
  }
  return files.sort();
}

function walkAll(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkAll(path));
    } else {
      files.push(path);
    }
  }
  return files;
}

function gzipSize(buffer) {
  return gzipSync(buffer, { level: 9 }).length;
}

export function auditDist(root, expectedBase = '') {
  const distDir = join(root, 'web/dist');
  const findings = [];
  if (!existsSync(distDir)) {
    return { findings, skipped: true, files: 0 };
  }
  const allFiles = walkAll(distDir);
  const htmlFiles = allFiles.filter((file) => file.toLowerCase().endsWith('.html'));
  for (const page of HTML_ENTRIES) {
    const relativePage = page.replace(/^web\//, '');
    const fullPath = join(distDir, relativePage);
    if (!existsSync(fullPath)) {
      findings.push(makeFinding('dist', 0, 'missing-page', { detail: relativePage }));
      continue;
    }
    const buffer = readFileSync(fullPath);
    if (buffer.length > HTML_BUDGET) {
      findings.push(makeFinding('dist', 0, 'html-budget', { detail: `${relativePage} ${buffer.length} B` }));
    }
    const html = buffer.toString('utf8');
    for (const finding of scanSourceFile(relativePage, html)) {
      findings.push(makeFinding('dist', finding.line, finding.rule, {
        detail: `${relativePage}${finding.detail ? ` ${finding.detail}` : ''}`,
      }));
    }
    if (/\sstyle\s*=/i.test(html) || /<style\b/i.test(html)) {
      findings.push(makeFinding('dist', 0, 'inline-style', { detail: relativePage }));
    }
  }

  const cssFiles = allFiles.filter((file) => file.toLowerCase().endsWith('.css'));
  let cssRaw = 0;
  let cssGzip = 0;
  for (const file of cssFiles) {
    const buffer = readFileSync(file);
    cssRaw += buffer.length;
    cssGzip += gzipSize(buffer);
  }
  if (cssRaw > CSS_BUDGET.raw || cssGzip > CSS_BUDGET.gzip) {
    findings.push(
      makeFinding('dist', 0, 'css-budget', {
        detail: `${cssRaw} B raw / ${cssGzip} B gzip (budgets ${CSS_BUDGET.raw} / ${CSS_BUDGET.gzip})`,
      }),
    );
  }

  const jsFiles = allFiles.filter((file) => file.toLowerCase().endsWith('.js'));
  let routeRaw = 0;
  let routeGzip = 0;
  let sharedRaw = 0;
  let sharedGzip = 0;
  let workerRaw = 0;
  let workerGzip = 0;
  const perRoute = [];
  for (const file of jsFiles) {
    const buffer = readFileSync(file);
    const base = file.split(/[\\/]/).pop() ?? '';
    const gz = gzipSize(buffer);
    if (/^(random|group)-.*\.js$/i.test(base)) {
      perRoute.push({ name: base, raw: buffer.length, gzip: gz });
    } else if (/^wasm-worker-.*\.js$/i.test(base)) {
      workerRaw += buffer.length;
      workerGzip += gz;
    } else {
      sharedRaw += buffer.length;
      sharedGzip += gz;
    }
  }
  for (const route of perRoute) {
    routeRaw += route.raw;
    routeGzip += route.gzip;
    if (route.raw > JS_BUDGET.routeRaw || route.gzip > JS_BUDGET.routeGzip) {
      findings.push(makeFinding('dist', 0, 'route-js-budget', { detail: `${route.name} ${route.raw} B / ${route.gzip} B gz` }));
    }
  }
  if (sharedRaw > JS_BUDGET.sharedRaw || sharedGzip > JS_BUDGET.sharedGzip) {
    findings.push(makeFinding('dist', 0, 'shared-js-budget', { detail: `${sharedRaw} B raw / ${sharedGzip} B gzip` }));
  }
  const totalRaw = routeRaw + sharedRaw + workerRaw;
  const totalGzip = routeGzip + sharedGzip + workerGzip;
  if (totalRaw > JS_BUDGET.totalRaw || totalGzip > JS_BUDGET.totalGzip) {
    findings.push(makeFinding('dist', 0, 'total-js-budget', { detail: `${totalRaw} B raw / ${totalGzip} B gzip` }));
  }

  let fontTotal = 0;
  let fontLatin = 0;
  for (const file of allFiles) {
    const lower = file.toLowerCase();
    if (lower.endsWith('.woff2')) {
      const size = statSync(file).size;
      fontTotal += size;
      const base = lower.split(/[\\/]/).pop() ?? '';
      if (/latin-wght-normal/.test(base) && !/latin-ext/.test(base)) {
        fontLatin += size;
      }
    }
  }
  if (fontTotal > FONT_BUDGET.total || fontLatin > FONT_BUDGET.latinInitial) {
    findings.push(makeFinding('dist', 0, 'font-budget', { detail: `${fontTotal} B total / ${fontLatin} B Latin initial` }));
  }

  const wasmCandidates = [
    join(distDir, 'wasm/toolboxd_wasm_bg.wasm'),
    join(root, 'web/public/wasm/toolboxd_wasm_bg.wasm'),
  ];
  for (const wasmPath of wasmCandidates.filter((candidate) => existsSync(candidate))) {
    const buffer = readFileSync(wasmPath);
    const gz = gzipSize(buffer);
    if (buffer.length > WASM_BUDGET.raw || gz > WASM_BUDGET.gzip) {
      findings.push(makeFinding('dist', 0, 'wasm-budget', { detail: `${buffer.length} B raw / ${gz} B gzip` }));
    }
  }

  for (const file of allFiles) {
    const rel = normalizePath(relative(distDir, file));
    const lower = rel.toLowerCase();
    if (lower.endsWith('.map')) {
      findings.push(makeFinding('dist', 0, 'source-map', { detail: rel }));
    }
    if (RASTER_EXTENSIONS.some((extension) => lower.endsWith(extension))) {
      findings.push(makeFinding('dist', 0, 'raster-asset', { detail: rel }));
    }
    if (lower === 'sitemap.xml' || rel.split('/').includes('.git')) {
      findings.push(makeFinding('dist', 0, 'forbidden-file', { detail: rel }));
    }
    if (lower.endsWith('.js')) {
      const js = readFileSync(file, 'utf8');
      if (/sourceMappingURL/.test(js)) {
        findings.push(makeFinding('dist', 0, 'source-map-url', { detail: rel }));
      }
      if (/console\.(log|debug|info)\s*\(/.test(js)) {
        findings.push(makeFinding('dist', 0, 'debug-console', { detail: rel }));
      }
      if (/github\.com\/seanm03\/project-shovel\/(blob|raw)|raw\.githubusercontent/i.test(js)) {
        findings.push(makeFinding('dist', 0, 'source-url', { detail: rel }));
      }
      if (/\/src\/(routes|lib|styles)\//.test(js)) {
        findings.push(makeFinding('dist', 0, 'source-path', { detail: rel }));
      }
    }
  }

  const assetUrls = [];
  for (const file of htmlFiles) {
    const html = readFileSync(file, 'utf8');
    for (const match of html.matchAll(/\s(?:src|href)="(\/[^"]+)"/g)) {
      const url = match[1];
      if (/\/(?:assets|wasm|licenses)\//.test(url)) {
        assetUrls.push(url);
      }
    }
  }
  if (assetUrls.length > 0) {
    let base = expectedBase;
    if (!base) {
      const sample = assetUrls.find((url) => url.includes('/assets/'));
      base = sample ? sample.slice(0, sample.indexOf('/assets/') + 1) : '/';
    }
    for (const url of assetUrls) {
      if (!url.startsWith(base)) {
        findings.push(makeFinding('dist', 0, 'base-path', { detail: `${url} should start with ${base}` }));
      }
    }
  }

  return { findings, skipped: false, files: allFiles.length };
}

export function runGuard({ root = process.cwd(), dist = true, base = '' } = {}) {
  const findings = [];
  const sourceFiles = collectSourceFiles(root);
  for (const file of sourceFiles) {
    const content = readFileSync(join(root, file), 'utf8');
    if (!content.endsWith('\n')) {
      findings.push(makeFinding(file, 0, 'eof-newline'));
    }
    findings.push(...scanSourceFile(file, content));
  }
  const tokensPath = join(root, 'web/src/styles/tokens.css');
  if (existsSync(tokensPath)) {
    findings.push(...checkTokenContract(readFileSync(tokensPath, 'utf8')));
  } else {
    findings.push(makeFinding('web/src/styles/tokens.css', 0, 'missing-tokens-file'));
  }
  let distResult = { findings: [], skipped: true, files: 0 };
  if (dist) {
    distResult = auditDist(root, base);
    findings.push(...distResult.findings);
  }
  return { findings, sourceFiles: sourceFiles.length, distFiles: distResult.files, distSkipped: distResult.skipped };
}

function formatFinding(finding) {
  const location = finding.file === 'dist' ? 'dist' : `${finding.file}${finding.line ? `:${finding.line}` : ''}`;
  return `${location}:${finding.rule}${finding.detail ? ` (${finding.detail})` : ''}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const rootArg = args.find((arg) => arg.startsWith('--root='));
  const baseArg = args.find((arg) => arg.startsWith('--base='));
  const root = rootArg ? rootArg.slice('--root='.length) : process.cwd();
  const result = runGuard({
    root,
    base: baseArg ? baseArg.slice('--base='.length) : '',
    dist: !args.includes('--no-dist'),
  });
  const sorted = [...new Set(result.findings.map(formatFinding))].sort();
  if (sorted.length > 0) {
    for (const finding of sorted) {
      console.error(`check-ui-guard: ${finding}`);
    }
    console.error(`check-ui-guard: ${sorted.length} finding(s) across ${result.sourceFiles} source files.`);
    process.exit(1);
  }
  console.log(
    `check-ui-guard: ${result.sourceFiles} source files and ${result.distSkipped ? 0 : result.distFiles} built files passed.`,
  );
}
