import { MAX_FILE_BYTES } from './client';
import { utf8ByteLength } from './metadata-json';
import { normalizeTokenInput } from './tmdb-byok';

export const TMDB_SESSION_STORAGE_KEY = 'project-shovel.tmdb-session.v1';
export const WATCHLIST_CACHE_STORAGE_KEY = 'project-shovel.watchlist-cache.v1';
export const TMDB_TOKEN_RETENTION_MONTHS = 6;

export type StorageSaveFailure = 'unavailable' | 'quota' | 'invalid' | 'expired';

export interface StoredTmdbSession {
  token: string;
  savedAt: number;
  expiresAt: number;
  requestCount: number;
}

export interface StoredWatchlist {
  filename: string;
  savedAt: number;
  text: string;
}

export type StoredTmdbSessionResult =
  | { ok: true; session: StoredTmdbSession }
  | { ok: false; reason: StorageSaveFailure };

export type StoredWatchlistResult =
  | { ok: true; savedAt: number }
  | { ok: false; reason: StorageSaveFailure };

function getStorage(): Storage | null {
  try {
    // ui-guard-allow: owner-approved local-only browser storage (WI-24/WI-25); never networked or logged
    return typeof globalThis.localStorage === 'undefined' ? null : globalThis.localStorage;
  } catch {
    return null;
  }
}

function failureReason(error: unknown): 'quota' | 'unavailable' {
  if (error && typeof error === 'object') {
    const candidate = error as { name?: unknown; code?: unknown };
    if (
      candidate.name === 'QuotaExceededError' ||
      candidate.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      candidate.code === 22 ||
      candidate.code === 1014
    ) {
      return 'quota';
    }
  }
  return 'unavailable';
}

function safeRemove(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Storage removal is best-effort; a failed delete must never break the page.
  }
}

function readRecord(storage: Storage, key: string): Record<string, unknown> | null {
  let raw: string | null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (raw === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      safeRemove(storage, key);
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    safeRemove(storage, key);
    return null;
  }
}

function writeRecord(
  storage: Storage,
  key: string,
  record: unknown,
): { ok: false; reason: StorageSaveFailure } | null {
  try {
    storage.setItem(key, JSON.stringify(record));
    return null;
  } catch (error) {
    return { ok: false, reason: failureReason(error) };
  }
}

export function addUtcMonths(timestamp: number, months: number): number {
  const date = new Date(timestamp);
  const day = date.getUTCDate();
  const target = new Date(
    Date.UTC(
      date.getUTCFullYear(),
      date.getUTCMonth() + months,
      1,
      date.getUTCHours(),
      date.getUTCMinutes(),
      date.getUTCSeconds(),
      date.getUTCMilliseconds(),
    ),
  );
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return target.getTime();
}

export function tmdbTokenExpiresAt(savedAt: number): number {
  return addUtcMonths(savedAt, TMDB_TOKEN_RETENTION_MONTHS);
}

