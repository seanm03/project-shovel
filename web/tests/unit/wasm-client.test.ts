import { describe, expect, it } from 'vitest';
import { CoreError, WasmCoreClient, WORKER_THRESHOLD_BYTES } from '../../src/lib/core';
import type { WorkerLike } from '../../src/lib/core/worker-bridge';
import type { WasmModule, WorkerRequest, WorkerResponse } from '../../src/lib/core/worker-protocol';
import type { FilmMetadata, ParsedWatchlistSummary } from '../../src/lib/core/client';

class FakeWorker implements WorkerLike {
  messages: WorkerRequest[] = [];
  terminated = false;
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;

  postMessage(message: WorkerRequest): void {
    this.messages.push(message);
  }

  terminate(): void {
    this.terminated = true;
  }

  respond(response: WorkerResponse): void {
    this.onmessage?.({ data: response } as MessageEvent<WorkerResponse>);
  }
}

function deferredResponder(fake: FakeWorker, responseFor: (request: WorkerRequest) => WorkerResponse) {
  const original = fake.postMessage.bind(fake);
  fake.postMessage = (message: WorkerRequest) => {
    original(message);
    queueMicrotask(() => fake.respond(responseFor(message)));
  };
}

const summary: ParsedWatchlistSummary = {
  row_count: 1,
  valid_row_count: 1,
  unique_film_count: 1,
  duplicates_removed: 0,
  skipped_rows: 0,
  invalid_uri_rows: 0,
  missing_year_rows: 0,
  year_min: 2000,
  year_max: 2000,
  requires_confirmation: false,
  filename_display: 'watchlist.csv',
};

