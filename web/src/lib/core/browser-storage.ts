import { isAllowedPosterUrl } from '../poster';
import {
  MAX_FILE_BYTES,
  type FilmMetadata,
  type GenreRef,
  type MetadataMatchStatus,
} from './client';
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

export const WATCHLIST_METADATA_STORAGE_KEY = 'project-shovel.watchlist-metadata.v1';
export const WATCHLIST_METADATA_MAX_CACHES = 10;
export const WATCHLIST_METADATA_MAX_ENTRIES_PER_CACHE = 2_000;
export const WATCHLIST_METADATA_MAX_TOTAL_BYTES = 1_500_000;
export const WATCHLIST_METADATA_RETENTION_MONTHS = 6;
export const WATCHLIST_METADATA_DEFAULT_CACHE_ID = 'default';

export interface WatchlistCacheIdentity {
  id: string;
  username: string | null;
}

export type PersistedMetadataStatus = Exclude<MetadataMatchStatus, 'error'>;

export interface StoredMetadataEntry {
  status: PersistedMetadataStatus;
  metadata: FilmMetadata | null;
  updatedAt: number;
}

export interface StoredWatchlistMetadataSnapshot {
  id: string;
  username: string | null;
  updatedAt: number;
  expiresAt: number;
  entries: Record<string, StoredMetadataEntry>;
}

export interface StoredWatchlistMetadataSummary {
  id: string;
  username: string | null;
  updatedAt: number;
  expiresAt: number;
  entryCount: number;
}

export interface StoredWatchlistMetadataOverview {
  caches: StoredWatchlistMetadataSummary[];
  totalEntries: number;
}

export interface WatchlistMetadataResolution {
  key: string;
  status: MetadataMatchStatus;
  metadata: FilmMetadata | null;
}

export type StoredWatchlistMetadataSaveResult =
  | ({ ok: true; savedAt: number } & StoredWatchlistMetadataOverview)
  | { ok: false; reason: StorageSaveFailure };

interface StoredWatchlistMetadataCache {
  id: string;
  username: string | null;
  updatedAt: number;
  entries: Record<string, StoredMetadataEntry>;
}

const PERSISTABLE_METADATA_STATUSES: ReadonlySet<string> = new Set([
  'matched',
  'unmatched',
  'ambiguous',
  'year_mismatch',
]);
const FORBIDDEN_ENTRY_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_FILM_KEY_CHARS = 4_096;
const MAX_GENRE_NAME_CHARS = 100;
const MAX_METADATA_TEXT_CHARS = 300;
const MAX_METADATA_OVERVIEW_CHARS = 600;
const LETTERBOXD_EXPORT_FILENAME_PATTERN =
  /^letterboxd-([a-z0-9][a-z0-9_-]{0,63})-(\d{4})-(\d{2})-(\d{2})-(\d{2})\.(\d{2})\.(\d{2})\.csv$/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function basenameOf(filename: string): string {
  const normalized = filename.trim().replace(/\\/g, '/');
  return normalized.slice(normalized.lastIndexOf('/') + 1).trim();
}

function parseUsernameCacheId(id: string): string | null {
  if (!id.startsWith('username:')) {
    return null;
  }
  const username = id.slice('username:'.length);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(username) || username.endsWith('-')) {
    return null;
  }
  return username;
}

/**
 * Keys a metadata cache by the Letterboxd export username embedded in the
 * uploaded filename (`letterboxd-<username>-YYYY-MM-DD-HH.MM.SS.csv`); every
 * other filename, including plain `watchlist.csv`, shares the default slot.
 */
export function parseWatchlistCacheIdentity(filename: string): WatchlistCacheIdentity {
  if (typeof filename === 'string') {
    const match = LETTERBOXD_EXPORT_FILENAME_PATTERN.exec(basenameOf(filename));
    if (match) {
      const username = (match[1] ?? '').toLowerCase();
      const [, , , month, day, hour, minute, second] = match;
      const validTimestamp =
        Number(month) >= 1 &&
        Number(month) <= 12 &&
        Number(day) >= 1 &&
        Number(day) <= 31 &&
        Number(hour) <= 23 &&
        Number(minute) <= 59 &&
        Number(second) <= 59;
      if (username.length > 0 && !username.endsWith('-') && validTimestamp) {
        return { id: `username:${username}`, username };
      }
    }
  }
  return { id: WATCHLIST_METADATA_DEFAULT_CACHE_ID, username: null };
}

