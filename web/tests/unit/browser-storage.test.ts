import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TMDB_SESSION_STORAGE_KEY,
  TMDB_TOKEN_RETENTION_MONTHS,
  WATCHLIST_CACHE_STORAGE_KEY,
  addUtcMonths,
  clearStoredTmdbSession,
  clearStoredWatchlist,
  formatStoredDate,
  loadStoredTmdbSession,
  loadStoredWatchlist,
  saveStoredTmdbSession,
  saveStoredWatchlist,
  tmdbTokenExpiresAt,
  updateStoredTmdbRequestCount,
} from '../../src/lib/core';

const TOKEN = 'test-read-access-token';
const NOW = Date.UTC(2026, 11, 27, 12, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('TMDb session storage', () => {
  it('saves and loads a token with its timestamp and request count', () => {
    const result = saveStoredTmdbSession(`  ${TOKEN}  `, {
      savedAt: NOW,
      requestCount: 4,
      now: NOW,
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.session.token).toBe(TOKEN);
      expect(result.session.savedAt).toBe(NOW);
      expect(result.session.requestCount).toBe(4);
      expect(result.session.expiresAt).toBe(addUtcMonths(NOW, TMDB_TOKEN_RETENTION_MONTHS));
    }
    const stored = localStorage.getItem(TMDB_SESSION_STORAGE_KEY) ?? '';
    expect(stored).toContain(TOKEN);
    const loaded = loadStoredTmdbSession(NOW + DAY_MS);
    expect(loaded?.token).toBe(TOKEN);
    expect(loaded?.requestCount).toBe(4);
    expect(loaded?.expiresAt).toBe(tmdbTokenExpiresAt(NOW));
  });

  it('clamps six calendar months at month ends', () => {
    expect(formatStoredDate(addUtcMonths(Date.UTC(2026, 0, 31, 8, 0, 0), 6))).toBe('2026-07-31');
    expect(formatStoredDate(addUtcMonths(Date.UTC(2026, 7, 31, 8, 0, 0), 6))).toBe('2027-02-28');
    expect(formatStoredDate(addUtcMonths(Date.UTC(2028, 7, 31, 8, 0, 0), 6))).toBe('2029-02-28');
    expect(formatStoredDate(addUtcMonths(Date.UTC(2024, 7, 31, 8, 0, 0), 6))).toBe('2025-02-28');
    expect(formatStoredDate(addUtcMonths(Date.UTC(2023, 7, 31, 8, 0, 0), 6))).toBe('2024-02-29');
  });

  it('treats a saved token as absent once six months have passed and deletes it', () => {
    saveStoredTmdbSession(TOKEN, { savedAt: NOW, requestCount: 9, now: NOW });
    const expiry = tmdbTokenExpiresAt(NOW);
    expect(loadStoredTmdbSession(expiry - 1)?.token).toBe(TOKEN);
    expect(loadStoredTmdbSession(expiry)).toBeNull();
    expect(localStorage.getItem(TMDB_SESSION_STORAGE_KEY)).toBeNull();
  });

  it('removes malformed, future-dated, invalid-token, or bad-count records', () => {
    const cases = [
      'not json',
      JSON.stringify({ v: 2, token: TOKEN, savedAt: NOW, requestCount: 0 }),
      JSON.stringify({ v: 1, token: 'bad\u0000token', savedAt: NOW, requestCount: 0 }),
      JSON.stringify({ v: 1, token: TOKEN, savedAt: NOW + 1, requestCount: 0 }),
      JSON.stringify({ v: 1, token: TOKEN, savedAt: NOW, requestCount: -1 }),
      JSON.stringify({ v: 1, token: TOKEN, savedAt: NOW, requestCount: 1.5 }),
    ];
    for (const raw of cases) {
      localStorage.setItem(TMDB_SESSION_STORAGE_KEY, raw);
      expect(loadStoredTmdbSession(NOW)).toBeNull();
      expect(localStorage.getItem(TMDB_SESSION_STORAGE_KEY)).toBeNull();
    }
  });

  it('refuses to save expired or invalid timestamps', () => {
    expect(saveStoredTmdbSession(TOKEN, { savedAt: NOW + 1, now: NOW })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    const sevenMonthsAgo = addUtcMonths(NOW, -7);
    expect(sevenMonthsAgo).toBeLessThan(NOW);
    expect(saveStoredTmdbSession(TOKEN, { savedAt: sevenMonthsAgo, now: NOW })).toEqual({
      ok: false,
      reason: 'expired',
    });
  });

  it('updates the persisted request count and clears the record', () => {
    saveStoredTmdbSession(TOKEN, { savedAt: NOW, requestCount: 1, now: NOW });
    expect(updateStoredTmdbRequestCount(5, NOW + 1)).toBe(true);
    expect(loadStoredTmdbSession(NOW + 1)?.requestCount).toBe(5);
    expect(updateStoredTmdbRequestCount(-1, NOW + 1)).toBe(false);
    expect(
      updateStoredTmdbRequestCount(6, tmdbTokenExpiresAt(NOW)),
    ).toBe(false);
    expect(localStorage.getItem(TMDB_SESSION_STORAGE_KEY)).toBeNull();
    expect(updateStoredTmdbRequestCount(1, NOW)).toBe(false);

    saveStoredTmdbSession(TOKEN, { savedAt: NOW, now: NOW });
    clearStoredTmdbSession();
    expect(localStorage.getItem(TMDB_SESSION_STORAGE_KEY)).toBeNull();
  });
});

describe('watchlist cache storage', () => {
  it('saves and loads the raw CSV text, filename, and timestamp', () => {
    const text = '\uFEFFDate,Name,Year,Letterboxd URI\r\n2024-01-01,"Quote, ""Film""",2001,https://boxd.it/aa01\r\n';
    expect(saveStoredWatchlist({ filename: 'watchlist.csv', text, savedAt: NOW })).toEqual({
      ok: true,
      savedAt: NOW,
    });
    expect(loadStoredWatchlist()).toEqual({ filename: 'watchlist.csv', savedAt: NOW, text });
    expect(localStorage.getItem(WATCHLIST_CACHE_STORAGE_KEY)).toContain('watchlist.csv');
  });

  it('rejects invalid filenames, non-strings, and oversized content', () => {
    expect(
      saveStoredWatchlist({ filename: 'watched.txt', text: 'x', savedAt: NOW }),
    ).toEqual({ ok: false, reason: 'invalid' });
    expect(
      saveStoredWatchlist({ filename: 'watchlist.csv', text: 'x'.repeat(2 * 1024 * 1024 + 1) }),
    ).toEqual({ ok: false, reason: 'invalid' });
    expect(
      saveStoredWatchlist({ filename: 'watchlist.csv', text: 'x', savedAt: -1 }),
    ).toEqual({ ok: false, reason: 'invalid' });
  });

  it('removes corrupt or over-limit cache records on read', () => {
    const corrupt = [
      '{',
      JSON.stringify({ v: 2, filename: 'watchlist.csv', savedAt: NOW, text: 'x' }),
      JSON.stringify({ v: 1, filename: 'watched.txt', savedAt: NOW, text: 'x' }),
      JSON.stringify({ v: 1, filename: 'watchlist.csv', savedAt: 0, text: 'x' }),
      JSON.stringify({ v: 1, filename: 'watchlist.csv', savedAt: NOW, text: 5 }),
    ];
    for (const raw of corrupt) {
      localStorage.setItem(WATCHLIST_CACHE_STORAGE_KEY, raw);
      expect(loadStoredWatchlist()).toBeNull();
      expect(localStorage.getItem(WATCHLIST_CACHE_STORAGE_KEY)).toBeNull();
    }
  });

  it('reports quota and unavailable storage failures without throwing', () => {
    const quota = new DOMException('full', 'QuotaExceededError');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw quota;
    });
    expect(saveStoredWatchlist({ filename: 'watchlist.csv', text: 'x', savedAt: NOW })).toEqual({
      ok: false,
      reason: 'quota',
    });
    expect(saveStoredTmdbSession(TOKEN, { savedAt: NOW, now: NOW })).toEqual({
      ok: false,
      reason: 'quota',
    });
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(saveStoredWatchlist({ filename: 'watchlist.csv', text: 'x', savedAt: NOW })).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it('clears the cached watchlist', () => {
    saveStoredWatchlist({ filename: 'watchlist.csv', text: 'x', savedAt: NOW });
    clearStoredWatchlist();
    expect(loadStoredWatchlist()).toBeNull();
  });
});
