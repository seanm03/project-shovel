import { describe, expect, it } from 'vitest';
import { CoreError, FakeCoreClient, MAX_FIELD_BYTES } from '../../src/lib/core';
import { generateCsv } from '../helpers/csv';

const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text);
const header = 'Date,Name,Year,Letterboxd URI\n';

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
