import { execFileSync } from 'node:child_process';

export const CSS_BUDGET = { raw: 45_000, gzip: 9_500 };
export const HTML_BUDGET = 8_192;
// JS budgets raised for the shipped opt-in TMDB metadata UX (owner approvals ID-01
// and ID-02, 2026-12-25; ID-02 covers the larger real WASM-mode build measured in CI).
// Local ADR 0008 records the JS deviations; local ADR 0005 records the CSS budget.
// BYOK metadata (2026-12-26) raised the Random route, shared JS, and total JS budgets
// (local ADR 0010; amended after CI measured the WASM-mode build including wasm glue)
// and the WASM raw/gzip budgets (local ADR 0011). CSS, HTML, and font budgets are unchanged.
export const JS_BUDGET = {
  routeRaw: 46_000,
  routeGzip: 14_500,
  sharedRaw: 135_000,
  sharedGzip: 45_000,
  totalRaw: 200_000,
  totalGzip: 67_000,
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
