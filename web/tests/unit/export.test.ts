import { describe, expect, it, vi } from 'vitest';
import {
  GROUP_CSV_HEADER,
  GROUP_EXPORT_FILENAME,
  RANDOM_CSV_HEADER,
  RANDOM_EXPORT_FILENAME,
  buildGroupCsv,
  buildRandomCsv,
  downloadCsv,
} from '../../src/lib/export/csv';

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      row.push(cell);
      cell = '';
    } else if (char === '\r' && text[index + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      index += 1;
    } else {
      cell += char;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

describe('CSV export', () => {
  it('builds random rows with fixed header, empty values, CRLF, and trailing newline', () => {
    const csv = buildRandomCsv([
      { title: 'Alpha', year: 2001, letterboxd_uri: 'https://boxd.it/a1' },
      { title: 'No Year', year: null, letterboxd_uri: null },
    ]);
    expect(RANDOM_EXPORT_FILENAME).toBe('project-shovel-random-picks.csv');
    expect(csv).toBe(
      `${RANDOM_CSV_HEADER}\r\n` +
        '"Alpha","2001","https://boxd.it/a1"\r\n' +
        '"No Year","",""\r\n',
    );
    for (const row of parseCsv(csv)) {
      expect(row).toHaveLength(3);
    }
  });

  it('keeps the random export columns unchanged when metadata is attached', () => {
    const csv = buildRandomCsv([
      {
        title: 'First Light',
        year: 2001,
        letterboxd_uri: 'https://boxd.it/aa01',
        metadata: {
          tmdb_id: 1,
          runtime_minutes: 100,
          genres: [{ id: 28, name: 'Action' }],
          director: 'Jane Director',
          tagline: 'A tagline.',
          poster_url: 'https://image.tmdb.org/t/p/w500/a.jpg',
          poster_thumb_url: 'https://image.tmdb.org/t/p/w342/a.jpg',
        },
      },
    ]);
    expect(csv).toBe(
      `${RANDOM_CSV_HEADER}\r\n"First Light","2001","https://boxd.it/aa01"\r\n`,
    );
  });

  it('builds group rows with overlap counts and participants in input order', () => {
    const csv = buildGroupCsv([
      {
        title: 'Shared Film',
        year: 2003,
        letterboxd_uri: 'https://boxd.it/s1',
        overlap_count: 3,
        participants: ['Alice', 'Bob', 'Carol'],
      },
      {
        title: 'Unknown',
        year: null,
        letterboxd_uri: null,
        overlap_count: 2,
        participants: ['Alice; Bob', 'Carol'],
      },
    ]);
    expect(GROUP_EXPORT_FILENAME).toBe('project-shovel-group-common-films.csv');
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(GROUP_CSV_HEADER);
    expect(lines[1]).toBe('"Shared Film","2003","https://boxd.it/s1","3","Alice; Bob; Carol"');
    expect(lines[2]).toBe('"Unknown","","","2","Alice; Bob; Carol"');
    expect(lines[3]).toBe('');
    for (const row of parseCsv(csv)) {
      expect(row).toHaveLength(5);
    }
  });

  it('mitigates formula-leading cells with a tab prefix and quotes them', () => {
    const dangerous = [
      '=1+2',
      '+cmd',
      '-2+3',
      '@SUM(A1)',
      '  =1+2',
      '＝1',
      '＋1',
      '－1',
      '＠SUM',
      ' \t=1+2',
      '  +cmd',
      '\u00A0-2',
      '\u3000@SUM',
    ];
    const csv = buildRandomCsv(
      dangerous.map((title) => ({ title, year: 2000, letterboxd_uri: 'https://boxd.it/x' })),
    );
    const rows = parseCsv(csv);
    for (let index = 0; index < dangerous.length; index += 1) {
      expect(rows[index + 1][0]).toBe(`\t${dangerous[index]}`);
    }
    const lines = csv.split('\r\n');
    expect(lines[1]).toBe('"\t=1+2","2000","https://boxd.it/x"');
    expect(lines[5]).toBe('"\t  =1+2","2000","https://boxd.it/x"');
    expect(lines[6]).toBe('"\t＝1","2000","https://boxd.it/x"');
    expect(lines[10]).toBe('"\t \t=1+2","2000","https://boxd.it/x"');
  });

  it('mitigates control-leading cells with a single-quote prefix', () => {
    const csv = buildRandomCsv([
      { title: '\tTabbed', year: 2000, letterboxd_uri: 'https://boxd.it/t' },
      { title: '\rCarriage', year: 2000, letterboxd_uri: 'https://boxd.it/r' },
      { title: '\nLine', year: 2000, letterboxd_uri: 'https://boxd.it/n' },
    ]);
    const rows = parseCsv(csv);
    expect(rows[1][0]).toBe("'\tTabbed");
    expect(rows[2][0]).toBe("'\rCarriage");
    expect(rows[3][0]).toBe("'\nLine");
    expect(csv).toContain('"\'\\tTabbed"'.replace('\\t', '\t'));
  });

  it('escapes internal quotes, commas, and line breaks and leaves safe titles unchanged', () => {
    const csv = buildRandomCsv([
      {
        title: 'Comma, "Quote"\r\nNext',
        year: 1999,
        letterboxd_uri: 'https://boxd.it/q?a=1,2&b="3"',
      },
      { title: 'Safe = mid title', year: 2004, letterboxd_uri: null },
      { title: '42', year: 2012, letterboxd_uri: '' },
    ]);
    const rows = parseCsv(csv);
    expect(rows).toHaveLength(4);
    expect(rows[1][0]).toBe('Comma, "Quote"\r\nNext');
    expect(rows[1][2]).toBe('https://boxd.it/q?a=1,2&b="3"');
    expect(rows[2][0]).toBe('Safe = mid title');
    expect(rows[3][0]).toBe('42');
    expect(rows[3][2]).toBe('');
  });

  it('downloads with a fixed UTF-8 CSV Blob, removes the anchor, and revokes on the next macrotask', async () => {
    const csv = buildRandomCsv([{ title: 'Alpha', year: 2001, letterboxd_uri: null }]);
    let capturedBlob: Blob | null = null;
    let capturedAnchor: { href: string; download: string; connected: boolean } | null = null;
    const revoked: string[] = [];
    const scheduled: Array<() => void> = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const storageSpy = vi.spyOn(Storage.prototype, 'setItem');
    const consoleSpies = [
      vi.spyOn(console, 'log').mockImplementation(() => {}),
      vi.spyOn(console, 'debug').mockImplementation(() => {}),
      vi.spyOn(console, 'info').mockImplementation(() => {}),
    ];
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(function (this: HTMLAnchorElement) {
        capturedAnchor = { href: this.href, download: this.download, connected: this.isConnected };
      });

    downloadCsv(RANDOM_EXPORT_FILENAME, csv, {
      createObjectURL: (blob) => {
        capturedBlob = blob;
        return 'blob:project-shovel-test';
      },
      revokeObjectURL: (url) => revoked.push(url),
      schedule: (callback) => scheduled.push(callback),
    });

    expect(capturedBlob).not.toBeNull();
    expect(capturedBlob!.type).toBe('text/csv;charset=utf-8');
    expect(await capturedBlob!.text()).toBe(csv);
    expect(capturedAnchor).toEqual({
      href: 'blob:project-shovel-test',
      download: RANDOM_EXPORT_FILENAME,
      connected: true,
    });
    expect(document.querySelectorAll('a[download]')).toHaveLength(0);
    expect(revoked).toEqual([]);
    expect(scheduled).toHaveLength(1);
    scheduled[0]();
    expect(revoked).toEqual(['blob:project-shovel-test']);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(storageSpy).not.toHaveBeenCalled();
    for (const spy of consoleSpies) {
      expect(spy).not.toHaveBeenCalled();
    }
    clickSpy.mockRestore();
    fetchSpy.mockRestore();
    storageSpy.mockRestore();
    for (const spy of consoleSpies) {
      spy.mockRestore();
    }
  });
});
