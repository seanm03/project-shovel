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
  type MetadataCandidate,
  type MetadataEnrichItemsRequest,
  type MetadataEnrichRequest,
  type MetadataEnrichResponse,
  type MetadataMap,
  type ParsedWatchlistSummary,
  type ParticipantFileInput,
  type RandomPickerOutput,
  type RandomRequestOptions,
  type WatchlistFileInput,
} from './client';
import { serializeMetadataMap } from './metadata-json';
import { parseRetryAfterHeader } from './tmdb-request-meter';

export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

export function resolveDefaultApiBaseUrl(): string {
  return (import.meta.env.VITE_API_BASE_URL ?? '').trim();
}

export function resolveApiUrl(baseUrl: string, path: string): string {
  const trimmedBase = baseUrl.trim().replace(/\/+$/, '');
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${trimmedBase}${normalizedPath}`;
}

function isAbortFailure(error: unknown, signal?: AbortSignal): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error as { name?: string } | null)?.name === 'AbortError' ||
    signal?.aborted === true
  );
}

function toFile(bytes: Uint8Array, filename: string): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy.buffer], filename, { type: 'text/csv' });
}

function serializeEnrichOptions(request: MetadataEnrichRequest): string {
  if (request.keys !== undefined) {
    return JSON.stringify({ keys: request.keys });
  }
  const filters = request.filters ?? {};
  const filterJson: Record<string, unknown> = {};
  if (filters.year_from !== undefined) {
    filterJson.year_from = filters.year_from;
  }
  if (filters.year_to !== undefined) {
    filterJson.year_to = filters.year_to;
  }
  if (filters.decades !== undefined) {
    filterJson.decades = filters.decades;
  }
  const options: Record<string, unknown> = { filters: filterJson };
  if (request.offset !== undefined) {
    options.offset = request.offset;
  }
  if (request.limit !== undefined) {
    options.limit = request.limit;
  }
  return JSON.stringify(options);
}

export class HttpCoreClient implements CoreClient {
  readonly runsLocally = false;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(
    baseUrl: string = resolveDefaultApiBaseUrl(),
    fetchImpl: typeof fetch = fetch,
    timeoutMs: number = DEFAULT_HTTP_TIMEOUT_MS,
  ) {
    this.baseUrl = baseUrl;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  private async request<T>(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<T> {
    throwIfAborted(signal);
    const url = resolveApiUrl(this.baseUrl, path);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const abortFromCaller = () => controller.abort();
    if (signal) {
      signal.addEventListener('abort', abortFromCaller, { once: true });
    }
    const requestInit: RequestInit = {
      credentials: 'omit',
      cache: 'no-store',
      mode: 'cors',
      ...init,
      signal: controller.signal,
    };
    const classifyFailure = (error: unknown): CoreError => {
      if (signal?.aborted) {
        return new CoreError('CANCELLED', 'The operation was cancelled.');
      }
      if (timedOut) {
        return new CoreError('API_UNAVAILABLE', 'The API did not respond in time.');
      }
      if (isAbortFailure(error, signal)) {
        return new CoreError('CANCELLED', 'The operation was cancelled.');
      }
      return new CoreError('API_UNAVAILABLE', 'The API could not be reached.');
    };
    try {
      let response: Response;
      try {
        // Browsers require the Window/Worker global receiver for native fetch.
        response = await this.fetchImpl.call(globalThis, url, requestInit);
      } catch (error) {
        throw classifyFailure(error);
      }
      let text: string;
      try {
        text = await response.text();
      } catch (error) {
        throw classifyFailure(error);
      }
      let parsed: (T & ErrorEnvelope) | null = null;
      try {
        parsed = JSON.parse(text) as T & ErrorEnvelope;
      } catch {
        parsed = null;
      }
      if (parsed && parsed.error) {
        try {
          return decodeCoreResponse<T>(text);
        } catch (error) {
          // The API and governor 429 responses carry the delay only in the
          // Retry-After header; surface it as a `retry_after=` detail so the
          // shared retry countdown/blocking contract works in server mode too.
          if (error instanceof CoreError && response.status === 429) {
            const header = response.headers as { get?: (name: string) => string | null } | undefined;
            const retryAfter = header?.get
              ? parseRetryAfterHeader(header as { get(name: string): string | null }, Date.now())
              : null;
            if (
              retryAfter !== null &&
              !error.details.some((detail) => detail.startsWith('retry_after='))
            ) {
              throw new CoreError(error.code, error.message, [
                ...error.details,
                `retry_after=${retryAfter}`,
              ]);
            }
          }
          throw error;
        }
      }
      if (!response.ok || parsed === null) {
        throw new CoreError('INTERNAL_ERROR', 'The API returned an error.');
      }
      return parsed as T;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortFromCaller);
    }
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
    metadata?: MetadataMap,
  ): Promise<number> {
    throwIfAborted(signal);
    const form = new FormData();
    form.append('watchlist', toFile(input.bytes, input.filename));
    if (filters !== undefined) {
      form.append('options', JSON.stringify({ filters }));
    }
    if (metadata !== undefined) {
      form.append('metadata', serializeMetadataMap(metadata));
    }
    return this.postForm<number>('/api/v1/watchlist/count-eligible', form, signal);
  }

  async pickRandom(
    input: WatchlistFileInput,
    options: RandomRequestOptions,
    signal?: AbortSignal,
    metadata?: MetadataMap,
  ): Promise<RandomPickerOutput> {
    throwIfAborted(signal);
    const form = new FormData();
    form.append('watchlist', toFile(input.bytes, input.filename));
    form.append('options', JSON.stringify(options));
    if (metadata !== undefined) {
      form.append('metadata', serializeMetadataMap(metadata));
    }
    return this.postForm<RandomPickerOutput>('/api/v1/random-picker', form, signal);
  }

  async enrichMetadata(
    input: WatchlistFileInput,
    request: MetadataEnrichRequest,
    signal?: AbortSignal,
  ): Promise<MetadataEnrichResponse> {
    throwIfAborted(signal);
    const form = new FormData();
    form.append('watchlist', toFile(input.bytes, input.filename));
    form.append('options', serializeEnrichOptions(request));
    return this.postForm<MetadataEnrichResponse>('/api/v1/metadata/enrich', form, signal);
  }

  async enrichMetadataItems(
    items: MetadataCandidate[],
    request: MetadataEnrichItemsRequest = {},
    signal?: AbortSignal,
  ): Promise<MetadataEnrichResponse> {
    throwIfAborted(signal);
    const options: Record<string, unknown> = {
      items: items.map((item) => ({ key: item.key, title: item.title, year: item.year })),
    };
    if (request.offset !== undefined) {
      options.offset = request.offset;
    }
    if (request.limit !== undefined) {
      options.limit = request.limit;
    }
    const form = new FormData();
    form.append('options', JSON.stringify(options));
    return this.postForm<MetadataEnrichResponse>('/api/v1/metadata/enrich', form, signal);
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
