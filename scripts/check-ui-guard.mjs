#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';
import {
  CSS_BUDGET,
  FONT_BUDGET,
  HTML_BUDGET,
  JS_BUDGET,
  WASM_BUDGET,
  distHtmlFindings,
  distScriptFindings,
  forbiddenDistFileFindings,
  resolveRepositorySlug,
  sourceUrlPattern,
} from './guard-shared.mjs';

const HTML_ENTRIES = ['web/index.html', 'web/404.html', 'web/random/index.html', 'web/group/index.html'];
const RAW_VALUE_PROPERTIES =
  /^(?:padding|margin|inset|border|border-(?:top|right|bottom|left|radius|width)|border-(?:block|inline)(?:-start|-end)?|width|height|min-(?:width|height)|max-(?:width|height)|gap|row-gap|column-gap|top|right|bottom|left|font-size|letter-spacing|line-height|stroke-width|transition|animation(?:-duration)?|box-shadow|filter|flex|grid-template-columns|z-index|outline-width|outline-offset|background-size|text-underline-offset|text-decoration-thickness)/i;
const UNITLESS_RAW_PROPERTIES = /^(?:line-height|stroke-width|z-index)$/i;
const UNITS = /(?<![-\w])-?\d*\.?\d+(?:px|rem|em|ch|ms|s|vw|vh|cqw|%)(?![\w-])/g;
const UNITLESS_NUMBER = /(?<![-\w.])-?\d*\.?\d+(?![\w.%])/g;
const NAMED_COLOR_PROPERTIES =
  /^(?:color|background(?:-color|-image)?|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|fill|stroke|box-shadow|text-shadow|text-decoration-color|caret-color|accent-color|column-rule(?:-color)?)$/i;
const NAMED_CSS_COLORS = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown ' +
    'burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan ' +
    'darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid ' +
    'darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet ' +
    'deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ' +
    'ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki ' +
    'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow ' +
    'lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray ' +
    'lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine ' +
    'mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise ' +
    'mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab ' +
    'orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru ' +
    'pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown ' +
    'seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan ' +
    'teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen'
  ).split(' '),
);
const TEXT_FILE_PATTERN =
  /\.(?:md|txt|ya?ml|toml|json|jsonc|mjs|cjs|js|ts|svelte|css|html|rs|sh|ps1|psm1|psd1)$/i;
