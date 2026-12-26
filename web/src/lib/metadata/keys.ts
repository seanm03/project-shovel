import type { ResultFilm } from '../core/client';

/**
 * Mirrors `FilmKey::dedupe_key` from the core so the web UI can send opaque
 * keys back to the same-origin metadata endpoint. Keys are never displayed or
 * logged; they are used only as map keys for in-memory metadata.
 */
// Mirrors Rust `char::is_whitespace` (Unicode White_Space). Unlike JS `\s`,
// this includes U+0085 and excludes U+FEFF.
const CORE_WS_CLASS =
  '\\t\\n\\v\\f\\r \\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000';
const CORE_WS_RE = new RegExp(`[${CORE_WS_CLASS}]`, 'u');
const CORE_TRIM_RE = new RegExp(`^[${CORE_WS_CLASS}]+|[${CORE_WS_CLASS}]+$`, 'gu');
const TITLE_TRIM_RE = new RegExp(`^[\\uFEFF${CORE_WS_CLASS}]+|[\\uFEFF${CORE_WS_CLASS}]+$`, 'gu');

function trimCoreWhitespace(value: string): string {
  return value.replace(CORE_TRIM_RE, '');
}

function normalizeTitleOnce(raw: string): string {
  const trimmed = raw.replace(TITLE_TRIM_RE, '').normalize('NFKC');
  let out = '';
  let pendingSpace = false;
  for (const ch of trimmed) {
    if (CORE_WS_RE.test(ch)) {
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
  const cleaned = trimCoreWhitespace(trimCoreWhitespace(raw).replace(/^\uFEFF+/, ''));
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
