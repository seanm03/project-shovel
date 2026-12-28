export type TmdbRequestKind = 'configuration' | 'search' | 'details';

export interface TmdbHeaderReader {
  get(name: string): string | null;
}

export interface TmdbTransportResponseEvent {
  kind: TmdbRequestKind;
  status: number;
  headers: TmdbHeaderReader;
}

// TMDb documents that legacy rate limiting (40 requests every 10 seconds) has
// been disabled since 2019-12-16 and that current upper limits sit somewhere in
// the 40 requests per second range, may change at any time, and should be
// respected by honouring HTTP 429. No remaining-quota headers are documented,
// so optional rate-limit headers are reflected only when a response exposes
// them. Checked 2026-12-27 (developer.themoviedb.org/docs/rate-limiting).
export const TMDB_DOCUMENTED_UPPER_REQUESTS_PER_SECOND = 40;
export const TMDB_RATE_WARNING_REQUESTS_PER_SECOND = 30;
export const TMDB_RATE_WINDOW_MS = 1_000;
export const TMDB_REMAINING_WARNING_RATIO = 0.2;

export interface TmdbRateLimitSnapshot {
  rateLimited: boolean;
  limit: number | null;
  remaining: number | null;
  retryAfterSeconds: number | null;
}

export type TmdbRequestWarningKind = 'limited' | 'quota' | 'rate';

export interface TmdbRequestWarning {
  kind: TmdbRequestWarningKind;
  message: string;
}

export interface TmdbRequestMeterState {
  count: number;
  warning: TmdbRequestWarning | null;
}

export interface TmdbRequestMeterOptions {
  initialCount?: number;
  now?: () => number;
  onChange?: (state: TmdbRequestMeterState) => void;
  onCountPersist?: (count: number) => void;
  onAnnounce?: (message: string) => void;
}

function parseIntegerHeader(
  headers: TmdbHeaderReader,
  names: string[],
): number | null {
  for (const name of names) {
    const raw = headers.get(name);
    if (raw === null) {
      continue;
    }
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      continue;
    }
    const value = Number(trimmed);
    if (Number.isSafeInteger(value)) {
      return value;
    }
  }
  return null;
}

export function parseRetryAfterHeader(
  headers: TmdbHeaderReader,
  now: number,
): number | null {
  const raw = headers.get('retry-after');
  if (!raw) {
    return null;
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) ? seconds : null;
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    const seconds = Math.ceil((timestamp - now) / 1_000);
    return seconds > 0 ? seconds : 0;
  }
  return null;
}

export function parseTmdbRateLimitHeaders(
  status: number,
  headers: TmdbHeaderReader,
  now: number,
): TmdbRateLimitSnapshot {
  return {
    rateLimited: status === 429,
    limit: parseIntegerHeader(headers, ['x-ratelimit-limit', 'ratelimit-limit']),
    remaining: parseIntegerHeader(headers, [
      'x-ratelimit-remaining',
      'ratelimit-remaining',
    ]),
    retryAfterSeconds: parseRetryAfterHeader(headers, now),
  };
}

