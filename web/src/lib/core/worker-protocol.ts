export interface WasmModule {
  default: (
    module_or_path?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module,
  ) => Promise<unknown>;
  parse_watchlist(bytes: Uint8Array, filename: string): string;
  count_eligible(bytes: Uint8Array, filename: string, optionsJson: string): string;
  pick_random(bytes: Uint8Array, filename: string, optionsJson: string): string;
  list_metadata_candidates(bytes: Uint8Array, filename: string, optionsJson: string): string;
  count_eligible_with_metadata(
    bytes: Uint8Array,
    filename: string,
    optionsJson: string,
    metadataJson: string,
  ): string;
  pick_random_with_metadata(
    bytes: Uint8Array,
    filename: string,
    optionsJson: string,
    metadataJson: string,
  ): string;
  compare_watchlists(
    files: unknown,
    labels: unknown,
    filenames: unknown,
    optionsJson: string,
  ): string;
  capabilities(): string;
  tmdb_prepare_lookup(title: string, year?: number | null): string;
  tmdb_resolve_search(searchJson: string, title: string, year?: number | null): string;
  tmdb_resolve_details(
    detailsJson: string,
    requestedId: bigint,
    title: string,
    expectedYear?: number | null,
  ): string;
}

export type WorkerOperation =
  | 'parse'
  | 'count'
  | 'pick'
  | 'candidates'
  | 'count-metadata'
  | 'pick-metadata'
  | 'compare'
  | 'capabilities';

export interface ParseWorkerPayload {
  filename: string;
  bytes: Uint8Array;
}

export interface CountWorkerPayload {
  filename: string;
  bytes: Uint8Array;
  optionsJson: string;
}

export interface PickWorkerPayload {
  filename: string;
  bytes: Uint8Array;
  optionsJson: string;
}

export interface CandidateListWorkerPayload {
  filename: string;
  bytes: Uint8Array;
  optionsJson: string;
}

export interface MetadataCountWorkerPayload {
  filename: string;
  bytes: Uint8Array;
  optionsJson: string;
  metadataJson: string;
}

export interface MetadataPickWorkerPayload {
  filename: string;
  bytes: Uint8Array;
  optionsJson: string;
  metadataJson: string;
}

export interface CompareWorkerPayload {
  files: Uint8Array[];
  labels: string[];
  filenames: string[];
  optionsJson: string;
}

export type WorkerPayload =
  | ParseWorkerPayload
  | CountWorkerPayload
  | PickWorkerPayload
  | CandidateListWorkerPayload
  | MetadataCountWorkerPayload
  | MetadataPickWorkerPayload
  | CompareWorkerPayload
  | Record<string, never>;

export interface WorkerRequest {
  id: number;
  op: WorkerOperation;
  wasmUrl: string;
  payload: WorkerPayload;
}

export interface WorkerErrorPayload {
  code: string;
  message: string;
  details?: string[];
}

export interface WorkerSuccessResponse {
  id: number;
  ok: true;
  raw: string;
}

export interface WorkerFailureResponse {
  id: number;
  ok: false;
  error: WorkerErrorPayload;
}

export type WorkerResponse = WorkerSuccessResponse | WorkerFailureResponse;

export const WASM_UNAVAILABLE_MESSAGE =
  'The browser core could not be loaded. Rebuild or deploy the site with the WASM bundle.';