const TEXT_BASENAMES = new Set(['cargo.lock', '.gitignore', '.gitattributes', 'license', 'notice']);
const PRIVACY_APIS =
  /\b(?:fetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|localStorage|sessionStorage|indexedDB|document\.cookie|console\.(?:log|debug|info)\s*\(|analytics\b|gtag\b)/;
const REMOTE_URL = /https?:\/\/[^\s"'`<>)]+/g;
// Approved CSP image host: allowed only as the exact literal inside the uniform
// CSP meta img-src directive. Any other origin, wildcard, or asset URL reference
// still reports `remote-url`.
const APPROVED_CSP_IMAGE_SOURCE = 'https://image.tmdb.org';
const APPROVED_CSP_IMAGE_DIRECTIVE = "img-src 'self' data: https://image.tmdb.org";
// BYOK allowlist: the API origin is permitted only as the exact literal in the
// uniform CSP connect-src directive, in the BYOK transport module with the exact
// /3/ API prefix, and for the one key-panel settings link.
const APPROVED_CSP_CONNECT_SOURCE = 'https://api.themoviedb.org';
const APPROVED_CSP_CONNECT_DIRECTIVE = "connect-src 'self' https://api.themoviedb.org";
const APPROVED_TMDB_API_PREFIX = 'https://api.themoviedb.org/3/';
const TMDB_BYOK_MODULE = 'web/src/lib/core/tmdb-byok.ts';
const APPROVED_TMDB_SETTINGS_LINK = 'https://www.themoviedb.org/settings/api';
const TMDB_KEY_PANEL_FILE = 'web/src/lib/components/TmdbKeyPanel.svelte';
const CSP_META_TAG = /http-equiv\s*=\s*["']Content-Security-Policy["']/i;

function isApprovedCspImageSource(line, url, markup, index) {
  if (!markup || !CSP_META_TAG.test(line)) {
    return false;
  }
  const directiveIndex = line.indexOf(APPROVED_CSP_IMAGE_DIRECTIVE);
  if (directiveIndex < 0) {
    return false;
  }
  const sourceIndex =
    directiveIndex + APPROVED_CSP_IMAGE_DIRECTIVE.length - APPROVED_CSP_IMAGE_SOURCE.length;
  if ((index ?? sourceIndex) !== sourceIndex) {
    return false;
  }
  return url === APPROVED_CSP_IMAGE_SOURCE || url === `${APPROVED_CSP_IMAGE_SOURCE};`;
}

function isApprovedCspConnectSource(line, url, markup, index) {
  if (!markup || !CSP_META_TAG.test(line)) {
    return false;
  }
  const directiveIndex = line.indexOf(APPROVED_CSP_CONNECT_DIRECTIVE);
  if (directiveIndex < 0) {
    return false;
  }
  const sourceIndex =
    directiveIndex + APPROVED_CSP_CONNECT_DIRECTIVE.length - APPROVED_CSP_CONNECT_SOURCE.length;
  return (
    (index ?? sourceIndex) === sourceIndex &&
    (url === APPROVED_CSP_CONNECT_SOURCE || url === `${APPROVED_CSP_CONNECT_SOURCE};`)
  );
}

function cspConnectSources(line) {
  const match = line.match(/connect-src\s+([^;"]*)/i);
  if (!match) {
    return null;
  }
  return match[1].trim().split(/\s+/).filter(Boolean);
}

function isApprovedByokEndpoint(file, url) {
  return file === TMDB_BYOK_MODULE && url.startsWith(APPROVED_TMDB_API_PREFIX);
}

function isApprovedTmdbSettingsLink(file, url) {
  return file === TMDB_KEY_PANEL_FILE && url === APPROVED_TMDB_SETTINGS_LINK;
}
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

const ANNOTATION_ALLOWLIST = [
  { file: 'web/src/lib/core/http.ts', rule: 'privacy-network-api' },
  { file: 'web/src/lib/core/tmdb-byok.ts', rule: 'privacy-network-api' },
  { file: 'web/src/lib/core/browser-storage.ts', rule: 'privacy-network-api' },
];

function isAnnotationAllowed(file, rule) {
  return ANNOTATION_ALLOWLIST.some((entry) => entry.file === file && entry.rule === rule);
}

function allowedAnnotationRules(file) {
  return new Set(ANNOTATION_ALLOWLIST.filter((entry) => entry.file === file).map((entry) => entry.rule));
}

function hasAllowedAnnotationRule(file) {
  return allowedAnnotationRules(file).size > 0;
}

function addAnnotationMisuseFindings(file, rawLines, findings) {
  const allowed = allowedAnnotationRules(file);
  if (allowed.size === 0) {
    return;
  }
  rawLines.forEach((line, rawIndex) => {
    const match = line.match(/ui-guard-allow:\s*(.*)$/);
    const reason = match ? match[1].replace(/\*\/|--!?>/g, '').trim() : '';
    if (!reason) {
      return;
    }
    const coveredLines = [rawIndex + 1, rawIndex + 2];
    const misused = findings.some(
      (finding) =>
        coveredLines.includes(finding.line) &&
        !finding.rule.startsWith('guard-annotation') &&
        !allowed.has(finding.rule),
    );
    if (misused) {
      findings.push(makeFinding(file, rawIndex + 1, 'guard-annotation-not-allowed'));
    }
  });
}

function dedupeFindings(findings) {
  const seen = new Set();
  return findings.filter((finding) => {
    const key = `${finding.file}|${finding.line}|${finding.rule}|${finding.detail ?? ''}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function findAnnotation(lines, index) {
  for (const candidate of [index, index - 1]) {
    const line = lines[candidate];
    if (!line || !line.includes('ui-guard-allow')) {
      continue;
    }
    const match = line.match(/ui-guard-allow:\s*(.*)$/);
    if (match) {
      return {
        line: candidate,
        reason: match[1].replace(/\*\/|--!?>/g, '').trim(),
      };
    }
  }
  return null;
}

function reportAnnotation(file, annotation, globalIndex, findings) {
  if (!annotation || annotation.line !== globalIndex) {
    return;
  }
  if (!annotation.reason) {
    findings.push(makeFinding(file, globalIndex + 1, 'guard-annotation-missing-reason'));
  } else if (!hasAllowedAnnotationRule(file)) {
    findings.push(makeFinding(file, globalIndex + 1, 'guard-annotation-not-allowed'));
  }
}

function stripBlockComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

function stripHtmlComments(text) {
  return text.replace(/<!--[\s\S]*?--!?>/g, (match) => match.replace(/[^\n]/g, ' '));
}

function stripTrailingLineComment(line) {
  let quote = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      if (char === '\\') {
        index += 1;
      } else if (char === quote) {
        quote = null;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      continue;
    }
    if (char === '/' && line[index + 1] !== '/' && line[index + 1] !== '*') {
      let previous = index - 1;
      while (previous >= 0 && /\s/.test(line[previous])) {
        previous -= 1;
      }
      const previousChar = previous >= 0 ? line[previous] : '';
      const keywordBefore = /\b(?:return|case|throw|typeof|void|delete|in|of|yield|await)$/.test(
        line.slice(0, index).trimEnd(),
      );
      if (previous < 0 || /[=(:,!&|?{};[\]]/.test(previousChar) || keywordBefore) {
        let inClass = false;
        for (let cursor = index + 1; cursor < line.length; cursor += 1) {
          const current = line[cursor];
          if (current === '\\') {
            cursor += 1;
            continue;
          }
          if (current === '[') {
            inClass = true;
            continue;
          }
          if (current === ']') {
            inClass = false;
            continue;
          }
          if (current === '/' && !inClass) {
            index = cursor;
            break;
          }
        }
        continue;
      }
    }
    if (char === '/' && line[index + 1] === '/' && line[index - 1] !== ':') {
      return line.slice(0, index);
    }
  }
  return line;
}

function stripLineComments(lines) {
  return lines.map(stripTrailingLineComment);
}

function makeFinding(file, line, rule, extra = {}) {
  return { file, line, rule, ...extra };
}

function scanDeclarations(file, lines, offset, findings, rawLines) {
  for (let index = 0; index < lines.length; index += 1) {
    const globalIndex = offset + index;
    const line = lines[index];
    const annotation = findAnnotation(rawLines, globalIndex);
    reportAnnotation(file, annotation, globalIndex, findings);
    const allowRaw = Boolean(annotation?.reason && isAnnotationAllowed(file, 'raw-design-value'));
    const allowColor = Boolean(annotation?.reason && isAnnotationAllowed(file, 'raw-color'));
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('@')) {
      continue;
    }
    if (
      !allowColor &&
      !isTokensFile(file) &&
      /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/.test(line)
    ) {
      findings.push(makeFinding(file, globalIndex + 1, 'raw-color'));
    }
    const declaration = /(?:^|[;{])\s*([a-z-]+)\s*:\s*([^;{}]+)/gi;
    let match;
    while ((match = declaration.exec(line)) !== null) {
      const property = match[1];
      let value = match[2];
      let previous;
      do {
        previous = value;
        value = value.replace(/var\([^()]*(?:\([^()]*\)[^()]*)*\)/g, '');
      } while (value !== previous);
      if (!allowColor && !isTokensFile(file) && NAMED_COLOR_PROPERTIES.test(property)) {
        const named = (value.match(/[a-zA-Z]+/g) ?? []).filter((token) =>
          NAMED_CSS_COLORS.has(token.toLowerCase()),
        );
        if (named.length > 0) {
          findings.push(
            makeFinding(file, globalIndex + 1, 'raw-color', {
              detail: `${property}: ${[...new Set(named.map((token) => token.toLowerCase()))].join(', ')}`,
            }),
          );
        }
      }
      if (!allowRaw && UNITLESS_RAW_PROPERTIES.test(property)) {
        const unitless = (value.match(UNITLESS_NUMBER) ?? []).filter((token) => token !== '0');
        if (unitless.length > 0) {
          findings.push(
            makeFinding(file, globalIndex + 1, 'raw-design-value', {
              detail: `${property}: ${unitless.join(', ')}`,
            }),
          );
        }
      }
      if (allowRaw || !RAW_VALUE_PROPERTIES.test(property)) {
        continue;
      }
      const numbers = value.match(UNITS) ?? [];
      const disallowed = numbers.filter((token) => !['0', '100%', '1px', '-1px'].includes(token));
      if (disallowed.length > 0) {
        findings.push(
          makeFinding(file, globalIndex + 1, 'raw-design-value', {
            detail: `${property}: ${disallowed.join(', ')}`,
          }),
        );
      }
    }
  }
}

function scanCommonText(file, lines, findings, rawLines, { markup = false, offset = 0 } = {}) {
  const allowUriRegex = file === 'web/src/lib/core/uri.ts';
  for (let index = 0; index < lines.length; index += 1) {
    const globalIndex = offset + index;
    const line = lines[index];
    const annotation = findAnnotation(rawLines, globalIndex);
    reportAnnotation(file, annotation, globalIndex, findings);
    const allows = (rule) =>
      Boolean(annotation?.reason && isAnnotationAllowed(file, rule));
    if (!allowUriRegex && !allows('remote-url')) {
      for (const match of line.matchAll(REMOTE_URL)) {
        if (match[0].startsWith('http://www.w3.org/')) {
          continue;
        }
        if (
          isApprovedCspImageSource(line, match[0], markup, match.index ?? 0) ||
          isApprovedCspConnectSource(line, match[0], markup, match.index ?? 0) ||
          isApprovedByokEndpoint(file, match[0]) ||
          isApprovedTmdbSettingsLink(file, match[0])
        ) {
          continue;
        }
        findings.push(makeFinding(file, globalIndex + 1, 'remote-url', { detail: match[0] }));
      }
    }
    if (markup && CSP_META_TAG.test(line)) {
      const sources = cspConnectSources(line);
      if (!sources) {
        findings.push(
          makeFinding(file, globalIndex + 1, 'remote-url', {
            detail: 'missing connect-src',
          }),
        );
      } else if (sources.join(' ') !== "'self' https://api.themoviedb.org") {
        findings.push(
          makeFinding(file, globalIndex + 1, 'remote-url', {
            detail: `connect-src ${sources.join(' ')}`,
          }),
        );
      }
    }
    if (!allows('privacy-network-api') && PRIVACY_APIS.test(line)) {
      findings.push(makeFinding(file, globalIndex + 1, 'privacy-network-api'));
    }
    if (!allows('remote-font') && /fonts\.googleapis|fonts\.gstatic|data:font\//i.test(line)) {
      findings.push(makeFinding(file, globalIndex + 1, 'remote-font'));
    }
    if (!allows('obsolete-display-name')) {
      for (const name of OBSOLETE_NAMES) {
        if (line.includes(name)) {
          findings.push(
            makeFinding(file, globalIndex + 1, 'obsolete-display-name', { detail: name }),
          );
        }
      }
    }
    if (!allows('html-injection') && /\{@html\b/.test(line)) {
      findings.push(makeFinding(file, globalIndex + 1, 'html-injection'));
    }
    if (!allows('javascript-url') && /\bjavascript\s*:/i.test(line)) {
      findings.push(makeFinding(file, globalIndex + 1, 'javascript-url'));
    }
    if (markup) {
      if (!allows('inline-style') && /\sstyle\s*=/i.test(line)) {
        findings.push(makeFinding(file, globalIndex + 1, 'inline-style'));
      }
      if (!allows('inline-style-directive') && /(?<![-\w])style\s*:/.test(line)) {
        findings.push(makeFinding(file, globalIndex + 1, 'inline-style-directive'));
      }
      if (!allows('inline-handler') && /\son[a-z]+\s*=\s*["']/i.test(line)) {
        findings.push(makeFinding(file, globalIndex + 1, 'inline-handler'));
      }
    }
  }
}

export function scanSourceFile(file, content) {
  const normalizedFile = normalizePath(file);
  const findings = [];
  const rawText = content;
  const rawLines = rawText.split(/\r?\n/);
  const finalize = () => {
    addAnnotationMisuseFindings(normalizedFile, rawLines, findings);
    return dedupeFindings(findings);
  };
  if (normalizedFile.endsWith('.css')) {
    const stripped = stripBlockComments(rawText);
    const lines = stripLineComments(stripped.split(/\r?\n/));
    scanDeclarations(normalizedFile, lines, 0, findings, rawLines);
    scanCommonText(normalizedFile, lines, findings, rawLines);
    return finalize();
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
      scanCommonText(normalizedFile, styleLines, findings, rawLines, { offset: styleStartLine });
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
      scanCommonText(normalizedFile, scriptLines, findings, rawLines, {
        offset: scriptStartLine,
      });
    }
    return finalize();
  }
  if (normalizedFile.endsWith('.ts')) {
    const stripped = stripBlockComments(rawText);
    const lines = stripLineComments(stripped.split(/\r?\n/));
    scanCommonText(normalizedFile, lines, findings, rawLines);
    return finalize();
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
    return finalize();
  }
  return finalize();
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
  const repositorySlug = resolveRepositorySlug({ root });
  const sourceUrlRegex = sourceUrlPattern(repositorySlug);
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
  let glueRaw = 0;
  let glueGzip = 0;
  let workerRaw = 0;
  let workerGzip = 0;
  const perRoute = [];
  for (const file of jsFiles) {
    const buffer = readFileSync(file);
    const normalized = file.split('\\').join('/');
    const base = file.split(/[\\/]/).pop() ?? '';
    const gz = gzipSize(buffer);
    if (/^(random|group)-.*\.js$/i.test(base)) {
      perRoute.push({ name: base, raw: buffer.length, gzip: gz });
    } else if (/^wasm-worker-.*\.js$/i.test(base)) {
      workerRaw += buffer.length;
      workerGzip += gz;
    } else if (/(?:^|\/)wasm\/toolboxd_wasm\.js$/i.test(normalized)) {
      glueRaw += buffer.length;
      glueGzip += gz;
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
  if (glueRaw > JS_BUDGET.wasmGlueRaw || glueGzip > JS_BUDGET.wasmGlueGzip) {
    findings.push(makeFinding('dist', 0, 'wasm-glue-js-budget', { detail: `${glueRaw} B raw / ${glueGzip} B gzip` }));
  }
  const totalRaw = routeRaw + sharedRaw + glueRaw + workerRaw;
  const totalGzip = routeGzip + sharedGzip + glueGzip + workerGzip;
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
    for (const rule of forbiddenDistFileFindings(rel)) {
      findings.push(makeFinding('dist', 0, rule, { detail: rel }));
    }
    if (lower.endsWith('.js')) {
      const js = readFileSync(file, 'utf8');
      for (const rule of distScriptFindings(js, sourceUrlRegex)) {
        findings.push(makeFinding('dist', 0, rule, { detail: rel }));
      }
    }
    if (lower.endsWith('.html')) {
      const html = readFileSync(file, 'utf8');
      for (const rule of distHtmlFindings(html)) {
        findings.push(makeFinding('dist', 0, rule, { detail: rel }));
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

function collectTrackedTextFiles(root) {
  let tracked;
  try {
    tracked = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' })
      .split('\0')
      .filter(Boolean);
  } catch {
    return [];
  }
  return tracked.filter((file) => {
    const normalized = normalizePath(file);
    if (normalized.startsWith('fixtures/') || normalized.startsWith('fuzz/corpus/')) {
      return false;
    }
    const baseName = normalized.split('/').pop().toLowerCase();
    return TEXT_BASENAMES.has(baseName) || TEXT_FILE_PATTERN.test(normalized);
  });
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
  const checkedFiles = new Set(sourceFiles);
  for (const file of collectTrackedTextFiles(root)) {
    if (checkedFiles.has(file)) {
      continue;
    }
    const buffer = readFileSync(join(root, file));
    if (buffer.includes(0)) {
      continue;
    }
    if (!buffer.toString('utf8').endsWith('\n')) {
      findings.push(makeFinding(file, 0, 'eof-newline'));
    }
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
