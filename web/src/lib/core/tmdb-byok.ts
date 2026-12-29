import {
  CoreError,
  METADATA_BATCH_SIZE,
  METADATA_CONCURRENCY,
  METADATA_MAX_CANDIDATES,
  METADATA_UPSTREAM_TIMEOUT_SECONDS,
  emptyMetadataSummary,
  throwIfAborted,
  type FilmMetadata,
  type MetadataCandidate,
  type MetadataCapabilities,
  type MetadataEnrichFilm,
  type MetadataEnrichResponse,
  type MetadataEnrichSummary,
  type MetadataMatchStatus,
  type TmdbItemResolution,
  type TmdbLookupPrep,
  type TmdbMatcher,
  type TmdbSearchDecision,
} from './client';
import { utf8ByteLength } from './metadata-json';
import type { TmdbRequestKind, TmdbTransportResponseEvent } from './tmdb-request-meter';

export const TMDB_API_BASE = 'https://api.themoviedb.org/3/';
export const TMDB_CONFIGURATION_URL = 'https://api.themoviedb.org/3/configuration';
export const TMDB_MAX_CANDIDATES = METADATA_MAX_CANDIDATES;
export const TMDB_BATCH_SIZE = METADATA_BATCH_SIZE;
export const TMDB_CONCURRENCY = METADATA_CONCURRENCY;
export const TMDB_REQUEST_TIMEOUT_MS = METADATA_UPSTREAM_TIMEOUT_SECONDS * 1_000;
export const TMDB_MAX_RESPONSE_BYTES = 512 * 1024;
export const TMDB_MAX_TOKEN_CHARS = 1_024;
/**
 * Worst-case TMDb requests for one uncached candidate film: a search, an
 * optional retry without the year, and a details lookup.
 */
export const TMDB_REQUESTS_PER_CANDIDATE_MAX = 3;
/**
 * Per-Pick TMDb request budget for lazy BYOK Runtime/Genres candidate checks.
 * Cached lookups cost nothing, so Retry after the limit continues with
 * unchecked candidates.
 */
export const TMDB_PICK_REQUEST_BUDGET = 1_200;
/**
 * Maximum uncached candidate films checked during one Pick action, derived
 * from the per-Pick request budget and the worst-case request count.
 */
export const TMDB_PICK_MAX_CANDIDATE_CHECKS = Math.floor(
  TMDB_PICK_REQUEST_BUDGET / TMDB_REQUESTS_PER_CANDIDATE_MAX,
);

const TMDB_API_ORIGIN = new URL(TMDB_API_BASE).origin;
export const TMDB_AUTH_FAILED_MESSAGE =
  'TMDB rejected this token. Check that you pasted the API Read Access Token from your TMDB account settings, or generate a new token.';
export const TMDB_RATE_LIMITED_LEAD = 'TMDB is rate limiting requests right now.';
export const TMDB_RATE_LIMITED_MESSAGE = `${TMDB_RATE_LIMITED_LEAD} Wait a moment, then retry.`;
export const TMDB_TIMEOUT_MESSAGE = 'TMDB did not respond in time.';
export const TMDB_UNAVAILABLE_MESSAGE = 'TMDB metadata is unavailable.';
export const TMDB_BLOCKED_MESSAGE = 'The metadata request was blocked.';

export type TokenInputResult =
  | { ok: true; token: string }
  | { ok: false; code: 'EMPTY' | 'INVALID' | 'TOO_LONG' };

export function normalizeTokenInput(raw: string): TokenInputResult {
  const token = raw.trim();
  if (!token) {
    return { ok: false, code: 'EMPTY' };
  }
  if (token.length > TMDB_MAX_TOKEN_CHARS) {
    return { ok: false, code: 'TOO_LONG' };
  }
  if (/[\u0000-\u001F\u007F]/.test(token)) {
    return { ok: false, code: 'INVALID' };
  }
  return { ok: true, token };
}

export type TokenValidationResult =
  | { state: 'active' }
  | { state: 'invalid'; code: 'METADATA_AUTH_FAILED' }
  | {
      state: 'transient';
      code: 'RATE_LIMITED' | 'UPSTREAM_TIMEOUT' | 'METADATA_UNAVAILABLE';
      retryAfterSeconds?: number;
    };