describe('WasmCoreClient', () => {
  it('maps missing WASM modules to WASM_UNAVAILABLE', async () => {
    const client = new WasmCoreClient('/missing-wasm-base/');
    await expect(client.capabilities()).rejects.toMatchObject({ code: 'WASM_UNAVAILABLE' });
    try {
      await client.capabilities();
      throw new Error('expected failure');
    } catch (error) {
      expect(error).toBeInstanceOf(CoreError);
      expect((error as CoreError).code).toBe('WASM_UNAVAILABLE');
    }
  });

  it('keeps below-threshold operations on the direct path without creating a worker', async () => {
    let factoryCalls = 0;
    const client = new WasmCoreClient('/missing-wasm-base/', {
      thresholdBytes: 100,
      workerFactory: () => {
        factoryCalls += 1;
        return new FakeWorker();
      },
    });
    await expect(
      client.parseWatchlist({ filename: 'watchlist.csv', bytes: new Uint8Array(50) }),
    ).rejects.toMatchObject({ code: 'WASM_UNAVAILABLE' });
    expect(factoryCalls).toBe(0);
  });

  it('routes large operations to the worker with base-path URLs and payloads', async () => {
    const fake = new FakeWorker();
    deferredResponder(fake, (request) => {
      if (request.op === 'parse') {
        return { id: request.id, ok: true, raw: JSON.stringify(summary) };
      }
      if (request.op === 'count') {
        return { id: request.id, ok: true, raw: '3' };
      }
      if (request.op === 'pick') {
        return {
          id: request.id,
          ok: true,
          raw: JSON.stringify({
            seed: 's',
            sample_count: 1,
            eligible_count: 1,
            watchlist: summary,
            results: [],
          }),
        };
      }
      return {
        id: request.id,
        ok: true,
        raw: JSON.stringify({
          threshold: 2,
          participant_count: 2,
          unique_film_count: 0,
          match_count: 0,
          participants: [],
          matches: [],
        }),
      };
    });
    const client = new WasmCoreClient('/project-shovel/', {
      thresholdBytes: 100,
      workerFactory: () => fake,
    });
    const bytes = new Uint8Array(120);

    await expect(
      client.parseWatchlist({ filename: 'watchlist.csv', bytes }),
    ).resolves.toEqual(summary);
    await expect(
      client.countEligible({ filename: 'watchlist.csv', bytes }, { year_from: 2000 }),
    ).resolves.toBe(3);
    await expect(
      client.pickRandom({ filename: 'watchlist.csv', bytes }, { sample_count: 2 }),
    ).resolves.toMatchObject({ sample_count: 1 });
    await expect(
      client.compareWatchlists(
        [
          { filename: 'a.csv', label: 'A', bytes: new Uint8Array(60) },
          { filename: 'b.csv', label: 'B', bytes: new Uint8Array(60) },
        ],
        { threshold: 2 },
      ),
    ).resolves.toMatchObject({ match_count: 0 });

    expect(fake.messages.map((message) => message.op)).toEqual([
      'parse',
      'count',
      'pick',
      'compare',
    ]);
    for (const message of fake.messages) {
      expect(message.wasmUrl).toMatch(/\/project-shovel\/wasm\/toolboxd_wasm\.js$/);
    }
    const countPayload = fake.messages[1].payload;
    expect(
      countPayload && 'optionsJson' in countPayload ? JSON.parse(countPayload.optionsJson) : {},
    ).toEqual({ filters: { year_from: 2000 } });
    const comparePayload = fake.messages[3].payload;
    expect(
      comparePayload && 'labels' in comparePayload ? comparePayload.labels : [],
    ).toEqual(['A', 'B']);
  });

  it('returns domain errors from the worker without retrying the direct path', async () => {
    const fake = new FakeWorker();
    deferredResponder(fake, (request) => ({
      id: request.id,
      ok: true,
      raw: '{"error":{"code":"EMPTY_WATCHLIST","message":"The file is empty."}}',
    }));
    let factoryCalls = 0;
    const client = new WasmCoreClient('/missing-wasm-base/', {
      thresholdBytes: 100,
      workerFactory: () => {
        factoryCalls += 1;
        return fake;
      },
    });
    await expect(
      client.parseWatchlist({ filename: 'watchlist.csv', bytes: new Uint8Array(120) }),
    ).rejects.toMatchObject({ code: 'EMPTY_WATCHLIST' });
    expect(factoryCalls).toBe(1);
    expect(fake.terminated).toBe(false);
  });

  it('falls back to the direct path once and remembers worker unavailability', async () => {
    const fake = new FakeWorker();
    deferredResponder(fake, (request) => ({
      id: request.id,
      ok: false,
      error: { code: 'WORKER_FAILURE', message: 'worker crashed' },
    }));
    let factoryCalls = 0;
    const client = new WasmCoreClient('/missing-wasm-base/', {
      thresholdBytes: 100,
      workerFactory: () => {
        factoryCalls += 1;
        return fake;
      },
    });
    await expect(
      client.parseWatchlist({ filename: 'watchlist.csv', bytes: new Uint8Array(120) }),
    ).rejects.toMatchObject({ code: 'WASM_UNAVAILABLE' });
    expect(factoryCalls).toBe(1);
    expect(fake.terminated).toBe(true);

    await expect(
      client.parseWatchlist({ filename: 'watchlist.csv', bytes: new Uint8Array(120) }),
    ).rejects.toMatchObject({ code: 'WASM_UNAVAILABLE' });
    expect(factoryCalls).toBe(1);
  });

  it('honors worker disable, pre-aborted signals, and dispose', async () => {
    let factoryCalls = 0;
    const disabled = new WasmCoreClient('/missing-wasm-base/', {
      thresholdBytes: 0,
      workerEnabled: false,
      workerFactory: () => {
        factoryCalls += 1;
        return new FakeWorker();
      },
    });
    await expect(
      disabled.parseWatchlist({ filename: 'watchlist.csv', bytes: new Uint8Array(120) }),
    ).rejects.toMatchObject({ code: 'WASM_UNAVAILABLE' });
    expect(factoryCalls).toBe(0);

    const controller = new AbortController();
    controller.abort();
    const fake = new FakeWorker();
    const aborting = new WasmCoreClient('/project-shovel/', {
      thresholdBytes: 0,
      workerFactory: () => fake,
    });
    await expect(
      aborting.parseWatchlist(
        { filename: 'watchlist.csv', bytes: new Uint8Array(1) },
        controller.signal,
      ),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(fake.messages).toHaveLength(0);

    const pendingFake = new FakeWorker();
    const disposing = new WasmCoreClient('/project-shovel/', {
      thresholdBytes: 0,
      workerFactory: () => pendingFake,
    });
    const pending = disposing.parseWatchlist({
      filename: 'watchlist.csv',
      bytes: new Uint8Array(1),
    });
    disposing.dispose();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(pendingFake.terminated).toBe(true);
  });

  it('uses a 512 KiB default worker threshold', () => {
    expect(WORKER_THRESHOLD_BYTES).toBe(512 * 1024);
  });

  it('routes candidate and metadata-aware count/pick operations with metadata bytes in the threshold', async () => {
    const fake = new FakeWorker();
    deferredResponder(fake, (request) => {
      if (request.op === 'candidates') {
        return {
          id: request.id,
          ok: true,
          raw: JSON.stringify({
            total_candidates: 1,
            max_candidates: 250,
            films: [{ key: 'boxd:aa01', title: 'First Light', year: 2001 }],
          }),
        };
      }
      if (request.op === 'count-metadata') {
        return { id: request.id, ok: true, raw: '3' };
      }
      if (request.op === 'pick-metadata') {
        return {
          id: request.id,
          ok: true,
          raw: JSON.stringify({
            seed: 's',
            sample_count: 1,
            eligible_count: 1,
            watchlist: summary,
            results: [],
          }),
        };
      }
      throw new Error(`unexpected op ${request.op}`);
    });
    let factoryCalls = 0;
    const client = new WasmCoreClient('/project-shovel/', {
      thresholdBytes: 100,
      workerFactory: () => {
        factoryCalls += 1;
        return fake;
      },
    });
    const metadata: Record<string, FilmMetadata> = {
      'boxd:aa01': {
        tmdb_id: 1,
        runtime_minutes: 100,
        genres: [{ id: 28, name: 'Action' }],
        director: 'Jane Director',
        tagline: 'A tagline.',
        overview: 'An overview.',
        poster_url: 'https://image.tmdb.org/t/p/w500/a.jpg',
        poster_thumb_url: 'https://image.tmdb.org/t/p/w342/a.jpg',
      },
    };

    await expect(
      client.listMetadataCandidates(
        { filename: 'watchlist.csv', bytes: new Uint8Array(120) },
        { year_from: 2000 },
      ),
    ).resolves.toMatchObject({ total_candidates: 1 });
    await expect(
      client.countEligible(
        { filename: 'watchlist.csv', bytes: new Uint8Array(60) },
        { runtime_from: 90 },
        undefined,
        metadata,
      ),
    ).resolves.toBe(3);
    await expect(
      client.pickRandom(
        { filename: 'watchlist.csv', bytes: new Uint8Array(60) },
        { sample_count: 1 },
        undefined,
        metadata,
      ),
    ).resolves.toMatchObject({ sample_count: 1 });

    expect(fake.messages.map((message) => message.op)).toEqual([
      'candidates',
      'count-metadata',
      'pick-metadata',
    ]);
    const candidatePayload = fake.messages[0].payload;
    expect(
      candidatePayload && 'optionsJson' in candidatePayload
        ? JSON.parse(candidatePayload.optionsJson)
        : {},
    ).toEqual({ filters: { year_from: 2000 } });
    for (const message of fake.messages.slice(1)) {
      const payload = message.payload;
      expect(payload && 'metadataJson' in payload).toBe(true);
      const metadataJson =
        payload && 'metadataJson' in payload ? payload.metadataJson : '';
      expect(metadataJson).toContain('"boxd:aa01"');
      expect(metadataJson).toContain('"runtime_minutes":100');
      expect(metadataJson).toContain('"overview":"An overview."');
    }
    expect(factoryCalls).toBe(1);

    const disabled = new WasmCoreClient('/missing-wasm-base/', { thresholdBytes: 100 });
    await expect(
      disabled.countEligible({ filename: 'watchlist.csv', bytes: new Uint8Array(40) }),
    ).rejects.toMatchObject({ code: 'WASM_UNAVAILABLE' });
  });

  it('keeps metadata-aware candidate, count, and pick calls on the direct path below threshold', async () => {
    const calls: Array<{ name: string; args: unknown[] }> = [];
    const mod = {
      default: async () => undefined,
      parse_watchlist: () => '{}',
      count_eligible: () => '0',
      pick_random: () => '{}',
      compare_watchlists: () => '{}',
      capabilities: () => '{}',
      list_metadata_candidates: (_bytes: Uint8Array, filename: string, optionsJson: string) => {
        calls.push({ name: 'candidates', args: [filename, optionsJson] });
        return JSON.stringify({
          total_candidates: 1,
          max_candidates: 250,
          films: [{ key: 'boxd:aa01', title: 'First Light', year: 2001 }],
        });
      },
      count_eligible_with_metadata: (
        _bytes: Uint8Array,
        filename: string,
        optionsJson: string,
        metadataJson: string,
      ) => {
        calls.push({ name: 'count-metadata', args: [filename, optionsJson, metadataJson] });
        return '1';
      },
      pick_random_with_metadata: (
        _bytes: Uint8Array,
        filename: string,
        optionsJson: string,
        metadataJson: string,
      ) => {
        calls.push({ name: 'pick-metadata', args: [filename, optionsJson, metadataJson] });
        return JSON.stringify({
          seed: 's',
          sample_count: 1,
          eligible_count: 1,
          watchlist: summary,
          results: [
            {
              title: 'First Light',
              year: 2001,
              letterboxd_uri: 'https://boxd.it/aa01',
              key: 'boxd:aa01',
            },
          ],
        });
      },
    } as unknown as WasmModule;
    let factoryCalls = 0;
    const client = new WasmCoreClient('/project-shovel/', {
      moduleLoader: async () => mod,
      workerFactory: () => {
        factoryCalls += 1;
        return new FakeWorker();
      },
    });
    const metadata: Record<string, FilmMetadata> = {
      'boxd:aa01': {
        tmdb_id: 1,
        runtime_minutes: 100,
        genres: [{ id: 28, name: 'Action' }],
        director: null,
        tagline: null,
        overview: null,
        poster_url: null,
        poster_thumb_url: null,
      },
    };
    const input = { filename: 'watchlist.csv', bytes: new Uint8Array(40) };
    await expect(client.listMetadataCandidates(input, { year_from: 2000 })).resolves.toMatchObject({
      total_candidates: 1,
    });
    await expect(
      client.countEligible(input, { runtime_from: 90 }, undefined, metadata),
    ).resolves.toBe(1);
    const picked = await client.pickRandom(
      input,
      { sample_count: 1, seed: 's' },
      undefined,
      metadata,
    );
    expect(picked.results[0].key).toBe('boxd:aa01');
    expect(factoryCalls).toBe(0);
    expect(calls.map((call) => call.name)).toEqual([
      'candidates',
      'count-metadata',
      'pick-metadata',
    ]);
    expect(JSON.parse(String(calls[0].args[1]))).toEqual({ filters: { year_from: 2000 } });
    expect(JSON.parse(String(calls[1].args[1]))).toEqual({ filters: { runtime_from: 90 } });
    expect(String(calls[1].args[2])).toContain('"boxd:aa01"');
    expect(JSON.parse(String(calls[2].args[1]))).toEqual({ sample_count: 1, seed: 's' });
    expect(String(calls[2].args[2])).toContain('"boxd:aa01"');
  });

  it('calls WASM TMDb helpers through the matcher with BigInt ids and decoded JSON', async () => {
    const calls: Array<{ name: string; args: unknown[] }> = [];
    const resolutionMetadata: FilmMetadata = {
      tmdb_id: 42,
      runtime_minutes: 100,
      genres: [{ id: 28, name: 'Action' }],
      director: 'Jane Director',
      tagline: 'A tagline.',
      overview: 'A resolution overview.',
      poster_url: 'https://image.tmdb.org/t/p/w500/a.jpg',
      poster_thumb_url: 'https://image.tmdb.org/t/p/w342/a.jpg',
    };
    const mod = {
      default: async () => undefined,
      parse_watchlist: () => '{}',
      count_eligible: () => '0',
      pick_random: () => '{}',
      list_metadata_candidates: () => '{}',
      count_eligible_with_metadata: () => '0',
      pick_random_with_metadata: () => '{}',
      compare_watchlists: () => '{}',
      capabilities: () => '{}',
      tmdb_prepare_lookup: (title: string, year?: number | null) => {
        calls.push({ name: 'prepare', args: [title, year] });
        return JSON.stringify({
          kind: 'search',
          url: `https://api.themoviedb.org/3/search/movie?query=${title}`,
        });
      },
      tmdb_resolve_search: (searchJson: string, title: string, year?: number | null) => {
        calls.push({ name: 'search', args: [searchJson, title, year] });
        return JSON.stringify({
          kind: 'details',
          tmdb_id: 42,
          details_url: 'https://api.themoviedb.org/3/movie/42?language=en-US&append_to_response=credits',
          expected_year: 2001,
        });
      },
      tmdb_resolve_details: (
        detailsJson: string,
        requestedId: bigint,
        title: string,
        expectedYear?: number | null,
      ) => {
        calls.push({ name: 'details', args: [detailsJson, requestedId, title, expectedYear] });
        return JSON.stringify({ status: 'matched', metadata: resolutionMetadata });
      },
    } as unknown as WasmModule;
    let loaderUrl = '';
    const client = new WasmCoreClient('/project-shovel/', {
      moduleLoader: async (url) => {
        loaderUrl = url;
        return mod;
      },
    });
    const matcher = client.tmdbMatcher;
    expect(matcher).toBeDefined();
    await expect(matcher.prepareLookup('First Light', null)).resolves.toMatchObject({
      kind: 'search',
    });
    await expect(matcher.resolveSearch('{}', 'First Light', 2001)).resolves.toMatchObject({
      kind: 'details',
      tmdb_id: 42,
    });
    await expect(matcher.resolveDetails('{}', 42, 'First Light', 2001)).resolves.toEqual({
      status: 'matched',
      metadata: resolutionMetadata,
    });
    expect(loaderUrl).toBe('/project-shovel/wasm/toolboxd_wasm.js');
    expect(calls).toEqual([
      { name: 'prepare', args: ['First Light', undefined] },
      { name: 'search', args: ['{}', 'First Light', 2001] },
      { name: 'details', args: ['{}', 42n, 'First Light', 2001] },
    ]);
  });

  it('maps matcher error envelopes to CoreError', async () => {
    const mod = {
      default: async () => undefined,
      parse_watchlist: () => '{}',
      count_eligible: () => '0',
      pick_random: () => '{}',
      list_metadata_candidates: () => '{}',
      count_eligible_with_metadata: () => '0',
      pick_random_with_metadata: () => '{}',
      compare_watchlists: () => '{}',
      capabilities: () => '{}',
      tmdb_prepare_lookup: () =>
        '{"error":{"code":"INVALID_OPTIONS","message":"bad input","details":[]}}',
      tmdb_resolve_search: () => 'not json',
      tmdb_resolve_details: () => 'not json',
    } as unknown as WasmModule;
    const client = new WasmCoreClient('/project-shovel/', {
      moduleLoader: async () => mod,
    });
    await expect(client.tmdbMatcher.prepareLookup('First Light', 2001)).rejects.toMatchObject({
      code: 'INVALID_OPTIONS',
      message: 'bad input',
    });
    await expect(client.tmdbMatcher.resolveSearch('{}', 'First Light', 2001)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
    await expect(client.tmdbMatcher.resolveDetails('{}', 1, 'First Light', 2001)).rejects.toMatchObject({
      code: 'INTERNAL_ERROR',
    });
  });
});