export function evaluateTmdbRequestWarning(
  recentRequests: number,
  rateLimit: TmdbRateLimitSnapshot | null,
): TmdbRequestWarning | null {
  if (rateLimit?.rateLimited) {
    let message = 'TMDB returned HTTP 429 (rate limited) for this token.';
    if (rateLimit.retryAfterSeconds !== null) {
      message += ` Retry-After: ${rateLimit.retryAfterSeconds} second(s).`;
    }
    if (rateLimit.limit !== null && rateLimit.remaining !== null) {
      message += ` TMDB reports ${rateLimit.remaining} of ${rateLimit.limit} requests remaining.`;
    } else if (rateLimit.remaining !== null) {
      message += ` TMDB reports ${rateLimit.remaining} requests remaining.`;
    }
    return { kind: 'limited', message: `${message} Wait before making more requests.` };
  }
  if (rateLimit && rateLimit.limit !== null && rateLimit.remaining !== null) {
    const warnAt = Math.max(1, Math.ceil(rateLimit.limit * TMDB_REMAINING_WARNING_RATIO));
    if (rateLimit.remaining <= warnAt) {
      return {
        kind: 'quota',
        message: `TMDB reports ${rateLimit.remaining} of ${rateLimit.limit} requests remaining in the current rate-limit window.`,
      };
    }
  } else if (rateLimit && rateLimit.remaining !== null) {
    if (rateLimit.remaining <= 5) {
      return {
        kind: 'quota',
        message: `TMDB reports ${rateLimit.remaining} requests remaining in the current rate-limit window.`,
      };
    }
  }
  if (recentRequests >= TMDB_RATE_WARNING_REQUESTS_PER_SECOND) {
    return {
      kind: 'rate',
      message: `High request rate: ${recentRequests} TMDB requests in the last second. TMDB's documented upper limit is around ${TMDB_DOCUMENTED_UPPER_REQUESTS_PER_SECOND} requests per second; wait before making more.`,
    };
  }
  return null;
}

export class TmdbRequestMeter {
  #count: number;
  #recent: number[] = [];
  #rateLimit: TmdbRateLimitSnapshot | null = null;
  #warning: TmdbRequestWarning | null = null;
  #announcedKind: TmdbRequestWarningKind | null = null;
  #timer: ReturnType<typeof setTimeout> | null = null;
  readonly #now: () => number;
  readonly #onChange?: (state: TmdbRequestMeterState) => void;
  readonly #onCountPersist?: (count: number) => void;
  readonly #onAnnounce?: (message: string) => void;

  constructor(options: TmdbRequestMeterOptions = {}) {
    const initial = options.initialCount ?? 0;
    this.#count = Number.isInteger(initial) && initial >= 0 ? initial : 0;
    this.#now = options.now ?? Date.now;
    this.#onChange = options.onChange;
    this.#onCountPersist = options.onCountPersist;
    this.#onAnnounce = options.onAnnounce;
  }

  get count(): number {
    return this.#count;
  }

  get warning(): TmdbRequestWarning | null {
    return this.#warning;
  }

  #prune(now: number): void {
    const cutoff = now - TMDB_RATE_WINDOW_MS;
    while (this.#recent.length > 0 && this.#recent[0]! <= cutoff) {
      this.#recent.shift();
    }
  }

  #emit(): void {
    this.#onChange?.({ count: this.#count, warning: this.#warning });
  }

  #update(allowAnnounce: boolean): void {
    this.#prune(this.#now());
    const warning = evaluateTmdbRequestWarning(this.#recent.length, this.#rateLimit);
    this.#warning = warning;
    this.#emit();
    if (warning === null) {
      this.#announcedKind = null;
      return;
    }
    if (
      allowAnnounce &&
      warning.kind !== 'limited' &&
      warning.kind !== this.#announcedKind
    ) {
      this.#announcedKind = warning.kind;
      this.#onAnnounce?.(warning.message);
    }
  }

  #scheduleRefresh(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
    }
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#update(false);
    }, TMDB_RATE_WINDOW_MS + 10);
  }

  handleRequest(): void {
    const now = this.#now();
    this.#count += 1;
    this.#recent.push(now);
    this.#prune(now);
    this.#onCountPersist?.(this.#count);
    this.#scheduleRefresh();
    this.#update(true);
  }

  handleResponse(event: TmdbTransportResponseEvent): void {
    this.#rateLimit = parseTmdbRateLimitHeaders(event.status, event.headers, this.#now());
    this.#update(true);
  }

  reset(count = 0): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#recent = [];
    this.#rateLimit = null;
    this.#warning = null;
    this.#announcedKind = null;
    this.#count = Number.isInteger(count) && count >= 0 ? count : 0;
    this.#emit();
  }

  dispose(): void {
    if (this.#timer !== null) {
      clearTimeout(this.#timer);
      this.#timer = null;
    }
  }
}
