import { describe, expect, it } from 'vitest';
import { CoreError, WasmCoreClient, WORKER_THRESHOLD_BYTES } from '../../src/lib/core';
import type { WorkerLike } from '../../src/lib/core/worker-bridge';
import type { WorkerRequest, WorkerResponse } from '../../src/lib/core/worker-protocol';
import type { ParsedWatchlistSummary } from '../../src/lib/core/client';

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
});
