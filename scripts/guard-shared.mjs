import { execFileSync } from 'node:child_process';

export const CSS_BUDGET = { raw: 47_000, gzip: 9_700 };
export const HTML_BUDGET = 8_192;
// JS budgets include approved increases for the opt-in TMDB metadata UX, the
// GitHub Pages BYOK metadata flow, local browser storage with the TMDb request
// meter, and the shared BYOK controller plus metadata UX hardening; real
// WASM-mode builds measured in CI set the authoritative totals. WASM raw/gzip
// budgets were raised for BYOK shared logic.
// The generated wasm-bindgen glue (dist/wasm/toolboxd_wasm.js) is bounded by
// its own bucket instead of being counted as authored shared JS (ADR 0014);
// total JS still includes it. ADR 0017 raised the shared gzip and total JS
// budgets for the per-watchlist saved metadata cache (WASM mode measured
// 128,170/44,660 shared and 228,350/73,901 total; local fake mode measured
// 143,897/49,118 shared and 242,519/78,243 total); route, shared raw, glue,
// CSS, HTML, and font budgets are unchanged.
export const JS_BUDGET = {
  routeRaw: 46_000,
  routeGzip: 14_500,
  sharedRaw: 147_000,
  sharedGzip: 50_000,
  wasmGlueRaw: 26_000,
  wasmGlueGzip: 10_000,
  totalRaw: 245_000,
  totalGzip: 80_000,
};
export const FONT_BUDGET = { total: 204_800, latinInitial: 117_760 };
export const WASM_BUDGET = { raw: 590_000, gzip: 270_000 };
export const RASTER_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico'];

export const DEFAULT_REPOSITORY_SLUG = 'seanm03/project-shovel';

export function resolveRepositorySlug({ env = process.env, root = process.cwd() } = {}) {
  const fromEnv = (env.GITHUB_REPOSITORY ?? '').trim();
  if (/^[^/\s]+\/[^/\s]+$/.test(fromEnv)) {
    return fromEnv;
  }
  try {
    const remote = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const match = remote.match(/github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?$/i);
    if (match) {
      return `${match[1]}/${match[2]}`;
    }
  } catch {
    // Fall back to the default slug when git metadata is unavailable.
  }
  return DEFAULT_REPOSITORY_SLUG;
}

export function sourceUrlPattern(repositorySlug = DEFAULT_REPOSITORY_SLUG) {
  const escaped = repositorySlug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`github\\.com\\/${escaped}\\/(?:blob|raw)|raw\\.githubusercontent`, 'i');
}

export const SOURCE_PATH_PATTERN = /\/src\/(routes|lib|styles)\//;

export function forbiddenDistFileFindings(relativePath) {
  const normalized = relativePath.split('\\').join('/');
  const lower = normalized.toLowerCase();
  const rules = [];
  if (lower.endsWith('.map')) {
    rules.push('source-map');
  }
  if (RASTER_EXTENSIONS.some((extension) => lower.endsWith(extension))) {
    rules.push('raster-asset');
  }
  if (lower === 'sitemap.xml' || normalized.split('/').includes('sitemap.xml')) {
    rules.push('sitemap');
  }
  if (normalized.split('/').includes('.git')) {
    rules.push('git-metadata');
  }
  return rules;
}

export function distScriptFindings(content, sourceUrlRegex) {
  const rules = [];
  if (/sourceMappingURL/.test(content)) {
    rules.push('source-map-url');
  }
  if (/console\.(log|debug|info)\s*\(/.test(content)) {
    rules.push('debug-console');
  }
  if (sourceUrlRegex.test(content)) {
    rules.push('source-url');
  }
  if (SOURCE_PATH_PATTERN.test(content)) {
    rules.push('source-path');
  }
  return rules;
}

export function distHtmlFindings(content) {
  return SOURCE_PATH_PATTERN.test(content) ? ['source-path'] : [];
}
