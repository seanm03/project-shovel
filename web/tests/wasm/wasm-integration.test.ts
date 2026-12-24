import { describe, expect, it } from 'vitest';
import validSmall from '../../../fixtures/csv/valid_small.csv?raw';
import watchedCsv from '../../../fixtures/csv/watched.csv?raw';
import groupAlice from '../../../fixtures/csv/group_alice.csv?raw';
import groupBob from '../../../fixtures/csv/group_bob.csv?raw';
import groupCarol from '../../../fixtures/csv/group_carol.csv?raw';
import { CoreError, resolveWasmModuleUrl, WasmCoreClient } from '../../src/lib/core';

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
  });

  it('counts eligible films for the requested filters', async () => {
    const client = createClient();
    const input = { filename: 'watchlist.csv', bytes: bytes(validSmall) };
    expect(await client.countEligible(input)).toBe(5);
    expect(await client.countEligible(input, { year_from: 2003, year_to: 2004 })).toBe(2);
    expect(await client.countEligible(input, { title_contains: 'no-such-title' })).toBe(0);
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
});