export function formatStoredDate(timestamp: number): string {
  if (!Number.isFinite(timestamp)) {
    return '';
  }
  const date = new Date(timestamp);
  const year = String(date.getUTCFullYear()).padStart(4, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const day = String(date.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function parseStoredTmdbSession(
  record: Record<string, unknown>,
  now: number,
): StoredTmdbSession | null {
  if (record.v !== 1 || typeof record.token !== 'string') {
    return null;
  }
  const normalized = normalizeTokenInput(record.token);
  if (!normalized.ok) {
    return null;
  }
  const savedAt = record.savedAt;
  const requestCount = record.requestCount;
  if (
    typeof savedAt !== 'number' ||
    !Number.isFinite(savedAt) ||
    savedAt <= 0 ||
    savedAt > now ||
    typeof requestCount !== 'number' ||
    !Number.isInteger(requestCount) ||
    requestCount < 0
  ) {
    return null;
  }
  const expiresAt = tmdbTokenExpiresAt(savedAt);
  if (now >= expiresAt) {
    return null;
  }
  return { token: normalized.token, savedAt, expiresAt, requestCount };
}

export function loadStoredTmdbSession(now: number = Date.now()): StoredTmdbSession | null {
  const storage = getStorage();
  if (!storage) {
    return null;
  }
  const record = readRecord(storage, TMDB_SESSION_STORAGE_KEY);
  if (!record) {
    return null;
  }
  const session = parseStoredTmdbSession(record, now);
  if (!session) {
    safeRemove(storage, TMDB_SESSION_STORAGE_KEY);
    return null;
  }
  return session;
}

export function saveStoredTmdbSession(
  token: string,
  options: { savedAt?: number; requestCount?: number; now?: number } = {},
): StoredTmdbSessionResult {
  const now = options.now ?? Date.now();
  const normalized = normalizeTokenInput(token);
  const savedAt = options.savedAt ?? now;
  const requestCount = options.requestCount ?? 0;
  if (
    !normalized.ok ||
    !Number.isFinite(savedAt) ||
    savedAt <= 0 ||
    savedAt > now ||
    !Number.isInteger(requestCount) ||
    requestCount < 0
  ) {
    return { ok: false, reason: 'invalid' };
  }
  const storage = getStorage();
  if (!storage) {
    return { ok: false, reason: 'unavailable' };
  }
  const expiresAt = tmdbTokenExpiresAt(savedAt);
  if (now >= expiresAt) {
    safeRemove(storage, TMDB_SESSION_STORAGE_KEY);
    return { ok: false, reason: 'expired' };
  }
  const record = { v: 1, token: normalized.token, savedAt, requestCount };
  const failure = writeRecord(storage, TMDB_SESSION_STORAGE_KEY, record);
  if (failure) {
    return { ok: false, reason: failure.reason };
  }
  return {
    ok: true,
    session: { token: normalized.token, savedAt, expiresAt, requestCount },
  };
}

export function updateStoredTmdbRequestCount(
  requestCount: number,
  now: number = Date.now(),
): boolean {
  if (!Number.isInteger(requestCount) || requestCount < 0) {
    return false;
  }
  const storage = getStorage();
  if (!storage) {
    return false;
  }
  const record = readRecord(storage, TMDB_SESSION_STORAGE_KEY);
  if (!record) {
    return false;
  }
  const session = parseStoredTmdbSession(record, now);
  if (!session) {
    safeRemove(storage, TMDB_SESSION_STORAGE_KEY);
    return false;
  }
  if (session.requestCount === requestCount) {
    return true;
  }
  const failure = writeRecord(storage, TMDB_SESSION_STORAGE_KEY, {
    v: 1,
    token: session.token,
    savedAt: session.savedAt,
    requestCount,
  });
  return failure === null;
}

export function clearStoredTmdbSession(): void {
  const storage = getStorage();
  if (storage) {
    safeRemove(storage, TMDB_SESSION_STORAGE_KEY);
  }
}

function isCsvFilename(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 255 &&
    /\.csv$/i.test(value)
  );
}

export function loadStoredWatchlist(): StoredWatchlist | null {
  const storage = getStorage();
  if (!storage) {
    return null;
  }
  const record = readRecord(storage, WATCHLIST_CACHE_STORAGE_KEY);
  if (!record) {
    return null;
  }
  const filename = record.filename;
  const savedAt = record.savedAt;
  const text = record.text;
  if (
    record.v !== 1 ||
    !isCsvFilename(filename) ||
    typeof savedAt !== 'number' ||
    !Number.isFinite(savedAt) ||
    savedAt <= 0 ||
    typeof text !== 'string' ||
    utf8ByteLength(text) > MAX_FILE_BYTES
  ) {
    safeRemove(storage, WATCHLIST_CACHE_STORAGE_KEY);
    return null;
  }
  return { filename, savedAt, text };
}

export function saveStoredWatchlist(input: {
  filename: string;
  text: string;
  savedAt?: number;
}): StoredWatchlistResult {
  const savedAt = input.savedAt ?? Date.now();
  if (
    !isCsvFilename(input.filename) ||
    typeof input.text !== 'string' ||
    !Number.isFinite(savedAt) ||
    savedAt <= 0 ||
    utf8ByteLength(input.text) > MAX_FILE_BYTES
  ) {
    return { ok: false, reason: 'invalid' };
  }
  const storage = getStorage();
  if (!storage) {
    return { ok: false, reason: 'unavailable' };
  }
  const record = { v: 1, filename: input.filename, savedAt, text: input.text };
  const failure = writeRecord(storage, WATCHLIST_CACHE_STORAGE_KEY, record);
  if (failure) {
    return { ok: false, reason: failure.reason };
  }
  return { ok: true, savedAt };
}

export function clearStoredWatchlist(): void {
  const storage = getStorage();
  if (storage) {
    safeRemove(storage, WATCHLIST_CACHE_STORAGE_KEY);
  }
}
