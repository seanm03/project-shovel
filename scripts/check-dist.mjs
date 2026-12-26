#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  distHtmlFindings,
  distScriptFindings,
  forbiddenDistFileFindings,
  resolveRepositorySlug,
  sourceUrlPattern,
} from './guard-shared.mjs';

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

export function parseRobotsGroups(text) {
  const groups = [];
  let current = null;
  let lastWasAgent = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon < 0) {
      continue;
    }
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else {
      lastWasAgent = false;
      if (current) {
        current.rules.push({ field, value });
      }
    }
  }
  return groups;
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
    const cspMetas = [
      ...head.matchAll(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/gi),
    ];
    const earlyCspMetas = [
      ...headBeforeAssets.matchAll(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/gi),
    ];
    if (cspMetas.length !== 1) {
      find('csp-count', `${page} has ${cspMetas.length} CSP meta tags`);
    } else {
      if (earlyCspMetas.length !== 1) {
        find('csp-order', `${page} CSP meta tag must appear before scripts/styles in <head>`);
      }
      const contentMatch = cspMetas[0][0].match(/\scontent=(["'])([\s\S]*?)\1/i);
      if (!contentMatch) {
        find('csp-content', `${page} CSP meta tag is missing a content attribute`);
      } else {
        const directives = new Map();
        for (const part of contentMatch[2].split(';')) {
          const tokens = part.trim().split(/\s+/).filter(Boolean);
          if (tokens.length > 0) {
            const name = tokens[0].toLowerCase();
            // CSP ignores repeated directives after the first occurrence.
            if (!directives.has(name)) {
              directives.set(name, tokens.slice(1));
            }
          }
        }
        const connect = directives.get('connect-src');
        if (!connect) {
          find('csp-connect-src', `${page} CSP meta tag is missing connect-src`);
        } else if (connect.join(' ') !== "'self' https://api.themoviedb.org") {
          find(
            'csp-connect-src',
            `${page} connect-src must be exactly 'self' https://api.themoviedb.org`,
          );
        }
        const imgSources = directives.get('img-src') ?? [];
        if (imgSources.some((source) => /api\.themoviedb\.org/i.test(source))) {
          find('csp-img-src', `${page} img-src must not allow the TMDB API host`);
        }
      }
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
    const groups = parseRobotsGroups(robots);
    const blockingAgents = new Set(
      groups
        .filter((group) => group.rules.some((rule) => rule.field === 'disallow' && rule.value === '/'))
        .flatMap((group) => group.agents),
    );
    for (const token of ROBOTS_TOKENS) {
      if (!blockingAgents.has(token.toLowerCase())) {
        find('robots-token', `robots.txt is missing "${token}" with Disallow: /`);
      }
    }
    if (['googlebot', 'bingbot', '*'].some((agent) => blockingAgents.has(agent))) {
      find('robots-wildcard', 'robots.txt blocks Googlebot, Bingbot, or all crawlers entirely');
    }
  }

  const allFiles = walk(distDir);
  for (const path of allFiles) {
    const rel = relative(distDir, path).split(sep).join('/');
    const lower = rel.toLowerCase();
    for (const rule of forbiddenDistFileFindings(rel)) {
      find(rule, rel);
    }
    if (lower.endsWith('.js')) {
      const js = readFileSync(path, 'utf8');
      for (const rule of distScriptFindings(js, sourceUrlRegex)) {
        find(rule, rel);
      }
    }
    if (lower.endsWith('.html')) {
      const html = readFileSync(path, 'utf8');
      for (const rule of distHtmlFindings(html)) {
        find(rule, rel);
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
