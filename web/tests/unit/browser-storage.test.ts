import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TMDB_SESSION_STORAGE_KEY,
  TMDB_TOKEN_RETENTION_MONTHS,
  WATCHLIST_CACHE_STORAGE_KEY,
  WATCHLIST_METADATA_DEFAULT_CACHE_ID,
  WATCHLIST_METADATA_MAX_CACHES,
  WATCHLIST_METADATA_MAX_ENTRIES_PER_CACHE,
  WATCHLIST_METADATA_MAX_TOTAL_BYTES,
  WATCHLIST_METADATA_STORAGE_KEY,
  addUtcMonths,
  clearStoredTmdbSession,
  clearStoredWatchlist,
  clearStoredWatchlistMetadata,
  formatStoredDate,
  loadStoredTmdbSession,
  loadStoredWatchlist,
  loadStoredWatchlistMetadata,
  loadStoredWatchlistMetadataOverview,
  parseWatchlistCacheIdentity,
  saveStoredTmdbSession,
  saveStoredWatchlist,
  saveStoredWatchlistMetadata,
  tmdbTokenExpiresAt,
  updateStoredTmdbRequestCount,
  watchlistMetadataExpiresAt,
  type FilmMetadata,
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

function makeStoredMetadata(overrides: Partial<FilmMetadata> = {}): FilmMetadata {
  return {
    tmdb_id: 101,
    runtime_minutes: 100,
    genres: [{ id: 28, name: 'Action' }],
    director: 'Jane Director',
    tagline: 'A memorable tagline.',
    overview: 'A memorable synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/first.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/first.jpg',
    ...overrides,
  };
}

describe('watchlist metadata cache identity', () => {
  it('keys the Letterboxd export filename pattern by normalized username', () => {
    expect(
      parseWatchlistCacheIdentity('letterboxd-Alice_01-2026-12-29-13.50.00.csv'),
    ).toEqual({ id: 'username:alice_01', username: 'alice_01' });
    expect(
      parseWatchlistCacheIdentity('C:\\exports\\letterboxd-john-doe-2026-01-05-09.08.07.CSV'),
    ).toEqual({ id: 'username:john-doe', username: 'john-doe' });
  });

  it('falls back to the shared default slot for other filenames and invalid timestamps', () => {
    const defaultIdentity = {
      id: WATCHLIST_METADATA_DEFAULT_CACHE_ID,
      username: null,
    };
    for (const name of [
      'watchlist.csv',
      'my-watchlist.csv',
      'letterboxd-alice.csv',
      'letterboxd--2026-12-29-13.50.00.csv',
      'letterboxd-alice-2026-13-29-13.50.00.csv',
      'letterboxd-alice-2026-12-29-25.50.00.csv',
      'letterboxd-alice-2026-12-29-13.60.00.csv',
      'letterboxd-alice-2026-12-29-13.50.00.txt',
      `letterboxd-${'a'.repeat(65)}-2026-12-29-13.50.00.csv`,
    ]) {
      expect(parseWatchlistCacheIdentity(name)).toEqual(defaultIdentity);
    }
  });
});

