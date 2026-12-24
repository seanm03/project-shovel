import type { CoreClient } from './client';
import { FakeCoreClient } from './fake';
import { HttpCoreClient } from './http';
import { WasmCoreClient } from './wasm';

export function createCoreClient(): CoreClient {
  const mode = (import.meta.env.VITE_CORE_MODE ?? 'wasm').toLowerCase();
  if (mode === 'fake') {
    return new FakeCoreClient();
  }
  if (mode === 'http') {
    return new HttpCoreClient();
  }
  return new WasmCoreClient();
}

export * from './client';
export * from './uri';
export { FakeCoreClient } from './fake';
export {
  HttpCoreClient,
  resolveApiUrl,
  resolveDefaultApiBaseUrl,
} from './http';
export {
  resolveWasmModuleUrl,
  resolveWasmWorkerUrl,
  WasmCoreClient,
  WORKER_THRESHOLD_BYTES,
} from './wasm';
export type { WasmCoreClientOptions } from './wasm';