export function byokMetadataCapabilities(active: boolean): MetadataCapabilities {
  return {
    enabled: active,
    max_films: TMDB_MAX_CANDIDATES,
    batch_size: TMDB_BATCH_SIZE,
    concurrency: TMDB_CONCURRENCY,
    upstream_timeout_seconds: TMDB_REQUEST_TIMEOUT_MS / 1_000,
  };
}

export interface EnrichItemsInput {
  items: MetadataCandidate[];
}

export interface EnrichItemsOptions {
  signal?: AbortSignal;
  onProgress?: (progress: { processed: number; total: number }) => void;
}

export interface ByokMetadataTransportOptions {
  matcher: TmdbMatcher;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  onRequest?: (kind: TmdbRequestKind) => void;
  onResponse?: (event: TmdbTransportResponseEvent) => void;
}

type RequestOutcome =
  | { kind: 'ok'; text: string }
  | { kind: 'auth' }
  | { kind: 'rate'; retryAfterSeconds?: number }
  | { kind: 'timeout' }
  | { kind: 'client' }
  | { kind: 'server' }
  | { kind: 'network' }
  | { kind: 'invalid' };

function cancelledError(): CoreError {
  return new CoreError('CANCELLED', 'The operation was cancelled.');
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? seconds : undefined;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    const seconds = Math.ceil((timestamp - Date.now()) / 1_000);
    return seconds > 0 ? seconds : 0;
  }
  return undefined;
}

/**
 * Reads a response body up to `maxBytes` without buffering more than the cap:
 * a declared `content-length` over the cap is rejected before reading, and a
 * streamed body is cancelled as soon as it crosses the cap. Returns `null` when
 * the body exceeds `maxBytes`.
 */
async function readBoundedText(response: Response, maxBytes: number): Promise<string | null> {
  const declared = response.headers?.get?.('content-length');
  if (declared) {
    const declaredBytes = Number(declared.trim());
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // Cancelling a rejected response body is best-effort.
      }
      return null;
    }
  }
  const body = response.body;
  if (!body || typeof body.getReader !== 'function') {
    const text = await response.text();
    return utf8ByteLength(text) > maxBytes ? null : text;
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (!value) {
      continue;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // Cancelling an oversized body is best-effort.
      }
      return null;
    }
    chunks.push(value);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

function blockedUrl(): never {
  throw new CoreError('METADATA_UNAVAILABLE', TMDB_BLOCKED_MESSAGE);
}

function assertUniqueSearchParams(params: URLSearchParams): Map<string, string> {
  const entries = new Map<string, string>();
  for (const [name, value] of params.entries()) {
    if (entries.has(name)) {
      blockedUrl();
    }
    entries.set(name, value);
  }
  return entries;
}

function assertAllowedSearchParams(params: URLSearchParams): void {
  const entries = assertUniqueSearchParams(params);
  const allowed = new Set(['query', 'include_adult', 'language', 'page', 'year']);
  for (const name of entries.keys()) {
    if (!allowed.has(name)) {
      blockedUrl();
    }
  }
  const query = entries.get('query');
  if (
    query === undefined ||
    query.length === 0 ||
    entries.get('include_adult') !== 'false' ||
    entries.get('language') !== 'en-US' ||
    entries.get('page') !== '1'
  ) {
    blockedUrl();
  }
  const year = entries.get('year');
  if (year !== undefined && !/^\d{1,4}$/.test(year)) {
    blockedUrl();
  }
}

function assertAllowedDetailsParams(params: URLSearchParams): void {
  const entries = assertUniqueSearchParams(params);
  if (
    entries.size !== 2 ||
    entries.get('language') !== 'en-US' ||
    entries.get('append_to_response') !== 'credits'
  ) {
    blockedUrl();
  }
}

function assertAllowedUrl(url: string): void {
  if (!url.startsWith(TMDB_API_BASE)) {
    blockedUrl();
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    blockedUrl();
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== TMDB_API_ORIGIN ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.hash ||
    parsed.searchParams.has('api_key')
  ) {
    blockedUrl();
  }
  if (parsed.pathname === '/3/configuration') {
    if ([...parsed.searchParams.keys()].length > 0) {
      blockedUrl();
    }
    return;
  }
  if (parsed.pathname === '/3/search/movie') {
    assertAllowedSearchParams(parsed.searchParams);
    return;
  }
  if (/^\/3\/movie\/[1-9]\d*$/.test(parsed.pathname)) {
    assertAllowedDetailsParams(parsed.searchParams);
    return;
  }
  blockedUrl();
}

