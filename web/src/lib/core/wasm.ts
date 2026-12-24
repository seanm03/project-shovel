import {
  CoreError,
  decodeCoreResponse,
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

interface WasmModule {
  default: (
    module_or_path?: RequestInfo | URL | Response | BufferSource | WebAssembly.Module,
  ) => Promise<unknown>;
  parse_watchlist(bytes: Uint8Array, filename: string): string;
  count_eligible(bytes: Uint8Array, filename: string, optionsJson: string): string;
  pick_random(bytes: Uint8Array, filename: string, optionsJson: string): string;
  compare_watchlists(
    files: unknown,
    labels: unknown,
    filenames: unknown,
    optionsJson: string,
  ): string;
  capabilities(): string;
}

export function resolveWasmModuleUrl(baseUrl: string): string {
  const normalized = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  return `${normalized}wasm/toolboxd_wasm.js`;
}

export class WasmCoreClient implements CoreClient {
  readonly runsLocally = true;
  private modulePromise: Promise<WasmModule> | null = null;
  private readonly baseUrl: string;

  constructor(baseUrl: string = import.meta.env.BASE_URL) {
    this.baseUrl = baseUrl;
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
          throw new CoreError(
            'WASM_UNAVAILABLE',
            'The browser core could not be loaded. Rebuild or deploy the site with the WASM bundle.',
          );
        }
      })();
    }
    return this.modulePromise;
  }

  async capabilities(): Promise<Capabilities> {
    const mod = await this.load();
    return decodeCoreResponse<Capabilities>(mod.capabilities());
  }

  async parseWatchlist(input: WatchlistFileInput): Promise<ParsedWatchlistSummary> {
    const mod = await this.load();
    return decodeCoreResponse<ParsedWatchlistSummary>(
      mod.parse_watchlist(input.bytes, input.filename),
    );
  }

  async countEligible(input: WatchlistFileInput, filters?: Filters): Promise<number> {
    const mod = await this.load();
    const options = filters ? { filters } : {};
    return decodeCoreResponse<number>(
      mod.count_eligible(input.bytes, input.filename, JSON.stringify(options)),
    );
  }

  async pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
  ): Promise<RandomPickerOutput> {
    const mod = await this.load();
    return decodeCoreResponse<RandomPickerOutput>(
      mod.pick_random(input.bytes, input.filename, JSON.stringify(options)),
    );
  }

  async compareWatchlists(
    participants: ParticipantFileInput[],
    options: GroupRequestOptions,
  ): Promise<GroupWatchlistOutput> {
    const mod = await this.load();
    const files = participants.map((participant) => participant.bytes);
    const labels = participants.map((participant) => participant.label);
    const filenames = participants.map((participant) => participant.filename);
    return decodeCoreResponse<GroupWatchlistOutput>(
      mod.compare_watchlists(files, labels, filenames, JSON.stringify(options)),
    );
  }
}
