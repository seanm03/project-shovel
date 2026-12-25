#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { RASTER_EXTENSIONS, resolveRepositorySlug, sourceUrlPattern } from './guard-shared.mjs';

export const PAGES = ['index.html', '404.html', 'random/index.html', 'group/index.html'];
export const ROBOTS_TOKENS = [
  'Google-Extended',
  'GPTBot',
  'OAI-SearchBot',
  'ClaudeBot',
  'Claude-SearchBot',
  'PerplexityBot',
  'CCBot',
  'Applebot-Extended',
  '__usage_ai-training',
];

function walk(dir) {
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(path));
    } else {
      files.push(path);
    }
  }
  return files;
}

export function runDistCheck({
  distDir = 'web/dist',
  expectedBase = '',
  root = process.cwd(),
  repositorySlug = resolveRepositorySlug({ root }),
} = {}) {
  const findings = [];
  const find = (rule, detail) => findings.push(`${rule}: ${detail}`);
  if (!existsSync(distDir) || !statSync(distDir).isDirectory()) {
    return { findings, files: 0, missing: true };
  }
  const sourceUrlRegex = sourceUrlPattern(repositorySlug);

  for (const page of PAGES) {
    const path = join(distDir, page);
    if (!existsSync(path)) {
      find('missing-page', page);
      continue;
    }
    const html = readFileSync(path, 'utf8');
    const headMatch = html.match(/<head>([\s\S]*?)<\/head>/i);
    const head = headMatch ? headMatch[1] : '';
    if (!head) {
      find('missing-head', page);
    }
    const headBeforeAssets = head.split(/<script\b|<link\s+rel="stylesheet"|<style\b/i)[0] ?? '';
    const cspMetas = [...head.matchAll(/<meta\s+http-equiv="Content-Security-Policy"/gi)];
    if (cspMetas.length !== 1) {
      find('csp-count', `${page} has ${cspMetas.length} CSP meta tags`);
    }
    const requiredHeadPatterns = [
      ['robots-noindex', /<meta\s+name="robots"\s+content="noindex,\s*nofollow"\s*\/?>/i],
      ['referrer', /<meta\s+name="referrer"\s+content="no-referrer"\s*\/?>/i],
      ['bing-grounding', /<meta\s+name="Bingbot"\s+content="ai-grounding:disallow"\s*\/?>/i],
      ['bing-training', /<meta\s+name="Bingbot"\s+content="ai-training:disallow"\s*\/?>/i],
    ];
    for (const [rule, pattern] of requiredHeadPatterns) {
      if (!pattern.test(headBeforeAssets)) {
        find(rule, `${page} is missing ${rule} before scripts/styles in <head>`);
      }
    }
    if (/\sstyle=/i.test(html)) {
      find('inline-style', `${page} contains a style attribute`);
    }
    if (/\son[a-z]+\s*=\s*["']/i.test(html)) {
      find('inline-handler', `${page} contains a quoted inline event handler`);
    }
    if (/<style\b/i.test(html)) {
      find('style-block', `${page} contains a <style> block`);
    }
    if (/javascript:/i.test(html)) {
      find('javascript-url', `${page} contains a javascript: URL`);
    }
    for (const match of html.matchAll(/<script\b([^>]*)>/gi)) {
      if (!/\bsrc\s*=/.test(match[1])) {
        find('inline-script', `${page} contains an inline script`);
      }
    }
    for (const match of html.matchAll(/\s(?:src|href)="([^"]+)"/gi)) {
      const value = match[1];
      if (expectedBase && value.startsWith('/') && !value.startsWith(expectedBase) && value !== '/favicon.ico') {
        find('base-path', `${page} asset ${value} does not start with ${expectedBase}`);
      }
      if (/^https?:\/\//i.test(value)) {
        find('remote-url', `${page} references ${value}`);
      }
    }
  }

  const robotsPath = join(distDir, 'robots.txt');
  if (!existsSync(robotsPath)) {
    find('robots-missing', 'robots.txt is missing from dist');
  } else {
    const robots = readFileSync(robotsPath, 'utf8');
    for (const token of ROBOTS_TOKENS) {
      const pattern = new RegExp(`User-agent:\\s*${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(\\r?\\n)+Disallow:\\s*/\\s*(\\r?\\n|$)`, 'i');
      if (!pattern.test(robots)) {
        find('robots-token', `robots.txt is missing "${token}" with Disallow: /`);
      }
    }
    if (/User-agent:\s*(Googlebot|Bingbot)\s*(\r?\n)+Disallow:\s*\/\s*(\r?\n|$)/i.test(robots)) {
      find('robots-wildcard', 'robots.txt blocks Googlebot or Bingbot entirely');
    }
  }

  const allFiles = walk(distDir);
  for (const path of allFiles) {
    const rel = relative(distDir, path).split(sep).join('/');
    const lower = rel.toLowerCase();
    if (lower.endsWith('.map')) {
      find('source-map', rel);
    }
    if (RASTER_EXTENSIONS.some((extension) => lower.endsWith(extension))) {
      find('raster-asset', rel);
    }
    if (lower === 'sitemap.xml' || lower.endsWith('/sitemap.xml')) {
      find('sitemap', rel);
    }
    if (rel.split('/').includes('.git')) {
      find('git-metadata', rel);
    }
    if (lower.endsWith('.js')) {
      const js = readFileSync(path, 'utf8');
      if (/sourceMappingURL/.test(js)) {
        find('source-map-url', rel);
      }
      if (/console\.(log|debug|info)\s*\(/.test(js)) {
        find('debug-console', rel);
      }
      if (sourceUrlRegex.test(js)) {
        find('source-url', rel);
      }
      if (/\/src\/(routes|lib|styles)\//.test(js)) {
        find('source-path', rel);
      }
    }
    if (lower.endsWith('.html')) {
      const html = readFileSync(path, 'utf8');
      if (/\/src\/(routes|lib|styles)\//.test(html)) {
        find('source-path', rel);
      }
    }
  }

  return { findings, files: allFiles.length, missing: false };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const distDir = args.find((arg) => !arg.startsWith('--')) ?? 'web/dist';
  const baseArg = args.find((arg) => arg.startsWith('--base='));
  const expectedBase = baseArg ? baseArg.slice('--base='.length) : '';
  const result = runDistCheck({ distDir, expectedBase });
  if (result.missing) {
    console.error(`check-dist: ${distDir} does not exist. Build the site first.`);
    process.exit(2);
  }
  if (result.findings.length > 0) {
    for (const finding of result.findings.sort()) {
      console.error(`check-dist: ${finding}`);
    }
    console.error(`check-dist: ${result.findings.length} finding(s) in ${distDir}`);
    process.exit(1);
  }
  console.log(
    `check-dist: ${PAGES.length} pages, robots.txt, and ${result.files} built files passed${expectedBase ? ` for base ${expectedBase}` : ''}.`,
  );
}