function isValidWatchlistCacheIdentity(identity: unknown): identity is WatchlistCacheIdentity {
  if (!isPlainObject(identity) || typeof identity.id !== 'string') {
    return false;
  }
  if (identity.id === WATCHLIST_METADATA_DEFAULT_CACHE_ID) {
    return identity.username === null;
  }
  const username = parseUsernameCacheId(identity.id);
  return username !== null && identity.username === username;
}

export function watchlistMetadataExpiresAt(updatedAt: number): number {
  return addUtcMonths(updatedAt, WATCHLIST_METADATA_RETENTION_MONTHS);
}

function isStoredFilmKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_FILM_KEY_CHARS &&
    !FORBIDDEN_ENTRY_KEYS.has(value) &&
    !/[\u0000-\u001F\u007F]/.test(value)
  );
}

function cappedStoredText(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  return value.slice(0, maxChars);
}

function normalizeStoredGenre(value: unknown): GenreRef | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const id = value.id;
  const name = value.name;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0 || id > 0xffff) {
    return null;
  }
  if (typeof name !== 'string' || name.trim().length === 0) {
    return null;
  }
  return { id, name: name.slice(0, MAX_GENRE_NAME_CHARS) };
}

function normalizeStoredFilmMetadata(value: unknown): FilmMetadata | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const tmdbId = value.tmdb_id;
  if (typeof tmdbId !== 'number' || !Number.isSafeInteger(tmdbId) || tmdbId <= 0) {
    return null;
  }
  const runtime = value.runtime_minutes;
  if (
    runtime !== undefined &&
    runtime !== null &&
    (typeof runtime !== 'number' || !Number.isFinite(runtime) || runtime <= 0 || runtime > 100_000)
  ) {
    return null;
  }
  const genres: GenreRef[] = [];
  if (value.genres !== undefined && value.genres !== null) {
    if (!Array.isArray(value.genres) || value.genres.length > 64) {
      return null;
    }
    for (const rawGenre of value.genres) {
      const genre = normalizeStoredGenre(rawGenre);
      if (!genre) {
        return null;
      }
      genres.push(genre);
    }
  }
  const posterUrl = (raw: unknown): string | null =>
    typeof raw === 'string' && isAllowedPosterUrl(raw) ? raw : null;
  return {
    tmdb_id: tmdbId,
    runtime_minutes: typeof runtime === 'number' ? runtime : null,
    genres,
    director: cappedStoredText(value.director, MAX_METADATA_TEXT_CHARS),
    tagline: cappedStoredText(value.tagline, MAX_METADATA_TEXT_CHARS),
    overview: cappedStoredText(value.overview, MAX_METADATA_OVERVIEW_CHARS),
    poster_url: posterUrl(value.poster_url),
    poster_thumb_url: posterUrl(value.poster_thumb_url),
  };
}

function normalizeStoredEntry(value: unknown, now: number): StoredMetadataEntry | null {
  if (!isPlainObject(value)) {
    return null;
  }
  const status = value.status;
  if (typeof status !== 'string' || !PERSISTABLE_METADATA_STATUSES.has(status)) {
    return null;
  }
  const updatedAt = value.updatedAt;
  if (
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt) ||
    updatedAt <= 0 ||
    updatedAt > now ||
    watchlistMetadataExpiresAt(updatedAt) <= now
  ) {
    return null;
  }
  if (status === 'matched') {
    const metadata = normalizeStoredFilmMetadata(value.metadata);
    if (!metadata) {
      return null;
    }
    return { status, metadata, updatedAt };
  }
  return { status: status as PersistedMetadataStatus, metadata: null, updatedAt };
}

