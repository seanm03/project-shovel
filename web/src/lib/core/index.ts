import { isMetadataFeatureEnabled } from '../metadata/availability';
import type { Capabilities, CoreClient, MetadataCapabilities } from './client';
import { FakeCoreClient } from './fake';
import { HttpCoreClient } from './http';
import { byokMetadataCapabilities } from './tmdb-byok';
import { WasmCoreClient } from './wasm';

export type MetadataRuntimeMode = 'byok' | 'server' | 'none';

export interface MetadataRuntime {
  mode: MetadataRuntimeMode;
  capabilities: MetadataCapabilities | undefined;
}

export function createMetadataRuntime(
  client: CoreClient,
  capabilities?: Capabilities,
): MetadataRuntime {
  if (!isMetadataFeatureEnabled()) {
    return { mode: 'none', capabilities: undefined };
  }
  if (!client.runsLocally && client.enrichMetadata && capabilities?.metadata?.enabled === true) {
    return { mode: 'server', capabilities: capabilities.metadata };
  }
  if (client.runsLocally && client.listMetadataCandidates && client.tmdbMatcher) {
    return { mode: 'byok', capabilities: byokMetadataCapabilities(false) };
  }
  return { mode: 'none', capabilities: undefined };
}

export function createCoreClient(): CoreClient {
  const configured = import.meta.env.VITE_CORE_MODE ?? 'wasm';
  // This branch is compiled out of production WASM/HTTP builds.
  if (configured === 'fake') {
    const override = (globalThis as { __SHOVEL_TEST_CORE_MODE__?: unknown })
      .__SHOVEL_TEST_CORE_MODE__;
    return override === 'http' ? new HttpCoreClient() : new FakeCoreClient();
  }
  if (configured.toLowerCase() === 'http') {
    return new HttpCoreClient();
  }
  return new WasmCoreClient();
}

export * from './browser-storage';
export * from './client';
export * from './tmdb-byok';
export * from './tmdb-request-meter';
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
