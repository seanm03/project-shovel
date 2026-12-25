import { CoreError, decodeCoreResponse } from './client';
import type {
  WorkerOperation,
  WorkerPayload,
  WorkerRequest,
  WorkerResponse,
} from './worker-protocol';

export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<WorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export type WorkerFactory = () => WorkerLike;

export interface WorkerBridgeOptions {
  wasmUrl: string;
  workerFactory?: WorkerFactory;
  timeoutMs?: number;
}

interface PendingRequest {
  id: number;
  op: WorkerOperation;
  payload: WorkerPayload;
  state: 'queued' | 'sent';
  cancelled: boolean;
  resolve: (raw: string) => void;
  reject: (error: Error) => void;
  signal?: AbortSignal;
  abortListener?: () => void;
  timer?: ReturnType<typeof setTimeout>;
}

function defaultWorkerFactory(): WorkerLike {
  return new Worker(new URL('./wasm-worker.ts', import.meta.url), {
    type: 'module',
    name: 'project-shovel-core',
  }) as unknown as WorkerLike;
}

function cancelledError(): CoreError {
  return new CoreError('CANCELLED', 'The operation was cancelled.');
}

function infrastructureError(message = 'The background worker failed.'): CoreError {
  return new CoreError('WORKER_FAILURE', message);
}

export class WorkerBridge {
  private worker: WorkerLike | null = null;
  private readonly pending = new Map<number, PendingRequest>();
  private queue: PendingRequest[] = [];
  private inFlight: PendingRequest | null = null;
  private drainingId: number | null = null;
  private nextId = 1;
  private disposed = false;
  private unavailable = false;
  private readonly wasmUrl: string;
  private readonly workerFactory: WorkerFactory;
  private readonly timeoutMs: number;

  constructor(options: WorkerBridgeOptions) {
    this.wasmUrl = options.wasmUrl;
    this.workerFactory = options.workerFactory ?? defaultWorkerFactory;
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  get isUnavailable(): boolean {
    return this.unavailable || this.disposed;
  }

  request<T>(op: WorkerOperation, payload: WorkerPayload, signal?: AbortSignal): Promise<T> {
    if (this.disposed || this.unavailable) {
      return Promise.reject(infrastructureError('The background worker is unavailable.'));
    }
    if (signal?.aborted) {
      return Promise.reject(cancelledError());
    }
    return new Promise<T>((resolve, reject) => {
      const id = this.nextId;
      this.nextId += 1;
      const pending: PendingRequest = {
        id,
        op,
        payload,
        state: 'queued',
        cancelled: false,
        signal,
        resolve: (raw) => {
          try {
            resolve(decodeCoreResponse<T>(raw));
          } catch (error) {
            reject(error as Error);
          }
        },
        reject,
      };
      if (signal) {
        pending.abortListener = () => this.cancel(pending);
        signal.addEventListener('abort', pending.abortListener, { once: true });
      }
      this.pending.set(id, pending);
      this.queue.push(pending);
      this.pump();
    });
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    for (const pending of [...this.pending.values()]) {
      this.cleanup(pending);
      if (!pending.cancelled) {
        pending.reject(cancelledError());
      }
    }
    this.pending.clear();
    this.queue = [];
    this.inFlight = null;
    this.drainingId = null;
    this.terminateWorker();
  }

  private ensureWorker(): WorkerLike {
    if (this.worker) {
      return this.worker;
    }
    const worker = this.workerFactory();
    worker.onmessage = (event) => this.handleMessage(event.data);
    worker.onerror = () => this.failInfrastructure(infrastructureError());
    this.worker = worker;
    return worker;
  }

  private pump(): void {
    if (this.inFlight || this.drainingId !== null || this.disposed || this.unavailable) {
      return;
    }
    let next = this.queue.shift();
    while (next && next.cancelled) {
      next = this.queue.shift();
    }
    if (!next) {
      return;
    }
    let worker: WorkerLike;
    try {
      worker = this.ensureWorker();
    } catch {
      this.failInfrastructure(infrastructureError('The background worker could not be started.'), next);
      return;
    }
    this.inFlight = next;
    next.state = 'sent';
    try {
      worker.postMessage({
        id: next.id,
        op: next.op,
        wasmUrl: this.wasmUrl,
        payload: next.payload,
      });
    } catch {
      this.failInfrastructure(infrastructureError('The background worker could not accept the request.'), next);
      return;
    }
    next.timer = setTimeout(() => {
      this.failInfrastructure(infrastructureError('The background worker timed out.'), next);
    }, this.timeoutMs);
  }

  private handleMessage(response: WorkerResponse): void {
    if (this.drainingId !== null) {
      if (response.id === this.drainingId) {
        this.drainingId = null;
        this.pump();
      }
      return;
    }
    const pending = this.inFlight;
    if (!pending || pending.id !== response.id) {
      return;
    }
    this.cleanup(pending);
    this.inFlight = null;
    this.pending.delete(pending.id);
    if (pending.cancelled) {
      this.pump();
      return;
    }
    if (response.ok) {
      pending.resolve(response.raw);
      this.pump();
      return;
    }
    if (response.error.code === 'WASM_UNAVAILABLE' || response.error.code === 'WORKER_FAILURE') {
      this.failInfrastructure(infrastructureError(response.error.message), pending);
      return;
    }
    pending.reject(
      new CoreError(response.error.code, response.error.message, response.error.details ?? []),
    );
    this.pump();
  }

  private cancel(pending: PendingRequest): void {
    if (pending.cancelled) {
      return;
    }
    pending.cancelled = true;
    this.pending.delete(pending.id);
    if (this.inFlight === pending) {
      // Disarm the timeout immediately so a cancelled job cannot fail queued work.
      // The single worker still runs the cancelled synchronous call, so queued work
      // waits for the late response before posting and starting its own timer.
      this.inFlight = null;
      this.drainingId = pending.id;
      this.cleanup(pending);
      pending.reject(cancelledError());
      this.pump();
      return;
    }
    const index = this.queue.indexOf(pending);
    if (index >= 0) {
      this.queue.splice(index, 1);
    }
    this.cleanup(pending);
    this.pump();
    pending.reject(cancelledError());
  }

  private failInfrastructure(error: CoreError, trigger?: PendingRequest): void {
    this.unavailable = true;
    const failed = [...this.pending.values()];
    if (trigger && !failed.includes(trigger)) {
      failed.push(trigger);
    }
    this.pending.clear();
    this.queue = [];
    this.inFlight = null;
    this.drainingId = null;
    this.terminateWorker();
    for (const pending of failed) {
      this.cleanup(pending);
      if (!pending.cancelled) {
        pending.reject(error);
      }
    }
  }

  private cleanup(pending: PendingRequest): void {
    if (pending.timer !== undefined) {
      clearTimeout(pending.timer);
      pending.timer = undefined;
    }
    if (pending.signal && pending.abortListener) {
      pending.signal.removeEventListener('abort', pending.abortListener);
      pending.abortListener = undefined;
    }
  }

  private terminateWorker(): void {
    if (this.worker) {
      const worker = this.worker;
      this.worker = null;
      worker.onmessage = null;
      worker.onerror = null;
      try {
        worker.terminate();
      } catch {
        // Ignore termination failures; the worker is already unusable.
      }
    }
  }
}