function normalizeStoredCache(value: unknown, now: number): StoredWatchlistMetadataCache | null {
  if (!isPlainObject(value) || typeof value.id !== 'string') {
    return null;
  }
  const expectedUsername =
    value.id === WATCHLIST_METADATA_DEFAULT_CACHE_ID ? null : parseUsernameCacheId(value.id);
  if (expectedUsername === null && value.id !== WATCHLIST_METADATA_DEFAULT_CACHE_ID) {
    return null;
  }
  if (value.username !== expectedUsername) {
    return null;
  }
  const updatedAt = value.updatedAt;
  if (
    typeof updatedAt !== 'number' ||
    !Number.isFinite(updatedAt) ||
    updatedAt <= 0 ||
    updatedAt > now ||
    !isPlainObject(value.entries)
  ) {
    return null;
  }
  const entries = Object.create(null) as Record<string, StoredMetadataEntry>;
  let latest = updatedAt;
  for (const [key, rawEntry] of Object.entries(value.entries)) {
    if (!isStoredFilmKey(key)) {
      continue;
    }
    const entry = normalizeStoredEntry(rawEntry, now);
    if (!entry) {
      continue;
    }
    entries[key] = entry;
    if (entry.updatedAt > latest) {
      latest = entry.updatedAt;
    }
  }
  if (Object.keys(entries).length === 0 || watchlistMetadataExpiresAt(latest) <= now) {
    return null;
  }
  return { id: value.id, username: expectedUsername, updatedAt: latest, entries };
}

function normalizeMetadataCaches(
  raw: Record<string, unknown>,
  now: number,
): { caches: StoredWatchlistMetadataCache[]; changed: boolean } | null {
  if (raw.v !== 1 || !Array.isArray(raw.caches)) {
    return null;
  }
  const caches: StoredWatchlistMetadataCache[] = [];
  const byId = new Map<string, StoredWatchlistMetadataCache>();
  let changed = false;
  for (const rawCache of raw.caches) {
    const cache = normalizeStoredCache(rawCache, now);
    if (!cache) {
      changed = true;
      continue;
    }
    const rawEntryCount =
      isPlainObject(rawCache) && isPlainObject(rawCache.entries)
        ? Object.keys(rawCache.entries).length
        : 0;
    if (Object.keys(cache.entries).length !== rawEntryCount) {
      changed = true;
    }
    const existing = byId.get(cache.id);
    if (existing) {
      changed = true;
      for (const [key, entry] of Object.entries(cache.entries)) {
        const previous = existing.entries[key];
        if (!previous || entry.updatedAt > previous.updatedAt) {
          existing.entries[key] = entry;
        }
      }
      if (cache.updatedAt > existing.updatedAt) {
        existing.updatedAt = cache.updatedAt;
      }
      continue;
    }
    byId.set(cache.id, cache);
    caches.push(cache);
  }
  if (caches.length !== raw.caches.length) {
    changed = true;
  }
  return { caches, changed };
}

function serializeMetadataCaches(caches: StoredWatchlistMetadataCache[]): string {
  return JSON.stringify({ v: 1, caches });
}

function readMetadataCaches(storage: Storage, now: number): StoredWatchlistMetadataCache[] {
  const raw = readRecord(storage, WATCHLIST_METADATA_STORAGE_KEY);
  if (!raw) {
    return [];
  }
  const normalized = normalizeMetadataCaches(raw, now);
  if (!normalized) {
    safeRemove(storage, WATCHLIST_METADATA_STORAGE_KEY);
    return [];
  }
  if (normalized.caches.length === 0) {
    safeRemove(storage, WATCHLIST_METADATA_STORAGE_KEY);
    return [];
  }
  if (normalized.changed) {
    try {
      storage.setItem(WATCHLIST_METADATA_STORAGE_KEY, serializeMetadataCaches(normalized.caches));
    } catch {
      // Pruned entries still apply in memory when write-back cannot complete.
    }
  }
  return normalized.caches;
}

