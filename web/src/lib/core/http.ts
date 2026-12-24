import {
  CoreError,
  decodeCoreResponse,
  throwIfAborted,
  type Capabilities,
  type CoreClient,
  type ErrorEnvelope,
  type Filters,
  type GroupRequestOptions,
  type GroupWatchlistOutput,
  type ParsedWatchlistSummary,
  type ParticipantFileInput,
  type RandomPickerOutput,
  type RandomRequestOptions,
  type WatchlistFileInput,
} from './client';

export function resolveDefaultApiBaseUrl(): string {
  return (import.meta.env.VITE_API_BASE_URL ?? '').trim();
}

export function resolveApiUrl(baseUrl: string, path: string): string {
  const trimmedBase = baseUrl.trim().replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${trimmedBase}${normalizedPath}`;
}

function toFile(bytes: Uint8Array, filename: string): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], filename, { type: 'text/csv' });
}

export class HttpCoreClient implements CoreClient {
  readonly runsLocally = false;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;

  constructor(
    baseUrl: string = resolveDefaultApiBaseUrl(),
    fetchImpl: typeof fetch = fetch,
  ) {
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl;
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<T> {
    throwIfAborted(signal);
    const url = resolveApiUrl(this.baseUrl, path);
    const requestInit: RequestInit = {
      credentials: 'omit',
      cache: 'no-store',
      mode: 'cors',
      ...init,
      ...(signal ? { signal } : {}),
    };
    let response: Response;
    try {
      // ui-guard-allow: opt-in HTTP mode only
      response = await this.fetchImpl(url, requestInit);
    } catch (error) {
      if (
        (error instanceof DOMException && error.name === 'AbortError') ||
        (error as { name?: string } | null)?.name === 'AbortError' ||
        signal?.aborted
      ) {
        throw new CoreError('CANCELLED', 'The operation was cancelled.');
      }
      throw new CoreError('API_UNAVAILABLE', 'The API could not be reached.');
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      throw new CoreError('API_UNAVAILABLE', 'The API could not be reached.');
    }
    let parsed: (T & ErrorEnvelope) | null = null;
    try {
      parsed = JSON.parse(text) as T & ErrorEnvelope;
    } catch {
      parsed = null;
    }
    if (parsed && parsed.error) {
      return decodeCoreResponse<T>(text);
    }
    if (!response.ok || parsed === null) {
      throw new CoreError('INTERNAL_ERROR', 'The API returned an error.');
    }
    return parsed as T;
  }

  private postForm<T>(path: string, form: FormData, signal?: AbortSignal): Promise<T> {
    return this.request<T>(path, { method: 'POST', body: form }, signal);
  }

  async capabilities(): Promise<Capabilities> {
    return this.request<Capabilities>('/api/v1/capabilities', { method: 'GET' });
  }

  async parseWatchlist(
    input: WatchlistFileInput,
    signal?: AbortSignal,
  ): Promise<ParsedWatchlistSummary> {
    throwIfAborted(signal);
    const form = new FormData();
    form.append('watchlist', toFile(input.bytes, input.filename));
    return this.postForm<ParsedWatchlistSummary>('/api/v1/watchlist/parse', form, signal);
  }

  async countEligible(
    input: WatchlistFileInput,
    filters?: Filters,
    signal?: AbortSignal,
  ): Promise<number> {
    throwIfAborted(signal);
    const form = new FormData();
    form.append('watchlist', toFile(input.bytes, input.filename));
    if (filters !== undefined) {
      form.append('options', JSON.stringify({ filters }));
    }
    return this.postForm<number>('/api/v1/watchlist/count-eligible', form, signal);
  }

  async pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
    signal?: AbortSignal,
  ): Promise<RandomPickerOutput> {
    throwIfAborted(signal);
    const form = new FormData();
    form.append('watchlist', toFile(input.bytes, input.filename));
    form.append('options', JSON.stringify(options));
    return this.postForm<RandomPickerOutput>('/api/v1/random-picker', form, signal);
  }

  async compareWatchlists(
    participants: ParticipantFileInput[],
    options: GroupRequestOptions,
    signal?: AbortSignal,
  ): Promise<GroupWatchlistOutput> {
    throwIfAborted(signal);
    const form = new FormData();
    for (const participant of participants) {
      form.append('watchlist', toFile(participant.bytes, participant.filename));
      form.append('label', participant.label);
    }
    form.append('options', JSON.stringify(options));
    return this.postForm<GroupWatchlistOutput>('/api/v1/group-watchlist', form, signal);
  }
}
