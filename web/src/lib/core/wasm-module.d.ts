declare module '*/wasm/toolboxd_wasm.js' {
  export default function init(
    module_or_path?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module,
  ): Promise<unknown>;
  export function parse_watchlist(bytes: Uint8Array, filename: string): string;
  export function count_eligible(bytes: Uint8Array, filename: string, optionsJson: string): string;
  export function pick_random(bytes: Uint8Array, filename: string, optionsJson: string): string;
  export function compare_watchlists(
    files: unknown,
    labels: unknown,
    filenames: unknown,
    optionsJson: string,
  ): string;
  export function capabilities(): string;
}
