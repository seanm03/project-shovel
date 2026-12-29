import { describe, expect, it } from 'vitest';
import {
  BYOK_METADATA_MAX_CANDIDATES,
  CoreError,
  FakeCoreClient,
  MAX_FIELD_BYTES,
  type FilmMetadata,
  type MetadataMap,
} from '../../src/lib/core';
import { generateCsv } from '../helpers/csv';

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text);
const header = 'Date,Name,Year,Letterboxd URI\n';

function sampleMetadata(overrides: Partial<FilmMetadata> = {}): FilmMetadata {
  return {
    tmdb_id: 1,
    runtime_minutes: 100,
    genres: [{ id: 28, name: 'Action' }],
    director: 'Jane Director',
    tagline: 'A tagline.',
    overview: 'A synopsis.',
    poster_url: 'https://image.tmdb.org/t/p/w500/abc.jpg',
    poster_thumb_url: 'https://image.tmdb.org/t/p/w342/abc.jpg',
    ...overrides,
  };
}

function smallWatchlist() {
  const csv =
    header +
    '2024-01-05,First Light,2001,https://boxd.it/aa01\n' +
    '2024-01-06,Second Wind,2002,https://boxd.it/bb02\n' +
    '2024-01-07,Third Coast,2003,https://boxd.it/cc03\n' +
    '2024-01-08,Fourth Estate,2004,https://boxd.it/dd04\n' +
    '2024-01-09,Fifth Element,1997,https://boxd.it/ee05\n';
  return { filename: 'watchlist.csv', bytes: bytes(csv) };
}

function participant(label: string, csv: string) {
  return { filename: 'watchlist.csv', label, bytes: bytes(csv) };
}