function summarizeMetadataCaches(caches: StoredWatchlistMetadataCache[]): StoredWatchlistMetadataOverview {
  const summaries = caches
    .map((cache) => ({
      id: cache.id,
      username: cache.username,
      updatedAt: cache.updatedAt,
      expiresAt: watchlistMetadataExpiresAt(cache.updatedAt),
      entryCount: Object.keys(cache.entries).length,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  return {
    caches: summaries,
    totalEntries: summaries.reduce((total, cache) => total + cache.entryCount, 0),
  };
}

export function loadStoredWatchlistMetadataOverview(
  now: number = Date.now(),
): StoredWatchlistMetadataOverview {
  const storage = getStorage();
  if (!storage) {
    return { caches: [], totalEntries: 0 };
  }
  return summarizeMetadataCaches(readMetadataCaches(storage, now));
}

export function loadStoredWatchlistMetadata(
  identity: WatchlistCacheIdentity,
  now: number = Date.now(),
): StoredWatchlistMetadataSnapshot | null {
  if (!isValidWatchlistCacheIdentity(identity)) {
    return null;
  }
  const storage = getStorage();
  if (!storage) {
    return null;
  }
  const cache = readMetadataCaches(storage, now).find((item) => item.id === identity.id);
  if (!cache) {
    return null;
  }
  const entries = Object.create(null) as Record<string, StoredMetadataEntry>;
  for (const [key, entry] of Object.entries(cache.entries)) {
    entries[key] = entry;
  }
  return {
    id: cache.id,
    username: cache.username,
    updatedAt: cache.updatedAt,
    expiresAt: watchlistMetadataExpiresAt(cache.updatedAt),
    entries,
  };
}

function normalizeResolution(
  resolution: WatchlistMetadataResolution,
  now: number,
): { key: string; entry: StoredMetadataEntry } | null {
  if (!isPlainObject(resolution) || !isStoredFilmKey(resolution.key)) {
    return null;
  }
  const status = resolution.status;
  if (typeof status !== 'string' || !PERSISTABLE_METADATA_STATUSES.has(status)) {
    return null;
  }
  if (status === 'matched') {
    const metadata = normalizeStoredFilmMetadata(resolution.metadata);
    if (!metadata) {
      return null;
    }
    return { key: resolution.key, entry: { status, metadata, updatedAt: now } };
  }
  return {
    key: resolution.key,
    entry: { status: status as PersistedMetadataStatus, metadata: null, updatedAt: now },
  };
}

function trimCacheEntryCount(cache: StoredWatchlistMetadataCache): void {
  const keys = Object.keys(cache.entries);
  if (keys.length <= WATCHLIST_METADATA_MAX_ENTRIES_PER_CACHE) {
    return;
  }
  keys.sort((a, b) => (cache.entries[b]?.updatedAt ?? 0) - (cache.entries[a]?.updatedAt ?? 0));
  const keep = new Set(keys.slice(0, WATCHLIST_METADATA_MAX_ENTRIES_PER_CACHE));
  for (const key of keys) {
    if (!keep.has(key)) {
      delete cache.entries[key];
    }
  }
}

function trimMetadataCaches(
  caches: StoredWatchlistMetadataCache[],
  currentId: string,
): StoredWatchlistMetadataCache[] {
  for (const cache of caches) {
    trimCacheEntryCount(cache);
  }
  let kept = caches.filter((cache) => Object.keys(cache.entries).length > 0);
  if (kept.length > WATCHLIST_METADATA_MAX_CACHES) {
    const current = kept.find((cache) => cache.id === currentId);
    const others = kept
      .filter((cache) => cache.id !== currentId)
      .sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
    const keepIds = new Set(
      others
        .slice(0, WATCHLIST_METADATA_MAX_CACHES - (current ? 1 : 0))
        .map((cache) => cache.id),
    );
    if (current) {
      keepIds.add(current.id);
    }
    kept = kept.filter((cache) => keepIds.has(cache.id));
  }
  return kept;
}

function trimMetadataCachesToBytes(caches: StoredWatchlistMetadataCache[]): string | null {
  let serialized = serializeMetadataCaches(caches);
  let size = utf8ByteLength(serialized);
  while (size > WATCHLIST_METADATA_MAX_TOTAL_BYTES) {
    const references: Array<{
      cache: StoredWatchlistMetadataCache;
      key: string;
      updatedAt: number;
      cacheUpdatedAt: number;
    }> = [];
    for (const cache of caches) {
      for (const [key, entry] of Object.entries(cache.entries)) {
        references.push({ cache, key, updatedAt: entry.updatedAt, cacheUpdatedAt: cache.updatedAt });
      }
    }
    if (references.length === 0) {
      return null;
    }
    references.sort(
      (a, b) => a.updatedAt - b.updatedAt || a.cacheUpdatedAt - b.cacheUpdatedAt,
    );
    const average = Math.max(1, Math.floor(size / references.length));
    const excess = size - WATCHLIST_METADATA_MAX_TOTAL_BYTES;
    const dropCount = Math.min(references.length, Math.max(1, Math.ceil(excess / average)));
    for (let index = 0; index < dropCount; index += 1) {
      const reference = references[index]!;
      delete reference.cache.entries[reference.key];
    }
    for (let index = caches.length - 1; index >= 0; index -= 1) {
      if (Object.keys(caches[index]!.entries).length === 0) {
        caches.splice(index, 1);
      }
    }
    serialized = serializeMetadataCaches(caches);
    size = utf8ByteLength(serialized);
  }
  return serialized;
}

function writeMetadataRecord(
  storage: Storage,
  caches: StoredWatchlistMetadataCache[],
  currentId: string,
  now: number,
): StoredWatchlistMetadataSaveResult {
  let working = caches;
  for (;;) {
    const serialized = trimMetadataCachesToBytes(working);
    if (serialized === null) {
      return { ok: false, reason: 'invalid' };
    }
    try {
      storage.setItem(WATCHLIST_METADATA_STORAGE_KEY, serialized);
      return { ok: true, savedAt: now, ...summarizeMetadataCaches(working) };
    } catch (error) {
      const reason = failureReason(error);
      if (reason !== 'quota') {
        return { ok: false, reason };
      }
      const removable = working
        .filter((cache) => cache.id !== currentId)
        .sort((a, b) => a.updatedAt - b.updatedAt || a.id.localeCompare(b.id));
      if (removable.length === 0) {
        return { ok: false, reason };
      }
      working = working.filter((cache) => cache.id !== removable[0]!.id);
    }
  }
}

export function saveStoredWatchlistMetadata(
  identity: WatchlistCacheIdentity,
  resolutions: WatchlistMetadataResolution[],
  now: number = Date.now(),
): StoredWatchlistMetadataSaveResult {
  if (
    !isValidWatchlistCacheIdentity(identity) ||
    !Array.isArray(resolutions) ||
    !Number.isFinite(now) ||
    now <= 0
  ) {
    return { ok: false, reason: 'invalid' };
  }
  const storage = getStorage();
  if (!storage) {
    return { ok: false, reason: 'unavailable' };
  }
  const caches = readMetadataCaches(storage, now);
  const additions = new Map<string, StoredMetadataEntry>();
  for (const resolution of resolutions) {
    const normalized = normalizeResolution(resolution, now);
    if (normalized) {
      additions.set(normalized.key, normalized.entry);
    }
  }
  if (additions.size === 0) {
    return { ok: true, savedAt: now, ...summarizeMetadataCaches(caches) };
  }
  let current = caches.find((cache) => cache.id === identity.id);
  if (!current) {
    current = {
      id: identity.id,
      username: identity.username,
      updatedAt: now,
      entries: Object.create(null) as Record<string, StoredMetadataEntry>,
    };
    caches.push(current);
  }
  for (const [key, entry] of additions) {
    current.entries[key] = entry;
  }
  current.updatedAt = now;
  return writeMetadataRecord(storage, trimMetadataCaches(caches, identity.id), identity.id, now);
}

export function clearStoredWatchlistMetadata(): void {
  const storage = getStorage();
  if (storage) {
    safeRemove(storage, WATCHLIST_METADATA_STORAGE_KEY);
  }
}
