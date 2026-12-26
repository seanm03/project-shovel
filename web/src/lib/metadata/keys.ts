import type { ResultFilm } from '../core/client';

/**
 * Mirrors `FilmKey::dedupe_key` from the core so the web UI can send opaque
 * keys back to the same-origin metadata endpoint. Keys are never displayed or
 * logged; they are used only as map keys for in-memory metadata.
 */
function normalizeTitleOnce(raw: string): string {
  const trimmed = raw.replace(/^[\uFEFF\s]+|[\uFEFF\s]+$/gu, '').normalize('NFKC');
  let out = '';
  let pendingSpace = false;
  for (const ch of trimmed) {
    if (/\s/u.test(ch)) {
      pendingSpace = true;
      continue;
    }
    if (pendingSpace && out !== '') {
      out += ' ';
    }
    pendingSpace = false;
    out += ch.toLowerCase();
  }
  return out;
}

export function normalizeTitleForKey(title: string): string {
  let current = normalizeTitleOnce(title);
  for (let pass = 0; pass < 16; pass += 1) {
    const next = normalizeTitleOnce(current);
    if (next === current) {
      return current;
    }
    current = next;
  }
  return current;
}

function uriKey(raw: string | null | undefined): string | null {
  if (!raw) {
    return null;
  }
  const cleaned = raw.trim().replace(/^\uFEFF+/, '').trim();
  if (!cleaned) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(cleaned);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return null;
  }
  if (url.port || url.username || url.password) {
    return null;
  }
  let host = url.hostname.replace(/\.+$/, '').toLowerCase();
  if (host.startsWith('www.')) {
    host = host.slice(4);
  }
  const segments = url.pathname
    .replace(/\/+$/, '')
    .split('/')
    .filter((segment) => segment.length > 0);
  if (host === 'boxd.it') {
    if (segments.length !== 1 || !/^[A-Za-z0-9]+$/.test(segments[0])) {
      return null;
    }
    return `boxd:${segments[0]}`;
  }
  if (host === 'letterboxd.com') {
    if (segments.length < 2 || segments[0].toLowerCase() !== 'film' || !segments[1]) {
      return null;
    }
    return `film:${segments[1].toLowerCase()}`;
  }
  return null;
}

export function deriveDedupeKey(
  result: Pick<ResultFilm, 'title' | 'year' | 'letterboxd_uri'>,
): string {
  const uri = uriKey(result.letterboxd_uri);
  if (uri) {
    return uri;
  }
  if (result.year === null || !Number.isInteger(result.year)) {
    return '';
  }
  const normalized = normalizeTitleForKey(result.title);
  return normalized ? `title:${normalized}|${result.year}` : '';
}

export function deriveResultKeys(results: ResultFilm[]): string[] {
  const keys: string[] = [];
  for (const result of results) {
    const key = deriveDedupeKey(result);
    if (key && !keys.includes(key)) {
      keys.push(key);
    }
  }
  return keys;
}
