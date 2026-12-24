import {
  CoreError,
  decodeCoreResponse,
  throwIfAborted,
  type Capabilities,
  type CoreClient,
  type Filters,
  type GroupRequestOptions,
  type GroupWatchlistOutput,
  type ParsedWatchlistSummary,
  type ParticipantFileInput,
  type RandomPickerOutput,
  type RandomRequestOptions,
  type WatchlistFileInput,
} from './client';
import { WorkerBridge, type WorkerFactory } from './worker-bridge';
import { WASM_UNAVAILABLE_MESSAGE, type WasmModule } from './worker-protocol';

export const WORKER_THRESHOLD_BYTES = 512 * 1024;

export interface WasmCoreClientOptions {
  workerFactory?: WorkerFactory;
  thresholdBytes?: number;
  workerEnabled?: boolean;
  workerTimeoutMs?: number;
}

export function resolveWasmModuleUrl(baseUrl: string): string {
  const normalized = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${normalized}wasm/toolboxd_wasm.js`;
}

export function resolveWasmWorkerUrl(
  baseUrl: string,
  locationHref: string = globalThis.location?.href ?? '',
): string {
  const path = resolveWasmModuleUrl(baseUrl);
  if (!locationHref) {
    return path;
  }
  try {
    return new URL(path, locationHref).href;
  } catch {
    return path;
  }
}

function envThreshold(): number {
  const parsed = Number(import.meta.env.VITE_WORKER_THRESHOLD_BYTES);
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : WORKER_THRESHOLD_BYTES;
}

export class WasmCoreClient implements CoreClient {
  readonly runsLocally = true;
  private modulePromise: Promise<WasmModule> | null = null;
  private bridge: WorkerBridge | null = null;
  private disposed = false;
  private workerUnavailable = false;
  private readonly baseUrl: string;
  private readonly workerFactory: WorkerFactory | undefined;
  private readonly thresholdBytes: number;
  private readonly workerEnabled: boolean;
  private readonly workerTimeoutMs: number | undefined;

  constructor(baseUrl: string = import.meta.env.BASE_URL, options: WasmCoreClientOptions = {}) {
    this.baseUrl = baseUrl;
    this.workerFactory = options.workerFactory;
    this.thresholdBytes = options.thresholdBytes ?? envThreshold();
    this.workerEnabled =
      options.workerEnabled ?? (import.meta.env.VITE_CORE_WORKER ?? '').toLowerCase() !== 'off';
    this.workerTimeoutMs = options.workerTimeoutMs;
  }

  private async load(): Promise<WasmModule> {
    if (!this.modulePromise) {
      this.modulePromise = (async () => {
        const url = resolveWasmModuleUrl(this.baseUrl);
        try {
          const mod = (await import(/* @vite-ignore */ url)) as WasmModule;
          await mod.default();
          return mod;
        } catch {
          throw new CoreError('WASM_UNAVAILABLE', WASM_UNAVAILABLE_MESSAGE);
        }
      })();
    }
    return this.modulePromise;
  }

  private getBridge(totalBytes: number): WorkerBridge | null {
    if (
      this.disposed ||
      !this.workerEnabled ||
      this.workerUnavailable ||
      totalBytes < this.thresholdBytes
    ) {
      return null;
    }
    if (!this.workerFactory && typeof Worker === 'undefined') {
      return null;
    }
    if (!this.bridge) {
      this.bridge = new WorkerBridge({
        wasmUrl: resolveWasmWorkerUrl(this.baseUrl),
        workerFactory: this.workerFactory,
        timeoutMs: this.workerTimeoutMs,
      });
    }
    return this.bridge;
  }

  private shouldFallback(error: unknown): boolean {
    if (error instanceof CoreError && error.code === 'WORKER_FAILURE') {
      this.workerUnavailable = true;
      this.bridge?.dispose();
      this.bridge = null;
      return true;
    }
    return false;
  }

  dispose(): void {
    this.disposed = true;
    this.bridge?.dispose();
    this.bridge = null;
  }

  async capabilities(): Promise<Capabilities> {
    const mod = await this.load();
    return decodeCoreResponse<Capabilities>(mod.capabilities());
  }

  async parseWatchlist(
    input: WatchlistFileInput,
    signal?: AbortSignal,
  ): Promise<ParsedWatchlistSummary> {
    throwIfAborted(signal);
    const bridge = this.getBridge(input.bytes.byteLength);
    if (bridge) {
      try {
        return await bridge.request<ParsedWatchlistSummary>(
          'parse',
          { filename: input.filename, bytes: input.bytes },
          signal,
        );
      } catch (error) {
        if (!this.shouldFallback(error)) {
          throw error;
        }
      }
    }
    throwIfAborted(signal);
    const mod = await this.load();
    throwIfAborted(signal);
    return decodeCoreResponse<ParsedWatchlistSummary>(
      mod.parse_watchlist(input.bytes, input.filename),
    );
  }

  async countEligible(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
  ): Promise<number> {
    throwIfAborted(signal);
    const optionsJson = JSON.stringify(filters ? { filters } : {});
    const bridge = this.getBridge(input.bytes.byteLength);
    if (bridge) {
      try {
        return await bridge.request<number>(
          'count',
          { filename: input.filename, bytes: input.bytes, optionsJson },
          signal,
        );
      } catch (error) {
        if (!this.shouldFallback(error)) {
          throw error;
        }
      }
    }
    throwIfAborted(signal);
    const mod = await this.load();
    throwIfAborted(signal);
    return decodeCoreResponse<number>(
      mod.count_eligible(input.bytes, input.filename, optionsJson),
    );
  }

  async pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
    signal?: AbortSignal,
  ): Promise<RandomPickerOutput> {
    throwIfAborted(signal);
    const optionsJson = JSON.stringify(options);
    const bridge = this.getBridge(input.bytes.byteLength);
    if (bridge) {
      try {
        return await bridge.request<RandomPickerOutput>(
          'pick',
          { filename: input.filename, bytes: input.bytes, optionsJson },
          signal,
        );
      } catch (error) {
        if (!this.shouldFallback(error)) {
          throw error;
        }
      }
    }
    throwIfAborted(signal);
    const mod = await this.load();
    throwIfAborted(signal);
    return decodeCoreResponse<RandomPickerOutput>(
      mod.pick_random(input.bytes, input.filename, optionsJson),
    );
  }

  async compareWatchlists(
    participants: ParticipantFileInput[],
    options: GroupRequestOptions,
    signal?: AbortSignal,
  ): Promise<GroupWatchlistOutput> {
    throwIfAborted(signal);
    const totalBytes = participants.reduce((sum, participant) => sum + participant.bytes.byteLength, 0);
    const bridge = this.getBridge(totalBytes);
    const files = participants.map((participant) => participant.bytes);
    const labels = participants.map((participant) => participant.label);
    const filenames = participants.map((participant) => participant.filename);
    const optionsJson = JSON.stringify(options);
    if (bridge) {
      try {
        return await bridge.request<GroupWatchlistOutput>(
          'compare',
          { files, labels, filenames, optionsJson },
          signal,
        );
      } catch (error) {
        if (!this.shouldFallback(error)) {
          throw error;
        }
      }
    }
    throwIfAborted(signal);
    const mod = await this.load();
    throwIfAborted(signal);
    return decodeCoreResponse<GroupWatchlistOutput>(
      mod.compare_watchlists(files, labels, filenames, optionsJson),
    );
  }
}
