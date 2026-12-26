import type { CoreClient } from './client';
import { FakeCoreClient } from './fake';
import { HttpCoreClient } from './http';
import { WasmCoreClient } from './wasm';

export function createCoreClient(): CoreClient {
  let mode = (import.meta.env.VITE_CORE_MODE ?? 'wasm').toLowerCase();
  if (mode === 'fake') {
    // Test-only seam for E2E metadata flows: fake builds may opt into the
    // same-origin HTTP client so Playwright route mocks cover the real client.
    const override = (globalThis as { __SHOVEL_TEST_CORE_MODE__?: unknown })
      .__SHOVEL_TEST_CORE_MODE__;
    if (override === 'http') {
      mode = 'http';
    }
  }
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
export type {
  FakeCoreClientOptions,
  FakeMetadataConfig,
  FakeMetadataEntry,
} from './fake';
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
