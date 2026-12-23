import type { CoreClient } from './client';
import { FakeCoreClient } from './fake';
import { WasmCoreClient } from './wasm';

export function createCoreClient(): CoreClient {
  const mode = (import.meta.env.VITE_CORE_MODE ?? 'wasm').toLowerCase();
  if (mode === 'fake') {
    return new FakeCoreClient();
  }
  return new WasmCoreClient();
}

export * from './client';
export * from './uri';
export { FakeCoreClient } from './fake';
export { resolveWasmModuleUrl, WasmCoreClient } from './wasm';