describe('watchlist metadata cache storage', () => {
  const aliceIdentity = parseWatchlistCacheIdentity(
    'letterboxd-alice-2026-12-29-13.50.00.csv',
  );
  const bobIdentity = parseWatchlistCacheIdentity('letterboxd-bob-2026-12-29-13.50.00.csv');
  const defaultIdentity = parseWatchlistCacheIdentity('watchlist.csv');

  it('saves matched and non-match resolutions, skips errors, and merges updates', () => {
    const first = saveStoredWatchlistMetadata(
      aliceIdentity,
      [
        { key: 'boxd:aa01', status: 'matched', metadata: makeStoredMetadata({ tmdb_id: 1 }) },
        { key: 'boxd:aa02', status: 'unmatched', metadata: null },
        { key: 'boxd:aa03', status: 'ambiguous', metadata: null },
        { key: 'boxd:aa04', status: 'year_mismatch', metadata: null },
        { key: 'boxd:aa05', status: 'error', metadata: null },
      ],
      NOW,
    );
    expect(first).toMatchObject({ ok: true, savedAt: NOW, totalEntries: 4 });
    if (first.ok) {
      expect(first.caches).toEqual([
        {
          id: 'username:alice',
          username: 'alice',
          updatedAt: NOW,
          expiresAt: watchlistMetadataExpiresAt(NOW),
          entryCount: 4,
        },
      ]);
    }
    const loaded = loadStoredWatchlistMetadata(aliceIdentity, NOW + 1_000);
    expect(loaded?.entries['boxd:aa01']).toEqual({
      status: 'matched',
      metadata: makeStoredMetadata({ tmdb_id: 1 }),
      updatedAt: NOW,
    });
    expect(loaded?.entries['boxd:aa02']).toEqual({
      status: 'unmatched',
      metadata: null,
      updatedAt: NOW,
    });
    expect(loaded?.entries['boxd:aa03']?.status).toBe('ambiguous');
    expect(loaded?.entries['boxd:aa04']?.status).toBe('year_mismatch');
    expect(loaded?.entries['boxd:aa05']).toBeUndefined();

    const updatedAt = NOW + 2 * DAY_MS;
    const merged = saveStoredWatchlistMetadata(
      aliceIdentity,
      [
        { key: 'boxd:aa06', status: 'matched', metadata: makeStoredMetadata({ tmdb_id: 6 }) },
        { key: 'boxd:aa01', status: 'year_mismatch', metadata: null },
      ],
      updatedAt,
    );
    expect(merged.ok).toBe(true);
    const after = loadStoredWatchlistMetadata(aliceIdentity, updatedAt + 1_000);
    expect(after?.updatedAt).toBe(updatedAt);
    expect(after?.entries['boxd:aa01']).toEqual({
      status: 'year_mismatch',
      metadata: null,
      updatedAt,
    });
    expect(after?.entries['boxd:aa02']?.status).toBe('unmatched');
    expect(after?.entries['boxd:aa06']?.metadata?.tmdb_id).toBe(6);
    expect(after?.entries['boxd:aa06']?.updatedAt).toBe(updatedAt);
  });

  it('keeps separate caches per username and a shared default slot', () => {
    saveStoredWatchlistMetadata(
      defaultIdentity,
      [{ key: 'boxd:dd01', status: 'matched', metadata: makeStoredMetadata({ tmdb_id: 11 }) }],
      NOW,
    );
    saveStoredWatchlistMetadata(
      aliceIdentity,
      [{ key: 'boxd:aa01', status: 'matched', metadata: makeStoredMetadata({ tmdb_id: 12 }) }],
      NOW + 1_000,
    );
    saveStoredWatchlistMetadata(
      bobIdentity,
      [{ key: 'boxd:bb01', status: 'unmatched', metadata: null }],
      NOW + 2_000,
    );
    const overview = loadStoredWatchlistMetadataOverview(NOW + 3_000);
    expect(overview.totalEntries).toBe(3);
    expect(overview.caches.map((cache) => cache.id).sort()).toEqual([
      'default',
      'username:alice',
      'username:bob',
    ]);
    expect(loadStoredWatchlistMetadata(defaultIdentity, NOW + 3_000)?.entries).toHaveProperty(
      'boxd:dd01',
    );
    expect(loadStoredWatchlistMetadata(aliceIdentity, NOW + 3_000)?.entries).toHaveProperty(
      'boxd:aa01',
    );
    expect(loadStoredWatchlistMetadata(bobIdentity, NOW + 3_000)?.entries).toHaveProperty(
      'boxd:bb01',
    );
    expect(
      loadStoredWatchlistMetadata(
        parseWatchlistCacheIdentity('letterboxd-carol-2026-12-29-13.50.00.csv'),
        NOW + 3_000,
      ),
    ).toBeNull();
  });

  it('expires caches and entries after six calendar months and refreshes expiry on update', () => {
    saveStoredWatchlistMetadata(
      aliceIdentity,
      [{ key: 'boxd:aa01', status: 'matched', metadata: makeStoredMetadata() }],
      NOW,
    );
    const expiry = watchlistMetadataExpiresAt(NOW);
    expect(loadStoredWatchlistMetadata(aliceIdentity, expiry - 1)?.entries).toHaveProperty(
      'boxd:aa01',
    );
    expect(loadStoredWatchlistMetadata(aliceIdentity, expiry)).toBeNull();
    expect(localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY)).toBeNull();

    saveStoredWatchlistMetadata(
      aliceIdentity,
      [{ key: 'boxd:aa01', status: 'matched', metadata: makeStoredMetadata() }],
      NOW,
    );
    const refreshedAt = NOW + 4 * 30 * DAY_MS;
    saveStoredWatchlistMetadata(
      aliceIdentity,
      [{ key: 'boxd:aa02', status: 'unmatched', metadata: null }],
      refreshedAt,
    );
    const afterOldEntryExpiry = refreshedAt + 3 * 30 * DAY_MS;
    const loaded = loadStoredWatchlistMetadata(aliceIdentity, afterOldEntryExpiry);
    expect(loaded?.entries['boxd:aa01']).toBeUndefined();
    expect(loaded?.entries['boxd:aa02']?.status).toBe('unmatched');
    expect(loaded?.updatedAt).toBe(refreshedAt);
    expect(loadStoredWatchlistMetadata(aliceIdentity, watchlistMetadataExpiresAt(refreshedAt))).toBeNull();
  });

  it('evicts the least recently updated watchlist cache above ten unique caches', () => {
    for (let index = 0; index < WATCHLIST_METADATA_MAX_CACHES + 1; index += 1) {
      const identity = parseWatchlistCacheIdentity(
        `letterboxd-user${String(index).padStart(2, '0')}-2026-12-29-13.50.00.csv`,
      );
      saveStoredWatchlistMetadata(
        identity,
        [{ key: `boxd:u${index}`, status: 'unmatched', metadata: null }],
        NOW + index * 1_000,
      );
    }
    const overview = loadStoredWatchlistMetadataOverview(NOW + 20_000);
    expect(overview.caches).toHaveLength(WATCHLIST_METADATA_MAX_CACHES);
    expect(overview.caches.map((cache) => cache.id)).not.toContain('username:user00');
    expect(overview.caches.map((cache) => cache.id)).toContain('username:user10');
  });

  it('caps entries per cache and evicts the oldest entries', () => {
    const first = saveStoredWatchlistMetadata(
      aliceIdentity,
      [{ key: 'boxd:oldest', status: 'matched', metadata: makeStoredMetadata() }],
      NOW,
    );
    expect(first.ok).toBe(true);
    const bulk = Array.from(
      { length: WATCHLIST_METADATA_MAX_ENTRIES_PER_CACHE + 5 },
      (_, index) => ({
        key: `boxd:bulk${index}`,
        status: 'unmatched' as const,
        metadata: null,
      }),
    );
    const saved = saveStoredWatchlistMetadata(aliceIdentity, bulk, NOW + DAY_MS);
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.totalEntries).toBe(WATCHLIST_METADATA_MAX_ENTRIES_PER_CACHE);
    }
    const loaded = loadStoredWatchlistMetadata(aliceIdentity, NOW + DAY_MS + 1_000);
    expect(Object.keys(loaded?.entries ?? {})).toHaveLength(
      WATCHLIST_METADATA_MAX_ENTRIES_PER_CACHE,
    );
    expect(loaded?.entries['boxd:oldest']).toBeUndefined();
    expect(loaded?.entries[`boxd:bulk${WATCHLIST_METADATA_MAX_ENTRIES_PER_CACHE - 1}`]).toBeDefined();
  });

  it('keeps the serialized record within the total byte budget by evicting oldest entries', () => {
    const overview = 'x'.repeat(600);
    const bulk = Array.from({ length: 1_900 }, (_, index) => ({
      key: `boxd:film${index}`,
      status: 'matched' as const,
      metadata: makeStoredMetadata({ tmdb_id: index + 1, overview }),
    }));
    const saved = saveStoredWatchlistMetadata(aliceIdentity, bulk, NOW);
    expect(saved.ok).toBe(true);
    if (saved.ok) {
      expect(saved.totalEntries).toBeGreaterThan(0);
      expect(saved.totalEntries).toBeLessThan(bulk.length);
    }
    const stored = localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY) ?? '';
    expect(new TextEncoder().encode(stored).byteLength).toBeLessThanOrEqual(
      WATCHLIST_METADATA_MAX_TOTAL_BYTES,
    );
    const loaded = loadStoredWatchlistMetadata(aliceIdentity, NOW + 1_000);
    expect(loaded).not.toBeNull();
    expect(Object.keys(loaded?.entries ?? {}).length).toBe(saved.ok ? saved.totalEntries : -1);
    expect(loaded?.entries['boxd:film0']).toBeUndefined();
    expect(loaded?.entries['boxd:film1899']).toBeDefined();
  });

  it('retries a quota failure by dropping the oldest other watchlist cache', () => {
    saveStoredWatchlistMetadata(
      aliceIdentity,
      [{ key: 'boxd:aa01', status: 'unmatched', metadata: null }],
      NOW,
    );
    saveStoredWatchlistMetadata(
      bobIdentity,
      [{ key: 'boxd:bb01', status: 'unmatched', metadata: null }],
      NOW + 1_000,
    );
    const originalSetItem = Storage.prototype.setItem;
    let attempts = 0;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      attempts += 1;
      if (attempts === 1) {
        throw new DOMException('full', 'QuotaExceededError');
      }
      originalSetItem.call(this, key, value);
    });
    const saved = saveStoredWatchlistMetadata(
      bobIdentity,
      [{ key: 'boxd:bb02', status: 'unmatched', metadata: null }],
      NOW + 2_000,
    );
    expect(saved.ok).toBe(true);
    expect(attempts).toBe(2);
    const overview = loadStoredWatchlistMetadataOverview(NOW + 3_000);
    expect(overview.caches.map((cache) => cache.id)).toEqual(['username:bob']);
    expect(overview.totalEntries).toBe(2);
  });

  it('reports quota and unavailable failures without throwing', () => {
    saveStoredWatchlistMetadata(
      aliceIdentity,
      [{ key: 'boxd:aa01', status: 'unmatched', metadata: null }],
      NOW,
    );
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(
      saveStoredWatchlistMetadata(
        aliceIdentity,
        [{ key: 'boxd:aa02', status: 'unmatched', metadata: null }],
        NOW + 1_000,
      ),
    ).toEqual({ ok: false, reason: 'quota' });
    vi.restoreAllMocks();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(
      saveStoredWatchlistMetadata(
        aliceIdentity,
        [{ key: 'boxd:aa03', status: 'unmatched', metadata: null }],
        NOW + 1_000,
      ),
    ).toEqual({ ok: false, reason: 'unavailable' });
  });

  it('rejects invalid identities and empty resolution batches without writing', () => {
    expect(
      saveStoredWatchlistMetadata(
        { id: 'username:Alice', username: 'Alice' },
        [{ key: 'boxd:aa01', status: 'unmatched', metadata: null }],
        NOW,
      ),
    ).toEqual({ ok: false, reason: 'invalid' });
    expect(
      saveStoredWatchlistMetadata(
        aliceIdentity,
        [{ key: 'boxd:aa01', status: 'unmatched', metadata: null }],
        Number.NaN,
      ),
    ).toEqual({ ok: false, reason: 'invalid' });
    const empty = saveStoredWatchlistMetadata(
      aliceIdentity,
      [{ key: 'boxd:aa01', status: 'error', metadata: null }],
      NOW,
    );
    expect(empty).toMatchObject({ ok: true, totalEntries: 0 });
    expect(localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY)).toBeNull();
  });

  it('prunes malformed, expired, and future-dated stored data on read', () => {
    const corrupt = [
      '{',
      JSON.stringify({ v: 2, caches: [] }),
      JSON.stringify({ v: 1, caches: 'nope' }),
    ];
    for (const raw of corrupt) {
      localStorage.setItem(WATCHLIST_METADATA_STORAGE_KEY, raw);
      expect(loadStoredWatchlistMetadataOverview(NOW)).toEqual({ caches: [], totalEntries: 0 });
      expect(localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY)).toBeNull();
    }

    const validEntry = {
      status: 'matched',
      metadata: {
        tmdb_id: 5,
        runtime_minutes: 90,
        genres: [{ id: 18, name: 'Drama' }],
        director: 'Director',
        tagline: null,
        overview: 'Synopsis',
        poster_url: 'https://image.tmdb.org/t/p/w500/ok.jpg',
        poster_thumb_url: 'https://evil.example/poster.jpg',
      },
      updatedAt: NOW,
    };
    const raw = JSON.stringify({
      v: 1,
      caches: [
        {
          id: 'username:alice',
          username: 'alice',
          updatedAt: NOW,
          entries: {
            'boxd:ok': validEntry,
            'boxd:bad-status': { status: 'error', metadata: null, updatedAt: NOW },
            'boxd:bad-metadata': {
              status: 'matched',
              metadata: { tmdb_id: 0 },
              updatedAt: NOW,
            },
            'boxd:future': { status: 'unmatched', metadata: null, updatedAt: NOW + 1 },
            'boxd:expired': {
              status: 'unmatched',
              metadata: null,
              updatedAt: NOW - 200 * DAY_MS,
            },
            'boxd:bad-genre': {
              status: 'matched',
              metadata: { tmdb_id: 7, genres: [{ id: -1, name: 'Bad' }] },
              updatedAt: NOW,
            },
          },
        },
        { id: 'username:bob', username: 'alice', updatedAt: NOW, entries: {} },
        { id: 'username:carol', username: 'carol', updatedAt: NOW, entries: 'bad' },
      ],
    }).replace(
      '"entries":{',
      `"entries":{"__proto__":{"status":"unmatched","metadata":null,"updatedAt":${NOW}},`,
    );
    localStorage.setItem(WATCHLIST_METADATA_STORAGE_KEY, raw);
    const loaded = loadStoredWatchlistMetadata(aliceIdentity, NOW);
    expect(Object.keys(loaded?.entries ?? {})).toEqual(['boxd:ok']);
    expect(loaded?.entries['boxd:ok']?.metadata?.poster_url).toBe(
      'https://image.tmdb.org/t/p/w500/ok.jpg',
    );
    expect(loaded?.entries['boxd:ok']?.metadata?.poster_thumb_url).toBeNull();
    const overview = loadStoredWatchlistMetadataOverview(NOW);
    expect(overview.caches.map((cache) => cache.id)).toEqual(['username:alice']);
    expect(overview.totalEntries).toBe(1);
  });

  it('clears all saved watchlist metadata', () => {
    saveStoredWatchlistMetadata(
      aliceIdentity,
      [{ key: 'boxd:aa01', status: 'unmatched', metadata: null }],
      NOW,
    );
    clearStoredWatchlistMetadata();
    expect(loadStoredWatchlistMetadataOverview(NOW)).toEqual({ caches: [], totalEntries: 0 });
    expect(localStorage.getItem(WATCHLIST_METADATA_STORAGE_KEY)).toBeNull();
  });
});