function summarize(films: MetadataEnrichFilm[]): MetadataEnrichSummary {
  const summary = emptyMetadataSummary();
  for (const film of films) {
    summary[film.status] += 1;
  }
  return summary;
}

type PreparedItem =
  | { kind: 'done'; status: MetadataMatchStatus; item: MetadataCandidate }
  | { kind: 'lookup'; lookupKey: string; item: MetadataCandidate };

export class ByokMetadataTransport {
  readonly #matcher: TmdbMatcher;
  readonly #fetchImpl: typeof fetch;
  readonly #timeoutMs: number;
  readonly #onRequest?: (kind: TmdbRequestKind) => void;
  readonly #onResponse?: (event: TmdbTransportResponseEvent) => void;
  #token: string | null = null;

  constructor(options: ByokMetadataTransportOptions) {
    this.#matcher = options.matcher;
    this.#fetchImpl = options.fetchImpl ?? fetch;
    this.#timeoutMs = options.timeoutMs ?? TMDB_REQUEST_TIMEOUT_MS;
    this.#onRequest = options.onRequest;
    this.#onResponse = options.onResponse;
  }

  private requestKind(url: string): TmdbRequestKind {
    const pathname = new URL(url).pathname;
    if (pathname === '/3/configuration') {
      return 'configuration';
    }
    if (pathname === '/3/search/movie') {
      return 'search';
    }
    return 'details';
  }

  private notifyRequest(kind: TmdbRequestKind): void {
    try {
      this.#onRequest?.(kind);
    } catch {
      // Observer failures must never break metadata requests.
    }
  }

  private notifyResponse(event: TmdbTransportResponseEvent): void {
    try {
      this.#onResponse?.(event);
    } catch {
      // Observer failures must never break metadata requests.
    }
  }

  get hasToken(): boolean {
    return this.#token !== null;
  }

  setToken(raw: string): void {
    const normalized = normalizeTokenInput(raw);
    if (!normalized.ok) {
      throw new CoreError('INVALID_OPTIONS', 'Invalid TMDB token input.');
    }
    this.#token = normalized.token;
  }

  clearToken(): void {
    this.#token = null;
  }

  private requireToken(): string {
    if (this.#token === null) {
      throw new CoreError('METADATA_AUTH_FAILED', TMDB_AUTH_FAILED_MESSAGE);
    }
    return this.#token;
  }

