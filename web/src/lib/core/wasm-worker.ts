/// <reference lib="webworker" />
import {
  WASM_UNAVAILABLE_MESSAGE,
  type CandidateListWorkerPayload,
  type CompareWorkerPayload,
  type CountWorkerPayload,
  type MetadataCountWorkerPayload,
  type MetadataPickWorkerPayload,
  type ParseWorkerPayload,
  type PickWorkerPayload,
  type WasmModule,
  type WorkerRequest,
  type WorkerResponse,
} from './worker-protocol';

let loadedUrl = '';
let modulePromise: Promise<WasmModule> | null = null;

function loadModule(url: string): Promise<WasmModule> {
  if (!modulePromise || loadedUrl !== url) {
    loadedUrl = url;
    modulePromise = (async () => {
      const mod = (await import(/* @vite-ignore */ url)) as WasmModule;
      await mod.default();
      return mod;
    })();
  }
  return modulePromise;
}

async function execute(request: WorkerRequest): Promise<string> {
  const mod = await loadModule(request.wasmUrl);
  switch (request.op) {
    case 'parse': {
      const payload = request.payload as ParseWorkerPayload;
      return mod.parse_watchlist(payload.bytes, payload.filename);
    }
    case 'count': {
      const payload = request.payload as CountWorkerPayload;
      return mod.count_eligible(payload.bytes, payload.filename, payload.optionsJson);
    }
    case 'pick': {
      const payload = request.payload as PickWorkerPayload;
      return mod.pick_random(payload.bytes, payload.filename, payload.optionsJson);
    }
    case 'candidates': {
      const payload = request.payload as CandidateListWorkerPayload;
      return mod.list_metadata_candidates(payload.bytes, payload.filename, payload.optionsJson);
    }
    case 'count-metadata': {
      const payload = request.payload as MetadataCountWorkerPayload;
      return mod.count_eligible_with_metadata(
        payload.bytes,
        payload.filename,
        payload.optionsJson,
        payload.metadataJson,
      );
    }
    case 'pick-metadata': {
      const payload = request.payload as MetadataPickWorkerPayload;
      return mod.pick_random_with_metadata(
        payload.bytes,
        payload.filename,
        payload.optionsJson,
        payload.metadataJson,
      );
    }
    case 'compare': {
      const payload = request.payload as CompareWorkerPayload;
      return mod.compare_watchlists(
        payload.files,
        payload.labels,
        payload.filenames,
        payload.optionsJson,
      );
    }
    case 'capabilities':
      return mod.capabilities();
    default:
      throw new Error('Unsupported worker operation.');
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const request = event.data;
  let response: WorkerResponse;
  try {
    const raw = await execute(request);
    response = { id: request.id, ok: true, raw };
  } catch {
    response = {
      id: request.id,
      ok: false,
      error: { code: 'WASM_UNAVAILABLE', message: WASM_UNAVAILABLE_MESSAGE },
    };
  }
  self.postMessage(response);
};
