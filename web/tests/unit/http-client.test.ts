import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CoreError,
  createCoreClient,
  FakeCoreClient,
  HttpCoreClient,
  resolveApiUrl,
  WasmCoreClient,
  type ParsedWatchlistSummary,
} from '../../src/lib/core';

interface CapturedCall {
  url: string;
  init: RequestInit;
}

function responseFor(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  } as Response;
}

function createFetch(body: unknown = {}, status = 200) {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return responseFor(body, status);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const summary: ParsedWatchlistSummary = {
  row_count: 2,
  valid_row_count: 2,
  unique_film_count: 2,
  duplicates_removed: 0,
  skipped_rows: 0,
  invalid_uri_rows: 0,
  missing_year_rows: 0,
  year_min: 2000,
  year_max: 2001,
  requires_confirmation: false,
  filename_display: 'watchlist.csv',
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('HttpCoreClient', () => {
  it('resolves API URLs from empty, relative, and absolute bases', () => {
    expect(resolveApiUrl('', '/api/v1/health')).toBe('/api/v1/health');
    expect(resolveApiUrl('/project-shovel/', '/api/v1/health')).toBe(
      '/project-shovel/api/v1/health',
    );
    expect(resolveApiUrl('http://127.0.0.1:3000/', 'api/v1/health')).toBe(
      'http://127.0.0.1:3000/api/v1/health',
    );
  });

  it('parseWatchlist posts multipart watchlist bytes without manual content type', async () => {
    const { calls, fetchImpl } = createFetch(summary);
    const client = new HttpCoreClient('http://127.0.0.1:3000', fetchImpl);
    expect(client.runsLocally).toBe(false);
    const bytes = new TextEncoder().encode('Date,Name,Year,Letterboxd URI\n');
    const result = await client.parseWatchlist({ filename: 'watchlist.csv', bytes });
    expect(result).toEqual(summary);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://127.0.0.1:3000/api/v1/watchlist/parse');
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.credentials).toBe('omit');
    expect(calls[0].init.cache).toBe('no-store');
    expect(calls[0].init.mode).toBe('cors');
    expect(new Headers(calls[0].init.headers).has('content-type')).toBe(false);
    const form = calls[0].init.body as FormData;
    expect([...form.keys()]).toEqual(['watchlist']);
    const file = form.get('watchlist') as File;
    expect(file.name).toBe('watchlist.csv');
    expect(file.type).toBe('text/csv');
    expect(Array.from(new Uint8Array(await file.arrayBuffer()))).toEqual(Array.from(bytes));
  });

  it('countEligible includes options only when filters are supplied', async () => {
    const { calls, fetchImpl } = createFetch(3);
    const client = new HttpCoreClient('', fetchImpl);
    const bytes = new Uint8Array([1, 2, 3]);
    await expect(client.countEligible({ filename: 'a.csv', bytes })).resolves.toBe(3);
    const firstForm = calls[0].init.body as FormData;
    expect([...firstForm.keys()]).toEqual(['watchlist']);

    await expect(
      client.countEligible({ filename: 'a.csv', bytes }, { year_from: 2000, title_contains: 'x' }),
    ).resolves.toBe(3);
    const secondForm = calls[1].init.body as FormData;
    expect([...secondForm.keys()]).toEqual(['watchlist', 'options']);
    expect(JSON.parse(String(secondForm.get('options')))).toEqual({
      filters: { year_from: 2000, title_contains: 'x' },
    });
    expect(calls[1].url).toBe('/api/v1/watchlist/count-eligible');
  });

  it('pickRandom and compareWatchlists send ordered multipart fields', async () => {
    const { calls, fetchImpl } = createFetch({});
    const client = new HttpCoreClient('https://api.example.test/prefix', fetchImpl);
    await client.pickRandom(
      { filename: 'a.csv', bytes: new Uint8Array(1) },
      { sample_count: 2, seed: 's' },
    );
    const pickForm = calls[0].init.body as FormData;
    expect([...pickForm.keys()]).toEqual(['watchlist', 'options']);
    expect(JSON.parse(String(pickForm.get('options')))).toEqual({ sample_count: 2, seed: 's' });
    expect(calls[0].url).toBe('https://api.example.test/prefix/api/v1/random-picker');

    await client.compareWatchlists(
      [
        { filename: 'a.csv', label: 'Alice', bytes: new Uint8Array(1) },
        { filename: 'b.csv', label: 'Bob', bytes: new Uint8Array(2) },
      ],
      { threshold: 2 },
    );
    const groupForm = calls[1].init.body as FormData;
    expect([...groupForm.keys()]).toEqual(['watchlist', 'label', 'watchlist', 'label', 'options']);
    expect(groupForm.getAll('label')).toEqual(['Alice', 'Bob']);
    const files = groupForm.getAll('watchlist') as File[];
    expect(files.map((file) => file.name)).toEqual(['a.csv', 'b.csv']);
    expect(JSON.parse(String(groupForm.get('options')))).toEqual({ threshold: 2 });
    expect(calls[1].url).toBe('https://api.example.test/prefix/api/v1/group-watchlist');
  });

  it('capabilities performs a GET and maps core error envelopes', async () => {
    const { calls, fetchImpl } = createFetch(
      { error: { code: 'EMPTY_WATCHLIST', message: 'The file is empty.', details: ['d'] } },
      400,
    );
    const client = new HttpCoreClient('', fetchImpl);
    await expect(client.capabilities()).rejects.toMatchObject({
      name: 'CoreError',
      code: 'EMPTY_WATCHLIST',
      message: 'The file is empty.',
      details: ['d'],
    });
    expect(calls[0].url).toBe('/api/v1/capabilities');
    expect(calls[0].init.method).toBe('GET');
  });

  it('maps non-JSON responses, network failures, and aborts', async () => {
    const malformed = createFetch('not json', 500);
    const client = new HttpCoreClient('', malformed.fetchImpl);
    await expect(client.capabilities()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'The API returned an error.',
    });

    const malformedOk = createFetch('not json', 200);
    const okClient = new HttpCoreClient('', malformedOk.fetchImpl);
    await expect(okClient.capabilities()).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
      message: 'The API returned an error.',
    });

    const networkFailure = (async () => {
      throw new TypeError('network down');
    }) as typeof fetch;
    const offline = new HttpCoreClient('', networkFailure);
    await expect(offline.capabilities()).rejects.toMatchObject({ code: 'API_UNAVAILABLE' });

    const preAborted = new AbortController();
    preAborted.abort();
    const neverCalled = vi.fn() as unknown as typeof fetch;
    const abortedClient = new HttpCoreClient('', neverCalled);
    await expect(
      abortedClient.parseWatchlist({ filename: 'a.csv', bytes: new Uint8Array() }, preAborted.signal),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(neverCalled).not.toHaveBeenCalled();

    const abortingFetch = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('Aborted');
          error.name = 'AbortError';
          reject(error);
        });
      })) as typeof fetch;
    const controller = new AbortController();
    const aborting = new HttpCoreClient('', abortingFetch);
    const pending = aborting.parseWatchlist(
      { filename: 'a.csv', bytes: new Uint8Array() },
      controller.signal,
    );
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(CoreError);
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
  });

  it('classifies an abort during the response body read as CANCELLED', async () => {
    const controller = new AbortController();
    const abortingBody = (async () =>
      ({
        ok: true,
        status: 200,
        text: async () => {
          controller.abort();
          const error = new Error('Aborted');
          error.name = 'AbortError';
          throw error;
        },
      }) as unknown as Response) as typeof fetch;
    const client = new HttpCoreClient('', abortingBody);
    await expect(
      client.parseWatchlist({ filename: 'a.csv', bytes: new Uint8Array() }, controller.signal),
    ).rejects.toMatchObject({ code: 'CANCELLED' });

    const failedBody = (async () =>
      ({
        ok: true,
        status: 200,
        text: async () => {
          throw new Error('stream reset');
        },
      }) as unknown as Response) as typeof fetch;
    const failing = new HttpCoreClient('', failedBody);
    await expect(
      failing.parseWatchlist({ filename: 'a.csv', bytes: new Uint8Array() }),
    ).rejects.toMatchObject({ code: 'API_UNAVAILABLE' });
  });

  it('times out stalled requests as API_UNAVAILABLE without retrying', async () => {
    let calls = 0;
    const stalled = ((_: RequestInfo | URL, init?: RequestInit) => {
      calls += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const error = new Error('Aborted');
          error.name = 'AbortError';
          reject(error);
        });
      });
    }) as typeof fetch;
    const client = new HttpCoreClient('', stalled, 10);
    await expect(
      client.parseWatchlist({ filename: 'a.csv', bytes: new Uint8Array() }),
    ).rejects.toMatchObject({
      code: 'API_UNAVAILABLE',
      message: 'The API did not respond in time.',
    });
    expect(calls).toBe(1);
  });

  it('selects HttpCoreClient only in http mode and preserves fake/wasm defaults', () => {
    vi.stubEnv('VITE_CORE_MODE', 'http');
    expect(createCoreClient()).toBeInstanceOf(HttpCoreClient);
    vi.stubEnv('VITE_CORE_MODE', 'fake');
    expect(createCoreClient()).toBeInstanceOf(FakeCoreClient);
    vi.stubEnv('VITE_CORE_MODE', 'wasm');
    expect(createCoreClient()).toBeInstanceOf(WasmCoreClient);
  });
});