  private async fetchJson(
    url: string,
    token: string,
    signal: AbortSignal | undefined,
  ): Promise<RequestOutcome> {
    throwIfAborted(signal);
    assertAllowedUrl(url);
    const kind = this.requestKind(url);
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.#timeoutMs);
    const abortFromCaller = () => controller.abort();
    if (signal) {
      if (signal.aborted) {
        clearTimeout(timer);
        throw cancelledError();
      }
      signal.addEventListener('abort', abortFromCaller, { once: true });
    }
    const failNetwork = (): RequestOutcome => {
      if (signal?.aborted) {
        throw cancelledError();
      }
      if (timedOut) {
        return { kind: 'timeout' };
      }
      return { kind: 'network' };
    };
    try {
      let response: Response;
      try {
        this.notifyRequest(kind);
        response = await this.#fetchImpl.call(globalThis, url, {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          referrerPolicy: 'no-referrer',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
          },
          signal: controller.signal,
        });
      } catch {
        return failNetwork();
      }
      this.notifyResponse({ kind, status: response.status, headers: response.headers });
      if (response.status === 401 || response.status === 403) {
        return { kind: 'auth' };
      }
      if (response.status === 429) {
        const retryAfterSeconds = parseRetryAfter(response.headers.get('retry-after'));
        return retryAfterSeconds === undefined
          ? { kind: 'rate' }
          : { kind: 'rate', retryAfterSeconds };
      }
      if (!response.ok) {
        return response.status >= 500 ? { kind: 'server' } : { kind: 'client' };
      }
      let text: string | null;
      try {
        text = await readBoundedText(response, TMDB_MAX_RESPONSE_BYTES);
      } catch {
        return failNetwork();
      }
      if (text === null) {
        return { kind: 'invalid' };
      }
      return { kind: 'ok', text };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abortFromCaller);
    }
  }

  private searchError(outcome: Exclude<RequestOutcome, { kind: 'ok' }>): CoreError {
    switch (outcome.kind) {
      case 'auth':
        return new CoreError('METADATA_AUTH_FAILED', TMDB_AUTH_FAILED_MESSAGE);
      case 'rate':
        return new CoreError(
          'RATE_LIMITED',
          TMDB_RATE_LIMITED_MESSAGE,
          outcome.retryAfterSeconds === undefined
            ? []
            : [`retry_after=${outcome.retryAfterSeconds}`],
        );
      case 'timeout':
        return new CoreError('UPSTREAM_TIMEOUT', TMDB_TIMEOUT_MESSAGE);
      default:
        return new CoreError('METADATA_UNAVAILABLE', TMDB_UNAVAILABLE_MESSAGE);
    }
  }

  private async resolveSearch(
    searchJson: string,
    title: string,
    year: number | null,
  ): Promise<TmdbSearchDecision> {
    try {
      return await this.#matcher.resolveSearch(searchJson, title, year);
    } catch (error) {
      if (error instanceof CoreError && error.code === 'CANCELLED') {
        throw error;
      }
      throw new CoreError('METADATA_UNAVAILABLE', TMDB_UNAVAILABLE_MESSAGE);
    }
  }

  private async resolveDetails(
    detailsJson: string,
    requestedId: number,
    title: string,
    expectedYear: number | null,
  ): Promise<TmdbItemResolution> {
    try {
      return await this.#matcher.resolveDetails(detailsJson, requestedId, title, expectedYear);
    } catch (error) {
      if (error instanceof CoreError && error.code === 'CANCELLED') {
        throw error;
      }
      return { status: 'error', metadata: null };
    }
  }

  private async lookupOne(
    searchUrl: string,
    title: string,
    year: number | null,
    token: string,
    signal: AbortSignal,
  ): Promise<TmdbItemResolution> {
    const first = await this.fetchJson(searchUrl, token, signal);
    if (first.kind !== 'ok') {
      throw this.searchError(first);
    }
    let decision = await this.resolveSearch(first.text, title, year);
    if (decision.kind === 'retry_without_year') {
      const retry = await this.fetchJson(decision.url, token, signal);
      if (retry.kind !== 'ok') {
        throw this.searchError(retry);
      }
      const retried = await this.resolveSearch(retry.text, title, year);
      decision =
        retried.kind === 'retry_without_year'
          ? { kind: 'done', status: 'unmatched' }
          : retried;
    }
    if (decision.kind === 'done') {
      return { status: decision.status, metadata: null };
    }
    const details = await this.fetchJson(decision.details_url, token, signal);
    if (details.kind !== 'ok') {
      if (
        details.kind === 'auth' ||
        details.kind === 'rate' ||
        details.kind === 'server' ||
        details.kind === 'network'
      ) {
        throw this.searchError(details);
      }
      return { status: 'error', metadata: null };
    }
    const resolution = await this.resolveDetails(
      details.text,
      decision.tmdb_id,
      title,
      decision.expected_year,
    );
    return {
      status: resolution.status,
      metadata: resolution.status === 'matched' ? resolution.metadata : (null as FilmMetadata | null),
    };
  }

  async validateToken(signal?: AbortSignal): Promise<TokenValidationResult> {
    if (this.#token === null) {
      return { state: 'invalid', code: 'METADATA_AUTH_FAILED' };
    }
    const outcome = await this.fetchJson(TMDB_CONFIGURATION_URL, this.#token, signal);
    if (outcome.kind === 'ok') {
      return { state: 'active' };
    }
    if (outcome.kind === 'auth') {
      return { state: 'invalid', code: 'METADATA_AUTH_FAILED' };
    }
    if (outcome.kind === 'rate') {
      return outcome.retryAfterSeconds === undefined
        ? { state: 'transient', code: 'RATE_LIMITED' }
        : {
            state: 'transient',
            code: 'RATE_LIMITED',
            retryAfterSeconds: outcome.retryAfterSeconds,
          };
    }
    if (outcome.kind === 'timeout') {
      return { state: 'transient', code: 'UPSTREAM_TIMEOUT' };
    }
    return { state: 'transient', code: 'METADATA_UNAVAILABLE' };
  }

  async enrichItems(
    input: EnrichItemsInput,
    options: EnrichItemsOptions = {},
  ): Promise<MetadataEnrichResponse> {
    const token = this.requireToken();
    const items = input.items;
    const signal = options.signal;
    throwIfAborted(signal);
    const films: MetadataEnrichFilm[] = [];
    const total = items.length;
    if (total === 0) {
      return {
        total_candidates: 0,
        offset: 0,
        limit: 0,
        next_offset: null,
        max_films: TMDB_MAX_CANDIDATES,
        films,
        summary: emptyMetadataSummary(),
      };
    }
    const runController = new AbortController();
    const abortRun = () => runController.abort();
    if (signal) {
      if (signal.aborted) {
        throw cancelledError();
      }
      signal.addEventListener('abort', abortRun, { once: true });
    }
    try {
      let processed = 0;
      for (let start = 0; start < items.length; start += TMDB_BATCH_SIZE) {
        throwIfAborted(signal);
        const chunk = items.slice(start, start + TMDB_BATCH_SIZE);
        const prepared: PreparedItem[] = [];
        const unique = new Map<string, { title: string; year: number | null }>();
        for (const item of chunk) {
          throwIfAborted(signal);
          let prep: TmdbLookupPrep;
          try {
            prep = await this.#matcher.prepareLookup(item.title, item.year);
          } catch (error) {
            if (error instanceof CoreError && error.code === 'CANCELLED') {
              throw error;
            }
            throw new CoreError('METADATA_UNAVAILABLE', TMDB_UNAVAILABLE_MESSAGE);
          }
          if (prep.kind === 'done') {
            prepared.push({ kind: 'done', status: prep.status, item });
            continue;
          }
          const lookupKey = prep.url;
          if (!unique.has(lookupKey)) {
            unique.set(lookupKey, { title: item.title, year: item.year });
          }
          prepared.push({ kind: 'lookup', lookupKey, item });
        }
        const entries = [...unique.entries()];
        const lookups = new Map<string, TmdbItemResolution>();
        let fatal: CoreError | null = null;
        if (entries.length > 0) {
          let nextIndex = 0;
          const worker = async (): Promise<void> => {
            for (;;) {
              if (fatal !== null) {
                return;
              }
              if (signal?.aborted) {
                throw cancelledError();
              }
              const index = nextIndex;
              nextIndex += 1;
              if (index >= entries.length) {
                return;
              }
              const [lookupKey, lookup] = entries[index];
              try {
                const resolution = await this.lookupOne(
                  lookupKey,
                  lookup.title,
                  lookup.year,
                  token,
                  runController.signal,
                );
                lookups.set(lookupKey, resolution);
              } catch (error) {
                if (signal?.aborted) {
                  throw cancelledError();
                }
                if (fatal !== null) {
                  return;
                }
                if (error instanceof CoreError && error.code === 'CANCELLED') {
                  return;
                }
                fatal =
                  error instanceof CoreError
                    ? error
                    : new CoreError('METADATA_UNAVAILABLE', TMDB_UNAVAILABLE_MESSAGE);
                runController.abort();
                return;
              }
            }
          };
          const workerCount = Math.min(TMDB_CONCURRENCY, entries.length);
          const settled = await Promise.allSettled(
            Array.from({ length: workerCount }, () => worker()),
          );
          if (signal?.aborted) {
            throw cancelledError();
          }
          if (fatal !== null) {
            throw fatal;
          }
          for (const result of settled) {
            if (result.status === 'rejected') {
              const reason = result.reason;
              if (reason instanceof CoreError && reason.code === 'CANCELLED') {
                throw reason;
              }
              throw new CoreError('METADATA_UNAVAILABLE', TMDB_UNAVAILABLE_MESSAGE);
            }
          }
        }
        for (const entry of prepared) {
          const item = entry.item;
          if (entry.kind === 'done') {
            films.push({
              key: item.key,
              title: item.title,
              year: item.year,
              status: entry.status,
              metadata: null,
            });
            continue;
          }
          const resolution = lookups.get(entry.lookupKey) ?? {
            status: 'error' as const,
            metadata: null,
          };
          films.push({
            key: item.key,
            title: item.title,
            year: item.year,
            status: resolution.status,
            metadata: resolution.status === 'matched' ? resolution.metadata : null,
          });
        }
        processed += chunk.length;
        options.onProgress?.({ processed, total });
      }
      return {
        total_candidates: total,
        offset: 0,
        limit: total,
        next_offset: null,
        max_films: TMDB_MAX_CANDIDATES,
        films,
        summary: summarize(films),
      };
    } finally {
      signal?.removeEventListener('abort', abortRun);
    }
  }
}