describe('FakeCoreClient parity and limits', () => {
  const client = new FakeCoreClient();

  it('matches cross-namespace films independently of input order', async () => {
    const codeA = participant('A', `${header}2024-01-01,Ambiguous Film,2000,https://boxd.it/aaa1\n`);
    const slug = participant(
      'Slug',
      `${header}2024-01-01,Ambiguous Film,2000,https://letterboxd.com/film/ambiguous-film/\n`,
    );
    const codeB = participant('B', `${header}2024-01-01,Ambiguous Film,2000,https://boxd.it/bbb2\n`);
    for (const group of [
      [codeA, slug, codeB],
      [slug, codeA, codeB],
      [codeA, codeB, slug],
    ]) {
      const output = await client.compareWatchlists(group, {});
      expect(output.unique_film_count).toBe(3);
      expect(output.match_count).toBe(0);
    }

    const merged = await client.compareWatchlists(
      [
        participant('Code', `${header}2024-01-01,Parasite,2019,https://boxd.it/para19\n`),
        participant(
          'Slug',
          `${header}2024-01-01,Parasite,2019,https://letterboxd.com/film/parasite-2019/\n`,
        ),
      ],
      {},
    );
    expect(merged.unique_film_count).toBe(1);
    expect(merged.match_count).toBe(1);
    expect(merged.matches[0].overlap_count).toBe(2);
  });

  it('canonicalizes seeds and counts eligible films', async () => {
    const input = { filename: 'watchlist.csv', bytes: bytes(generateCsv(5)) };
    const padded = await client.pickRandom(input, { sample_count: 2, seed: '007' });
    const canonical = await client.pickRandom(input, { sample_count: 2, seed: '7' });
    expect(padded.seed).toBe('7');
    expect(padded).toEqual(canonical);
    expect(await client.countEligible(input)).toBe(5);
    expect(await client.countEligible(input, { year_from: 1951, year_to: 1951 })).toBe(1);
  });

  it('enforces file, header, row, and group limits', async () => {
    await expect(
      client.parseWatchlist({ filename: 'watchlist.csv', bytes: new Uint8Array(2 * 1024 * 1024 + 1) }),
    ).rejects.toMatchObject({ code: 'FILE_TOO_LARGE' });

    const longHeader = `${'x'.repeat(MAX_FIELD_BYTES + 1)},Name,Year,Letterboxd URI\n`;
    await expect(
      client.parseWatchlist({ filename: 'watchlist.csv', bytes: bytes(longHeader) }),
    ).rejects.toMatchObject({ code: 'FIELD_TOO_LONG' });

    const tenThousand = bytes(generateCsv(10_000));
    expect(
      (await client.parseWatchlist({ filename: 'watchlist.csv', bytes: tenThousand }))
        .unique_film_count,
    ).toBe(10_000);
    await expect(
      client.parseWatchlist({ filename: 'watchlist.csv', bytes: bytes(generateCsv(10_001)) }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_ROWS' });

    const participants = Array.from({ length: 11 }, (_, index) =>
      participant(`P${index}`, `${header}2024-01-01,Shared,2000,https://boxd.it/sh01\n`),
    );
    await expect(client.compareWatchlists(participants, {})).rejects.toMatchObject({
      code: 'TOO_MANY_FILES',
    });
    await expect(
      client.compareWatchlists(
        [participant('x'.repeat(51), `${header}2024-01-01,A,2000,https://boxd.it/a1\n`), participant('Bob', `${header}2024-01-01,B,2001,https://boxd.it/b1\n`)],
        {},
      ),
    ).rejects.toMatchObject({ code: 'INVALID_LABEL' });
  });

  it('rejects invalid strict dates and accepts literal quotes in unquoted fields', async () => {
    await expect(
      client.parseWatchlist({
        filename: 'renamed.csv',
        bytes: bytes(`${header}2024-02-31,Film,2000,https://boxd.it/a1\n`),
      }),
    ).rejects.toMatchObject({ code: 'WRONG_EXPORT_TYPE' });
    const parsed = await client.parseWatchlist({
      filename: 'watchlist.csv',
      bytes: bytes(`${header}2024-01-01,A "B" Film,2000,https://boxd.it/q3\n`),
    });
    expect(parsed.unique_film_count).toBe(1);
    const title = await client.pickRandom(
      {
        filename: 'watchlist.csv',
        bytes: bytes(`${header}2024-01-01,A "B" Film,2000,https://boxd.it/q3\n`),
      },
      { seed: '1' },
    );
    expect(title.results[0].title).toBe('A "B" Film');
  });

  it('uses the same file-before-options error precedence as WASM', async () => {
    const error = await client
      .pickRandom({ filename: 'watched.csv', bytes: bytes(generateCsv(2)) }, { sample_count: 99 })
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CoreError);
    expect((error as CoreError).code).toBe('WRONG_EXPORT_TYPE');
  });
});

describe('FakeCoreClient metadata support', () => {
  it('stays metadata-disabled by default and rejects metadata-only filters', async () => {
    const client = new FakeCoreClient();
    const capabilities = await client.capabilities();
    expect(capabilities.metadata).toBeUndefined();
    const input = smallWatchlist();
    await expect(client.enrichMetadata!(input, { filters: {} })).rejects.toMatchObject({
      code: 'METADATA_UNAVAILABLE',
    });
    await expect(
      client.countEligible(input, { runtime_from: 90, runtime_to: 120 }),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(
      client.countEligible(input, { genres: [28] }),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  });

  it('reports metadata capabilities and enriches keys in requested deduped order', async () => {
    const client = new FakeCoreClient({
      metadata: {
        enabled: true,
        max_films: 10,
        batch_size: 2,
        films: {
          'boxd:aa01': { metadata: sampleMetadata({ tmdb_id: 11 }) },
          'boxd:bb02': { status: 'unmatched' },
        },
      },
    });
    const capabilities = await client.capabilities();
    expect(capabilities.metadata).toEqual({
      enabled: true,
      max_films: 10,
      batch_size: 2,
      concurrency: 4,
      upstream_timeout_seconds: 4,
    });
    const response = await client.enrichMetadata!(smallWatchlist(), {
      keys: ['boxd:bb02', 'boxd:aa01', 'boxd:bb02'],
    });
    expect(response.total_candidates).toBe(2);
    expect(response.offset).toBe(0);
    expect(response.limit).toBe(2);
    expect(response.next_offset).toBeNull();
    expect(response.max_films).toBe(10);
    expect(response.films.map((film) => film.key)).toEqual(['boxd:bb02', 'boxd:aa01']);
    expect(response.films.map((film) => film.status)).toEqual(['unmatched', 'matched']);
    expect(response.films[1].metadata?.tmdb_id).toBe(11);
    expect(response.summary).toEqual({
      matched: 1,
      ambiguous: 0,
      year_mismatch: 0,
      unmatched: 1,
      error: 0,
    });
    await expect(
      client.enrichMetadata!(smallWatchlist(), { keys: ['boxd:missing'] }),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(client.enrichMetadata!(smallWatchlist(), { keys: [] })).rejects.toMatchObject({
      code: 'INVALID_OPTIONS',
    });
  });

  it('paginates filter enrichment, keeps per-batch summaries, and enforces max_films', async () => {
    const client = new FakeCoreClient({
      metadata: {
        enabled: true,
        max_films: 5,
        batch_size: 2,
        films: {
          'First Light': { metadata: sampleMetadata() },
          'Third Coast': { metadata: sampleMetadata({ runtime_minutes: 130 }) },
        },
      },
    });
    const input = smallWatchlist();
    const first = await client.enrichMetadata!(input, { filters: {}, offset: 0, limit: 2 });
    expect(first.total_candidates).toBe(5);
    expect(first.offset).toBe(0);
    expect(first.limit).toBe(2);
    expect(first.next_offset).toBe(2);
    expect(first.films.map((film) => film.key)).toEqual(['boxd:aa01', 'boxd:bb02']);
    expect(first.summary).toEqual({
      matched: 1,
      ambiguous: 0,
      year_mismatch: 0,
      unmatched: 1,
      error: 0,
    });
    const second = await client.enrichMetadata!(input, { filters: {}, offset: 2, limit: 25 });
    expect(second.limit).toBe(2);
    expect(second.next_offset).toBe(4);
    const last = await client.enrichMetadata!(input, { filters: {}, offset: 4 });
    expect(last.films.map((film) => film.key)).toEqual(['boxd:ee05']);
    expect(last.next_offset).toBeNull();
    const filtered = await client.enrichMetadata!(input, {
      filters: { year_from: 2002, year_to: 2003 },
    });
    expect(filtered.total_candidates).toBe(2);
    expect(filtered.films.map((film) => film.title)).toEqual(['Second Wind', 'Third Coast']);
    await expect(
      client.enrichMetadata!(input, { filters: { runtime_from: 90 } as never }),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });

    const limited = new FakeCoreClient({ metadata: { enabled: true, max_films: 2 } });
    await expect(limited.enrichMetadata!(input, { filters: {} })).rejects.toMatchObject({
      code: 'METADATA_LIMIT_EXCEEDED',
      details: ['limit=2', 'candidates=5'],
    });
  });

  it('dedupes duplicate candidate rows in first-seen order', async () => {
    const client = new FakeCoreClient();
    const csv =
      header +
      '2024-01-01,First Light,2001,https://boxd.it/aa01\n' +
      '2024-01-02,First Light,2001,https://boxd.it/aa01\n' +
      '2024-01-03,Second Wind,2002,https://boxd.it/bb02\n' +
      '2024-01-04,Second Wind,2002,https://boxd.it/bb02\n';
    const list = await client.listMetadataCandidates({
      filename: 'watchlist.csv',
      bytes: bytes(csv),
    });
    expect(list.total_candidates).toBe(2);
    expect(list.films.map((film) => film.key)).toEqual(['boxd:aa01', 'boxd:bb02']);
  });

  it('enriches items mode with validation, paging, and configured caps', async () => {
    const metadata = sampleMetadata({ tmdb_id: 101 });
    const client = new FakeCoreClient({
      metadata: { enabled: true, max_films: 2, batch_size: 1, films: { 'boxd:aa01': { metadata } } },
    });
    const first = await client.enrichMetadataItems(
      [
        { key: 'boxd:aa01', title: 'First Light', year: 2001 },
        { key: 'boxd:bb02', title: 'Second Wind', year: 2002 },
      ],
      { offset: 0, limit: 9 },
    );
    expect(first.total_candidates).toBe(2);
    expect(first.offset).toBe(0);
    expect(first.limit).toBe(1);
    expect(first.next_offset).toBe(1);
    expect(first.films[0]).toMatchObject({ key: 'boxd:aa01', status: 'matched', metadata });
    const second = await client.enrichMetadataItems(
      [
        { key: 'boxd:aa01', title: 'First Light', year: 2001 },
        { key: 'boxd:bb02', title: 'Second Wind', year: 2002 },
      ],
      { offset: 1, limit: 1 },
    );
    expect(second.offset).toBe(1);
    expect(second.next_offset).toBeNull();
    expect(second.films[0]).toMatchObject({ key: 'boxd:bb02', status: 'unmatched', metadata: null });
    await expect(
      client.enrichMetadataItems([
        { key: 'a', title: 'A', year: null },
        { key: 'b', title: 'B', year: null },
        { key: 'c', title: 'C', year: null },
      ]),
    ).rejects.toMatchObject({
      code: 'METADATA_LIMIT_EXCEEDED',
      details: ['limit=2', 'candidates=3'],
    });
    await expect(
      client.enrichMetadataItems([
        { key: 'a', title: 'A', year: null },
        { key: 'a', title: 'B', year: null },
      ]),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(
      client.enrichMetadataItems([{ key: 'a', title: '   ', year: null }]),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(client.enrichMetadataItems([])).rejects.toMatchObject({
      code: 'INVALID_OPTIONS',
    });
  });

  it('treats title_contains: null as absent like core Filters', async () => {
    const client = new FakeCoreClient();
    const list = await client.listMetadataCandidates(smallWatchlist(), {
      title_contains: null,
    } as never);
    expect(list.total_candidates).toBe(5);
    await expect(
      client.listMetadataCandidates(smallWatchlist(), { title_contains: 'first' } as never),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
  });

  it('matches API items-mode validation for key bytes, C1 controls, and option check order', async () => {
    const client = new FakeCoreClient({
      metadata: { enabled: true, max_films: 1, batch_size: 1 },
    });
    const byteLength256 = 'a'.repeat(256);
    await expect(
      client.enrichMetadataItems([{ key: byteLength256, title: 'A', year: null }]),
    ).resolves.toMatchObject({ total_candidates: 1 });

    const overBytes = '€'.repeat(86);
    expect(overBytes.length).toBeLessThanOrEqual(256);
    await expect(
      client.enrichMetadataItems([{ key: overBytes, title: 'A', year: null }]),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });

    await expect(
      client.enrichMetadataItems([{ key: 'a\u0085b', title: 'A', year: null }]),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(
      client.enrichMetadataItems([{ key: 'a\u009fb', title: 'A', year: null }]),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(
      client.enrichMetadataItems([{ key: 'a\u007fb', title: 'A', year: null }]),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });

    const twoItems = [
      { key: 'a', title: 'A', year: null },
      { key: 'b', title: 'B', year: null },
    ];
    await expect(
      client.enrichMetadataItems(twoItems, { limit: 0 }),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(
      client.enrichMetadataItems(twoItems, { offset: -1 }),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(client.enrichMetadataItems(twoItems)).rejects.toMatchObject({
      code: 'METADATA_LIMIT_EXCEEDED',
    });
  });

  it('lists candidates with CSV-native filters, dedupe/order, cap, and filter validation', async () => {
    const client = new FakeCoreClient();
    expect(client.tmdbMatcher).toBeUndefined();
    const input = smallWatchlist();
    const filtered = await client.listMetadataCandidates(input, { year_from: 2002, year_to: 2003 });
    expect(filtered).toEqual({
      total_candidates: 2,
      max_candidates: BYOK_METADATA_MAX_CANDIDATES,
      films: [
        { key: 'boxd:bb02', title: 'Second Wind', year: 2002 },
        { key: 'boxd:cc03', title: 'Third Coast', year: 2003 },
      ],
    });
    await expect(
      client.listMetadataCandidates(input, { title_contains: 'first' } as never),
    ).rejects.toMatchObject({
      code: 'INVALID_OPTIONS',
      message: 'Invalid options: title_contains is no longer supported; remove the filter.',
    });
    await expect(
      client.listMetadataCandidates(input, { runtime_from: 90 }),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(
      client.listMetadataCandidates(input, { genres: [] }),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });

    const large = { filename: 'watchlist.csv', bytes: bytes(generateCsv(260)) };
    const listed = await client.listMetadataCandidates(large);
    expect(listed.total_candidates).toBe(260);
    expect(listed.max_candidates).toBe(BYOK_METADATA_MAX_CANDIDATES);
    expect(listed.films).toHaveLength(260);
    expect(listed.films[0].key).toBe('boxd:Synthetic00000');

    const matcher = {
      prepareLookup: async () => ({ kind: 'search' as const, url: 'unused' }),
      resolveSearch: async () => ({ kind: 'done' as const, status: 'unmatched' as const }),
      resolveDetails: async () => ({ status: 'error' as const, metadata: null }),
    };
    const withMatcher = new FakeCoreClient({ tmdbMatcher: matcher });
    expect(withMatcher.tmdbMatcher).toBe(matcher);
  });

  it('applies runtime/genres filters against metadata with OR genres and missing exclusion', async () => {
    const metadata: MetadataMap = {
      'boxd:aa01': sampleMetadata({ runtime_minutes: 100, genres: [{ id: 28, name: 'Action' }] }),
      'boxd:bb02': sampleMetadata({ runtime_minutes: 130, genres: [{ id: 18, name: 'Drama' }] }),
      'boxd:cc03': sampleMetadata({ runtime_minutes: 90, genres: [{ id: 28, name: 'Action' }] }),
    };
    const client = new FakeCoreClient({
      metadata: {
        enabled: true,
        films: {
          'boxd:aa01': { metadata: metadata['boxd:aa01'] },
          'boxd:bb02': { metadata: metadata['boxd:bb02'] },
          'boxd:cc03': { metadata: metadata['boxd:cc03'] },
        },
      },
    });
    const input = smallWatchlist();
    expect(await client.countEligible(input, { runtime_from: 1, runtime_to: 120 }, undefined, metadata)).toBe(
      2,
    );
    expect(await client.countEligible(input, { genres: [18] }, undefined, metadata)).toBe(1);
    expect(await client.countEligible(input, { genres: [28, 18] }, undefined, metadata)).toBe(3);
    expect(
      await client.countEligible(input, { genres: [28], runtime_to: 100 }, undefined, metadata),
    ).toBe(2);
    const picked = await client.pickRandom(input, { sample_count: 5, seed: '1' }, undefined, metadata);
    expect(picked.results).toHaveLength(5);
    expect(picked.results.map((film) => film.key).sort()).toEqual([
      'boxd:aa01',
      'boxd:bb02',
      'boxd:cc03',
      'boxd:dd04',
      'boxd:ee05',
    ]);
    expect(picked.results.filter((film) => film.metadata).length).toBe(3);
    expect(picked.results.find((film) => film.title === 'Fourth Estate')?.metadata).toBeUndefined();
    await expect(
      client.countEligible(input, { runtime_from: 0 }, undefined, metadata),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(
      client.countEligible(input, { runtime_from: 1441 }, undefined, metadata),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(
      client.countEligible(input, { runtime_from: 120, runtime_to: 90 }, undefined, metadata),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(
      client.countEligible(input, { genres: [999_999] }, undefined, metadata),
    ).rejects.toMatchObject({ code: 'INVALID_OPTIONS' });
    await expect(client.countEligible(input, { runtime_from: 90 })).rejects.toMatchObject({
      code: 'INVALID_OPTIONS',
    });
  });
});
