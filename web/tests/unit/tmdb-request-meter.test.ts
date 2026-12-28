import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TMDB_RATE_WARNING_REQUESTS_PER_SECOND,
  TMDB_RATE_WINDOW_MS,
  TmdbRequestMeter,
  evaluateTmdbRequestWarning,
  parseRetryAfterHeader,
  parseTmdbRateLimitHeaders,
  type TmdbRequestMeterState,
  type TmdbRequestWarning,
} from '../../src/lib/core';

const NOW = Date.UTC(2026, 11, 27, 12, 0, 0);

function headers(values: Record<string, string>) {
  return {
    get: (name: string) => values[name.toLowerCase()] ?? null,
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('TMDb rate-limit header parsing', () => {
  it('parses retry-after seconds and HTTP dates', () => {
    expect(parseRetryAfterHeader(headers({ 'retry-after': '7' }), NOW)).toBe(7);
    expect(
      parseRetryAfterHeader(headers({ 'retry-after': new Date(NOW + 12_000).toUTCString() }), NOW),
    ).toBe(12);
    expect(parseRetryAfterHeader(headers({ 'retry-after': 'soon' }), NOW)).toBeNull();
    expect(parseRetryAfterHeader(headers({}), NOW)).toBeNull();
  });

  it('reflects only headers actually exposed by the response', () => {
    expect(
      parseTmdbRateLimitHeaders(
        429,
        headers({
          'retry-after': '7',
          'x-ratelimit-limit': '40',
          'x-ratelimit-remaining': '0',
        }),
        NOW,
      ),
    ).toEqual({ rateLimited: true, limit: 40, remaining: 0, retryAfterSeconds: 7 });

    expect(parseTmdbRateLimitHeaders(200, headers({ 'ratelimit-remaining': '3' }), NOW)).toEqual({
      rateLimited: false,
      limit: null,
      remaining: 3,
      retryAfterSeconds: null,
    });

    expect(
      parseTmdbRateLimitHeaders(
        200,
        headers({ 'x-ratelimit-limit': 'many', 'x-ratelimit-remaining': '-1' }),
        NOW,
      ),
    ).toEqual({ rateLimited: false, limit: null, remaining: null, retryAfterSeconds: null });
  });
});

describe('evaluateTmdbRequestWarning', () => {
  it('uses actual 429 headers when present and avoids asserting headers when absent', () => {
    const withHeaders = evaluateTmdbRequestWarning(0, {
      rateLimited: true,
      limit: 40,
      remaining: 0,
      retryAfterSeconds: 7,
    });
    expect(withHeaders?.kind).toBe('limited');
    expect(withHeaders?.message).toContain('HTTP 429');
    expect(withHeaders?.message).toContain('Retry-After: 7 second(s)');
    expect(withHeaders?.message).toContain('0 of 40 requests remaining');

    const noHeaders = evaluateTmdbRequestWarning(0, {
      rateLimited: true,
      limit: null,
      remaining: null,
      retryAfterSeconds: null,
    });
    expect(noHeaders?.message).toBe(
      'TMDB returned HTTP 429 (rate limited) for this token. Wait before making more requests.',
    );
    expect(noHeaders?.message).not.toContain('40');
  });

  it('warns when reported remaining quota is low', () => {
    expect(
      evaluateTmdbRequestWarning(0, {
        rateLimited: false,
        limit: 40,
        remaining: 10,
        retryAfterSeconds: null,
      }),
    ).toBeNull();
    const low = evaluateTmdbRequestWarning(0, {
      rateLimited: false,
      limit: 40,
      remaining: 8,
      retryAfterSeconds: null,
    });
    expect(low?.kind).toBe('quota');
    expect(low?.message).toContain('8 of 40');
    const remainingOnly = evaluateTmdbRequestWarning(0, {
      rateLimited: false,
      limit: null,
      remaining: 5,
      retryAfterSeconds: null,
    });
    expect(remainingOnly?.kind).toBe('quota');
  });

  it('warns when the rolling one-second request rate approaches the documented upper range', () => {
    expect(evaluateTmdbRequestWarning(TMDB_RATE_WARNING_REQUESTS_PER_SECOND - 1, null)).toBeNull();
    const warning = evaluateTmdbRequestWarning(TMDB_RATE_WARNING_REQUESTS_PER_SECOND, null);
    expect(warning?.kind).toBe('rate');
    expect(warning?.message).toContain('30 TMDB requests in the last second');
    expect(warning?.message).toContain('40 requests per second');
  });
});

describe('TmdbRequestMeter', () => {
  it('counts requests, persists each count, and emits state changes', () => {
    const states: TmdbRequestMeterState[] = [];
    const persisted: number[] = [];
    const meter = new TmdbRequestMeter({
      initialCount: 2,
      now: () => NOW,
      onChange: (state) => states.push({ count: state.count, warning: state.warning }),
      onCountPersist: (count) => persisted.push(count),
    });
    expect(meter.count).toBe(2);
    meter.handleRequest();
    meter.handleRequest();
    expect(meter.count).toBe(4);
    expect(persisted).toEqual([3, 4]);
    expect(states.at(-1)?.count).toBe(4);
    meter.dispose();
  });

  it('announces a proactive high-rate warning once and clears it after the window slides', () => {
    vi.useFakeTimers();
    let current = NOW;
    const warnings: TmdbRequestWarning[] = [];
    const announcements: string[] = [];
    const meter = new TmdbRequestMeter({
      now: () => current,
      onChange: (state) => {
        if (state.warning) warnings.push(state.warning);
      },
      onAnnounce: (message) => announcements.push(message),
    });
    for (let index = 0; index < TMDB_RATE_WARNING_REQUESTS_PER_SECOND; index += 1) {
      meter.handleRequest();
    }
    expect(meter.warning?.kind).toBe('rate');
    expect(announcements).toHaveLength(1);
    meter.handleRequest();
    expect(announcements).toHaveLength(1);
    expect(warnings.at(-1)?.message).toContain('31 TMDB requests');

    current += TMDB_RATE_WINDOW_MS + 1;
    vi.advanceTimersByTime(TMDB_RATE_WINDOW_MS + 20);
    expect(meter.warning).toBeNull();
    meter.dispose();
  });

  it('records actual 429 response headers as a warning without announcing them through the status callback', () => {
    const announcements: string[] = [];
    const meter = new TmdbRequestMeter({
      now: () => NOW,
      onAnnounce: (message) => announcements.push(message),
    });
    meter.handleRequest();
    meter.handleResponse({
      kind: 'configuration',
      status: 429,
      headers: headers({ 'retry-after': '7', 'x-ratelimit-limit': '40', 'x-ratelimit-remaining': '0' }),
    });
    expect(meter.warning?.kind).toBe('limited');
    expect(meter.warning?.message).toContain('Retry-After: 7 second(s)');
    expect(announcements).toEqual([]);

    meter.handleResponse({ kind: 'configuration', status: 200, headers: headers({}) });
    expect(meter.warning).toBeNull();
    meter.dispose();
  });

  it('resets the count, rate window, and warnings', () => {
    const meter = new TmdbRequestMeter({
      initialCount: 10,
      now: () => NOW,
    });
    meter.handleRequest();
    meter.handleResponse({
      kind: 'search',
      status: 429,
      headers: headers({}),
    });
    expect(meter.warning?.kind).toBe('limited');
    meter.reset();
    expect(meter.count).toBe(0);
    expect(meter.warning).toBeNull();
    meter.dispose();
  });
});
