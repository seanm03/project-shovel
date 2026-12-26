declare module '*/wasm/toolboxd_wasm.js' {
  export default function init(
    module_or_path?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module,
  ): Promise<unknown>;
  export function parse_watchlist(bytes: Uint8Array, filename: string): string;
  export function count_eligible(bytes: Uint8Array, filename: string, optionsJson: string): string;
  export function pick_random(bytes: Uint8Array, filename: string, optionsJson: string): string;
  export function list_metadata_candidates(
    bytes: Uint8Array,
    filename: string,
    optionsJson: string,
  ): string;
  export function count_eligible_with_metadata(
    bytes: Uint8Array,
    filename: string,
    optionsJson: string,
    metadataJson: string,
  ): string;
  export function pick_random_with_metadata(
    bytes: Uint8Array,
    filename: string,
    optionsJson: string,
    metadataJson: string,
  ): string;
  export function compare_watchlists(
    files: unknown,
    labels: unknown,
    filenames: unknown,
    optionsJson: string,
  ): string;
  export function capabilities(): string;
  export function tmdb_prepare_lookup(title: string, year?: number | null): string;
  export function tmdb_resolve_search(
    searchJson: string,
    title: string,
    year?: number | null,
  ): string;
  export function tmdb_resolve_details(
    detailsJson: string,
    requestedId: bigint,
    title: string,
    expectedYear?: number | null,
  ): string;
}
