import { describe, expect, it } from 'vitest';
import validSmall from '../../../fixtures/csv/valid_small.csv?raw';
import watchedCsv from '../../../fixtures/csv/watched.csv?raw';
import groupAlice from '../../../fixtures/csv/group_alice.csv?raw';
import groupBob from '../../../fixtures/csv/group_bob.csv?raw';
import groupCarol from '../../../fixtures/csv/group_carol.csv?raw';
import { CoreError, resolveWasmModuleUrl, WasmCoreClient, type Filters } from '../../src/lib/core';

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text);
const createClient = () => new WasmCoreClient('/test-base/');

describe('real WASM integration', () => {
  it('resolves the WASM module under the configured base path', () => {
    expect(import.meta.env.VITE_CORE_MODE).toBe('wasm');
    expect(resolveWasmModuleUrl('/test-base/')).toBe('/test-base/wasm/toolboxd_wasm.js');
    const resolved = new URL(resolveWasmModuleUrl('/test-base/'), window.location.origin);
    expect(resolved.pathname.startsWith('/test-base/wasm/')).toBe(true);
    const client = createClient();
    expect(client).toBeInstanceOf(WasmCoreClient);
  });

  it('parses a valid watchlist through the WASM boundary', async () => {
    const client = createClient();
    const stats = await client.parseWatchlist({
      filename: 'watchlist.csv',
      bytes: bytes(validSmall),
    });
    expect(stats.unique_film_count).toBe(5);
    expect(stats.requires_confirmation).toBe(false);
  });

  it('returns reproducible seeded picks', async () => {
    const client = createClient();
    const input = { filename: 'watchlist.csv', bytes: bytes(validSmall) };
    const options = { sample_count: 2, seed: '123456789' };
    const first = await client.pickRandom(input, options);
    const second = await client.pickRandom(input, options);
    expect(second).toEqual(first);
    expect(first.seed).toBe('123456789');
    expect(first.results.length).toBe(2);
    expect(first.results[0].title).toBe('Second Wind');
    expect(first.results[1].title).toBe('Fifth Element');
    expect(first.results.map((result) => result.key)).toEqual(['boxd:bb02', 'boxd:ee05']);
  });

  it('counts eligible films for the requested filters', async () => {
    const client = createClient();
    const input = { filename: 'watchlist.csv', bytes: bytes(validSmall) };
    expect(await client.countEligible(input)).toBe(5);
    expect(await client.countEligible(input, { year_from: 2003, year_to: 2004 })).toBe(2);
    const removedTitleFilter = { title_contains: 'no-such-title' } as unknown as Filters;
    await expect(client.countEligible(input, removedTitleFilter)).rejects.toMatchObject({
      code: 'INVALID_OPTIONS',
    });
  });

  it('surfaces the shared error envelope for wrong files', async () => {
    const client = createClient();
    await expect(
      client.parseWatchlist({ filename: 'watched.csv', bytes: bytes(watchedCsv) }),
    ).rejects.toMatchObject({ code: 'WRONG_EXPORT_TYPE' });
    try {
      await client.parseWatchlist({ filename: 'watched.csv', bytes: bytes(watchedCsv) });
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(CoreError);
      expect((error as CoreError).code).toBe('WRONG_EXPORT_TYPE');
    }
  });

  it('compares watchlists and returns overlaps from the WASM core', async () => {
    const client = createClient();
    const output = await client.compareWatchlists(
      [
        { filename: 'watchlist-alice.csv', label: 'Alice', bytes: bytes(groupAlice) },
        { filename: 'watchlist-bob.csv', label: 'Bob', bytes: bytes(groupBob) },
        { filename: 'watchlist-carol.csv', label: 'Carol', bytes: bytes(groupCarol) },
      ],
      { threshold: 2 },
    );
    expect(output.match_count).toBe(3);
    expect(output.matches[0].title).toBe('Charlie Meridian');
    expect(output.matches[0].overlap_count).toBe(3);
    expect(output.participants[0].label).toBe('Alice');
    expect(output.participants[0].filename_display).toBe('watchlist-alice.csv');
  });

  it('reports the real filename in group stats', async () => {
    const client = createClient();
    const output = await client.compareWatchlists(
      [
        { filename: 'watchlist.csv', label: 'Alice', bytes: bytes(groupAlice) },
        { filename: 'my-watchlist.csv', label: 'Bob', bytes: bytes(groupBob) },
      ],
      { threshold: 2 },
    );
    expect(output.participants[1].filename_display).toBe('my-watchlist.csv');
    expect(output.participants[1].requires_confirmation).toBe(true);
  });

  it('exposes the documented limits', async () => {
    const client = createClient();
    const caps = await client.capabilities();
    expect(caps.max_file_bytes).toBe(2 * 1024 * 1024);
    expect(caps.max_files_group).toBe(10);
    expect(caps.default_threshold).toBe(2);
  });

  it('lists metadata candidates and applies CSV-native filters through WASM', async () => {
    const client = createClient();
    const input = { filename: 'watchlist.csv', bytes: bytes(validSmall) };
    const all = await client.listMetadataCandidates(input);
    expect(all.total_candidates).toBe(5);
    expect(all.max_candidates).toBe(10_000);
    expect(all.films.map((film) => film.key)).toEqual([
      'boxd:aa01',
      'boxd:bb02',
      'boxd:cc03',
      'boxd:dd04',
      'boxd:ee05',
    ]);
    expect(all.films[0]).toEqual({ key: 'boxd:aa01', title: 'First Light', year: 2001 });

    const recent = await client.listMetadataCandidates(input, { year_from: 2003, year_to: 2004 });
    expect(recent.total_candidates).toBe(2);
    expect(recent.films.map((film) => film.title)).toEqual(['Third Coast', 'Fourth Estate']);

    const none = await client.listMetadataCandidates(input, { year_from: 2030 });
    expect(none).toEqual({ total_candidates: 0, max_candidates: 10_000, films: [] });
  });

  it('counts and picks with metadata-backed runtime and genre filters through WASM', async () => {
    const client = createClient();
    const input = { filename: 'watchlist.csv', bytes: bytes(validSmall) };
    const metadata = {
      'boxd:aa01': {
        tmdb_id: 101,
        runtime_minutes: 100,
        genres: [{ id: 28, name: 'Action' }],
        director: 'Jane Director',
        tagline: 'First tagline.',
        overview: 'First synopsis.',
        poster_url: 'https://image.tmdb.org/t/p/w500/first.jpg',
        poster_thumb_url: 'https://image.tmdb.org/t/p/w342/first.jpg',
      },
      'boxd:cc03': {
        tmdb_id: 103,
        runtime_minutes: 90,
        genres: [{ id: 28, name: 'Action' }],
        director: 'Third Director',
        tagline: 'Third tagline.',
        overview: 'Third synopsis.',
        poster_url: 'https://image.tmdb.org/t/p/w500/third.jpg',
        poster_thumb_url: 'https://image.tmdb.org/t/p/w342/third.jpg',
      },
      'boxd:ee05': {
        tmdb_id: 105,
        runtime_minutes: 126,
        genres: [{ id: 18, name: 'Drama' }],
        director: 'Fifth Director',
        tagline: 'Fifth tagline.',
        overview: 'Fifth synopsis.',
        poster_url: 'https://image.tmdb.org/t/p/w500/fifth.jpg',
        poster_thumb_url: 'https://image.tmdb.org/t/p/w342/fifth.jpg',
      },
    };
    const filters = { runtime_from: 95, runtime_to: 105, genres: [28] };
    expect(await client.countEligible(input, filters, undefined, metadata)).toBe(1);
    expect(
      await client.countEligible(input, { runtime_from: 90, genres: [28] }, undefined, metadata),
    ).toBe(2);

    const output = await client.pickRandom(
      input,
      { sample_count: 1, seed: '123456789', filters },
      undefined,
      metadata,
    );
    expect(output.eligible_count).toBe(1);
    expect(output.results).toHaveLength(1);
    expect(output.results[0].title).toBe('First Light');
    expect(output.results[0].year).toBe(2001);
    expect(output.results[0].metadata).toMatchObject({
      tmdb_id: 101,
      runtime_minutes: 100,
      genres: [{ id: 28, name: 'Action' }],
      director: 'Jane Director',
      tagline: 'First tagline.',
      overview: 'First synopsis.',
      poster_url: 'https://image.tmdb.org/t/p/w500/first.jpg',
      poster_thumb_url: 'https://image.tmdb.org/t/p/w342/first.jpg',
    });
  });

  it('decodes TMDb lookup, search, and details helper JSON shapes through WASM', async () => {
    const client = createClient();
    const prep = await client.tmdbMatcher.prepareLookup('  First   Light ', 2001);
    expect(prep.kind).toBe('search');
    if (prep.kind === 'search') {
      const url = new URL(prep.url);
      expect(`${url.origin}${url.pathname}`).toBe('https://api.themoviedb.org/3/search/movie');
      expect(url.searchParams.get('query')).toBe('first light');
      expect(url.searchParams.get('include_adult')).toBe('false');
      expect(url.searchParams.get('language')).toBe('en-US');
      expect(url.searchParams.get('page')).toBe('1');
      expect(url.searchParams.get('year')).toBe('2001');
      expect(url.searchParams.has('api_key')).toBe(false);
    }
    expect(await client.tmdbMatcher.prepareLookup('   ', 2001)).toEqual({
      kind: 'done',
      status: 'unmatched',
    });

    const searchJson = JSON.stringify({
      page: 1,
      results: [
        {
          id: 101,
          title: 'First Light',
          original_title: 'First Light',
          release_date: '2001-01-01',
        },
      ],
      total_results: 1,
      total_pages: 1,
    });
    expect(await client.tmdbMatcher.resolveSearch(searchJson, 'First Light', 2001)).toEqual({
      kind: 'details',
      tmdb_id: 101,
      details_url:
        'https://api.themoviedb.org/3/movie/101?language=en-US&append_to_response=credits',
      expected_year: 2001,
    });

    const retry = await client.tmdbMatcher.resolveSearch(
      JSON.stringify({ page: 1, results: [], total_results: 0, total_pages: 0 }),
      'First Light',
      2001,
    );
    expect(retry.kind).toBe('retry_without_year');
    if (retry.kind === 'retry_without_year') {
      const retryUrl = new URL(retry.url);
      expect(retryUrl.searchParams.get('query')).toBe('first light');
      expect(retryUrl.searchParams.has('year')).toBe(false);
    }

    const detailsJson = JSON.stringify({
      id: 101,
      title: 'First Light',
      original_title: 'First Light',
      release_date: '2001-01-01',
      runtime: 100,
      genres: [{ id: 28, name: 'Action' }],
      tagline: 'First tagline.',
      overview: 'First synopsis.',
      poster_path: '/first.jpg',
      credits: {
        crew: [{ job: 'Director', department: 'Directing', name: 'Jane Director' }],
      },
    });
    const resolution = await client.tmdbMatcher.resolveDetails(
      detailsJson,
      101,
      'First Light',
      2001,
    );
    expect(resolution.status).toBe('matched');
    expect(resolution.metadata).toMatchObject({
      tmdb_id: 101,
      runtime_minutes: 100,
      genres: [{ id: 28, name: 'Action' }],
      director: 'Jane Director',
      tagline: 'First tagline.',
      overview: 'First synopsis.',
      poster_url: 'https://image.tmdb.org/t/p/w500/first.jpg',
      poster_thumb_url: 'https://image.tmdb.org/t/p/w342/first.jpg',
    });
  });
});
