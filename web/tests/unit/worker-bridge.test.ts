import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoreError } from '../../src/lib/core/client';
import { WorkerBridge, type WorkerLike } from '../../src/lib/core/worker-bridge';
import type { WorkerRequest, WorkerResponse } from '../../src/lib/core/worker-protocol';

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

  fail(): void {
    this.onerror?.({} as ErrorEvent);
  }
}

const wasmUrl = 'https://example.test/project-shovel/wasm/toolboxd_wasm.js';

function createBridge(fake: FakeWorker, timeoutMs = 60_000) {
  return new WorkerBridge({
    wasmUrl,
    workerFactory: () => fake,
    timeoutMs,
  });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('WorkerBridge', () => {
  it('posts correlated requests with the base-path wasm URL and resolves decoded JSON', async () => {
    const fake = new FakeWorker();
    const bridge = createBridge(fake);
    const bytes = new Uint8Array([1, 2, 3]);
    const first = bridge.request<{ value: number }>('parse', { filename: 'a.csv', bytes });
    const second = bridge.request<{ value: number }>('capabilities', {});

    expect(fake.messages).toHaveLength(1);
    expect(fake.messages[0]).toMatchObject({ id: 1, op: 'parse', wasmUrl });
    expect(fake.messages[0].payload).toEqual({ filename: 'a.csv', bytes });

    fake.respond({ id: 1, ok: true, raw: '{"value":1}' });
    await expect(first).resolves.toEqual({ value: 1 });
    expect(fake.messages).toHaveLength(2);
    expect(fake.messages[1]).toMatchObject({ id: 2, op: 'capabilities' });

    fake.respond({ id: 2, ok: true, raw: '{"value":2}' });
    await expect(second).resolves.toEqual({ value: 2 });
  });

  it('propagates core error envelopes without marking the worker unavailable', async () => {
    const fake = new FakeWorker();
    const bridge = createBridge(fake);
    const failed = bridge.request('parse', { filename: 'a.csv', bytes: new Uint8Array() });
    fake.respond({
      id: 1,
      ok: true,
      raw: '{"error":{"code":"EMPTY_WATCHLIST","message":"The file is empty.","details":["d"]}}',
    });
    await expect(failed).rejects.toMatchObject({
      name: 'CoreError',
      code: 'EMPTY_WATCHLIST',
      message: 'The file is empty.',
      details: ['d'],
    });
    expect(fake.terminated).toBe(false);
    expect(bridge.isUnavailable).toBe(false);

    const next = bridge.request<{ ok: boolean }>('capabilities', {});
    expect(fake.messages).toHaveLength(2);
    fake.respond({ id: 2, ok: true, raw: '{"ok":true}' });
    await expect(next).resolves.toEqual({ ok: true });
  });

  it('fails all pending work and terminates on worker infrastructure responses', async () => {
    const fake = new FakeWorker();
    const bridge = createBridge(fake);
    const first = bridge.request('parse', { filename: 'a.csv', bytes: new Uint8Array() });
    const second = bridge.request('capabilities', {});
    fake.respond({
      id: 1,
      ok: false,
      error: { code: 'WASM_UNAVAILABLE', message: 'no wasm' },
    });
    await expect(first).rejects.toMatchObject({ code: 'WORKER_FAILURE' });
    await expect(second).rejects.toMatchObject({ code: 'WORKER_FAILURE' });
    expect(fake.terminated).toBe(true);
    expect(bridge.isUnavailable).toBe(true);
    await expect(
      bridge.request('capabilities', {}),
    ).rejects.toMatchObject({ code: 'WORKER_FAILURE' });
  });

  it('maps worker error events and constructor failures to WORKER_FAILURE', async () => {
    const fake = new FakeWorker();
    const bridge = createBridge(fake);
    const pending = bridge.request('capabilities', {});
    fake.fail();
    await expect(pending).rejects.toBeInstanceOf(CoreError);
    await expect(pending).rejects.toMatchObject({ code: 'WORKER_FAILURE' });
    expect(fake.terminated).toBe(true);

    const broken = new WorkerBridge({
      wasmUrl,
      workerFactory: () => {
        throw new Error('blocked');
      },
    });
    await expect(broken.request('capabilities', {})).rejects.toMatchObject({
      code: 'WORKER_FAILURE',
    });
  });

  it('times out hung work, terminates the worker, and rejects with WORKER_FAILURE', async () => {
    vi.useFakeTimers();
    const fake = new FakeWorker();
    const bridge = createBridge(fake, 1000);
    const pending = bridge.request('parse', { filename: 'a.csv', bytes: new Uint8Array() });
    const assertion = expect(pending).rejects.toMatchObject({ code: 'WORKER_FAILURE' });
    await vi.advanceTimersByTimeAsync(1000);
    await assertion;
    expect(fake.terminated).toBe(true);
    expect(bridge.isUnavailable).toBe(true);
  });

  it('skips queued work when aborted and ignores in-flight results after abort', async () => {
    const fake = new FakeWorker();
    const bridge = createBridge(fake);
    const controller = new AbortController();
    const first = bridge.request('parse', { filename: 'a.csv', bytes: new Uint8Array() });
    const queued = bridge.request(
      'parse',
      { filename: 'b.csv', bytes: new Uint8Array() },
      controller.signal,
    );
    expect(fake.messages).toHaveLength(1);

    controller.abort();
    await expect(queued).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(fake.messages).toHaveLength(1);

    fake.respond({ id: 1, ok: true, raw: '{}' });
    await expect(first).resolves.toEqual({});

    const inFlightController = new AbortController();
    const inFlight = bridge.request(
      'parse',
      { filename: 'c.csv', bytes: new Uint8Array() },
      inFlightController.signal,
    );
    const after = bridge.request<{ ok: boolean }>('capabilities', {});
    expect(fake.messages).toHaveLength(2);
    inFlightController.abort();
    await expect(inFlight).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(fake.messages).toHaveLength(2);
    expect(fake.messages[1].id).toBe(3);
    fake.respond({ id: 3, ok: true, raw: '{"ignored":true}' });
    expect(fake.messages).toHaveLength(3);
    expect(fake.messages[2].id).toBe(4);
    fake.respond({ id: 4, ok: true, raw: '{"ok":true}' });
    await expect(after).resolves.toEqual({ ok: true });
  });

  it('disarms the cancelled timeout and drains the worker before starting the next job', async () => {
    vi.useFakeTimers();
    const fake = new FakeWorker();
    const bridge = createBridge(fake, 1000);
    const controller = new AbortController();
    const first = bridge.request('parse', { filename: 'a.csv', bytes: new Uint8Array() }, controller.signal);
    const next = bridge.request<{ ok: boolean }>('capabilities', {});
    expect(fake.messages).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await expect(first).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(fake.messages).toHaveLength(1);

    // The cancelled job's original timer would have fired at this point, and the
    // queued job must not start its own timer while the worker is still draining.
    await vi.advanceTimersByTimeAsync(700);
    expect(fake.messages).toHaveLength(1);
    expect(fake.terminated).toBe(false);
    expect(bridge.isUnavailable).toBe(false);

    // A late infrastructure error for the cancelled id releases the drain without
    // failing queued work; the queued job posts and starts its timer now.
    fake.respond({ id: 1, ok: false, error: { code: 'WASM_UNAVAILABLE', message: 'late' } });
    expect(fake.messages).toHaveLength(2);
    expect(fake.messages[1].id).toBe(2);
    expect(fake.terminated).toBe(false);
    expect(bridge.isUnavailable).toBe(false);

    const assertion = expect(next).resolves.toEqual({ ok: true });
    fake.respond({ id: 2, ok: true, raw: '{"ok":true}' });
    await assertion;
  });

  it('rejects pre-aborted signals without posting and cancels everything on dispose', async () => {
    const fake = new FakeWorker();
    const bridge = createBridge(fake);
    const aborted = new AbortController();
    aborted.abort();
    await expect(
      bridge.request('capabilities', {}, aborted.signal),
    ).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(fake.messages).toHaveLength(0);

    const pending = bridge.request('capabilities', {});
    bridge.dispose();
    await expect(pending).rejects.toMatchObject({ code: 'CANCELLED' });
    expect(fake.terminated).toBe(true);
    await expect(bridge.request('capabilities', {})).rejects.toMatchObject({
      code: 'WORKER_FAILURE',
    });
  });
});
