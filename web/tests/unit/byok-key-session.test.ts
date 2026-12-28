import { afterEach, describe, expect, it, vi } from 'vitest';
import { createByokKeySession } from '../../src/lib/byok/byok-key-session.svelte';
import {
  TMDB_AUTH_FAILED_MESSAGE,
  TMDB_CONFIGURATION_URL,
  TMDB_SESSION_STORAGE_KEY,
  loadStoredTmdbSession,
  saveStoredTmdbSession,
  type TmdbMatcher,
} from '../../src/lib/core';

const TOKEN = 'test-read-access-token';
const matcher = {} as TmdbMatcher;

function mockedResponse(status: number, headers: Record<string, string> = {}): Response {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    text: async () => '{}',
  } as unknown as Response;
}

function makeHarness(overrides: Partial<Parameters<typeof createByokKeySession>[0]> = {}) {
  const statuses: string[] = [];
  const keyErrors: Array<string | null> = [];
  const calls = {
    beforeTokenCheck: vi.fn(),
    retryValidation: vi.fn(),
    cleared: vi.fn(),
    authFailure: vi.fn(),
    accepted: vi.fn(),
  };
  const session = createByokKeySession({
    enabled: () => true,
    matcher: () => matcher,
    acceptedMessage: 'TMDB token accepted for this page.',
    onStatus: (message) => statuses.push(message),
    onKeyError: (message) => keyErrors.push(message),
    onBeforeTokenCheck: calls.beforeTokenCheck,
    onRetryValidation: calls.retryValidation,
    onCleared: calls.cleared,
    onAuthFailure: calls.authFailure,
    onAccepted: calls.accepted,
    ...overrides,
  });
  return { session, statuses, keyErrors, calls };
}

function fetchSequence(responses: Array<Response | (() => Response)>, calls?: string[]) {
  const queue = [...responses];
  return vi.fn(async (input: RequestInfo | URL) => {
    calls?.push(String(input));
    const next = queue.length > 1 ? queue.shift()! : queue[0];
    return typeof next === 'function' ? next() : next;
  }) as unknown as typeof fetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('createByokKeySession', () => {
  it('validates a token, increments the request meter, and calls accepted hooks', async () => {
    vi.stubGlobal('fetch', fetchSequence([mockedResponse(200)]));
    const { session, statuses, keyErrors, calls } = makeHarness();
    session.handleKeySubmit(TOKEN);
    expect(session.keyState).toBe('validating');
    expect(statuses.at(-1)).toBe('Validating TMDB token…');
    expect(calls.beforeTokenCheck).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(session.keyState).toBe('active'));
    expect(session.keyError).toBeNull();
    expect(session.keyNotice).toBeNull();
    expect(session.requestCount).toBe(1);
    expect(keyErrors.at(-1)).toBeNull();
    expect(statuses.at(-1)).toBe('TMDB token accepted for this page.');
    expect(calls.accepted).toHaveBeenCalledTimes(1);
    expect(session.ensureByokTransport()?.hasToken).toBe(true);
  });

  it('rejects malformed token input before any request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { session, keyErrors } = makeHarness();
    session.handleKeySubmit('   ');
    expect(keyErrors.at(-1)).toBe('Enter your TMDB API Read Access Token.');
    expect(session.keyError).toBe('Enter your TMDB API Read Access Token.');
    expect(session.keyState).toBe('idle');
    expect(fetchSpy).not.toHaveBeenCalled();

    session.handleKeySubmit('\u0001bad');
    expect(keyErrors.at(-1)).toContain('cannot be part of a TMDB API Read Access Token');
    session.handleKeySubmit('a'.repeat(1025));
    expect(keyErrors.at(-1)).toContain('too long');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reports an invalid token and never calls accepted', async () => {
    vi.stubGlobal('fetch', fetchSequence([mockedResponse(401)]));
    const { session, statuses, keyErrors, calls } = makeHarness();
    session.handleKeySubmit(TOKEN);
    await vi.waitFor(() => expect(session.keyState).toBe('invalid'));
    expect(session.keyError).toBe(TMDB_AUTH_FAILED_MESSAGE);
    expect(keyErrors.at(-1)).toBe(TMDB_AUTH_FAILED_MESSAGE);
    expect(statuses.at(-1)).toBe('TMDB token was not accepted.');
    expect(calls.accepted).not.toHaveBeenCalled();
    expect(session.ensureByokTransport()?.hasToken).toBe(false);
  });

  it('retries a transient validation failure with the retained token and clears selection first', async () => {
    vi.stubGlobal(
      'fetch',
      fetchSequence([
        mockedResponse(429, { 'retry-after': '7' }),
        mockedResponse(200),
      ]),
    );
    const { session, calls } = makeHarness();
    session.handleKeySubmit(TOKEN);
    await vi.waitFor(() => expect(session.keyState).toBe('transient'));
    expect(session.keyNotice).toContain('Try again in 7 second(s).');
    session.handleKeyRetry();
    expect(calls.retryValidation).toHaveBeenCalledTimes(1);
    expect(session.keyState).toBe('validating');
    await vi.waitFor(() => expect(session.keyState).toBe('active'));
    expect(calls.accepted).toHaveBeenCalledTimes(1);
  });

  it('saves a remembered token only after validation and exposes expiry', async () => {
    vi.stubGlobal('fetch', fetchSequence([mockedResponse(200)]));
    const { session, statuses } = makeHarness();
    session.handleKeyRememberChange(true);
    session.handleKeySubmit(TOKEN);
    await vi.waitFor(() => expect(session.keyState).toBe('active'));
    expect(session.rememberToken).toBe(true);
    expect(session.rememberNotice).toBeNull();
    const stored = loadStoredTmdbSession();
    expect(stored?.token).toBe(TOKEN);
    expect(stored?.requestCount).toBe(1);
    expect(session.rememberedUntil).toBe(stored?.expiresAt);
    expect(statuses.at(-1)).toBe('TMDB token accepted for this page.');

    session.handleKeyRememberChange(false);
    expect(loadStoredTmdbSession()).toBeNull();
    expect(session.rememberedUntil).toBeNull();
    expect(session.keyState).toBe('active');
    expect(statuses.at(-1)).toContain('Saved TMDB token removed from this device.');
  });

  it('announces a storage save failure and keeps the token active for the session', async () => {
    vi.stubGlobal('fetch', fetchSequence([mockedResponse(200)]));
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const { session, statuses } = makeHarness();
    session.handleKeyRememberChange(true);
    session.handleKeySubmit(TOKEN);
    await vi.waitFor(() => expect(session.keyState).toBe('active'));
    expect(session.rememberNotice).toBe(
      'TMDB token accepted, but it could not be saved in this browser (storage is full or unavailable). It stays active for this page session only.',
    );
    expect(statuses.at(-1)).toContain('could not be saved in this browser');
    expect(session.rememberToken).toBe(false);
    expect(session.rememberedUntil).toBeNull();
  });

  it('restores a remembered session, seeds the request count, and clears on Clear key', async () => {
    const saved = saveStoredTmdbSession(TOKEN, { savedAt: Date.now(), requestCount: 5 });
    expect(saved.ok).toBe(true);
    vi.stubGlobal('fetch', fetchSequence([mockedResponse(200)]));
    const { session, statuses, keyErrors, calls } = makeHarness();
    session.restoreRememberedToken();
    expect(session.keyState).toBe('validating');
    expect(statuses.at(-1)).toBe('Validating saved TMDB token…');
    await vi.waitFor(() => expect(session.keyState).toBe('active'));
    expect(session.rememberToken).toBe(true);
    expect(session.requestCount).toBe(6);
    expect(calls.accepted).toHaveBeenCalledTimes(1);

    session.setSessionDisabled(true);
    expect(session.sessionDisabled).toBe(true);
    session.handleKeyClear();
    expect(session.keyState).toBe('idle');
    expect(session.keyError).toBeNull();
    expect(session.keyNotice).toBeNull();
    expect(session.rememberToken).toBe(false);
    expect(session.sessionDisabled).toBe(false);
    expect(session.requestCount).toBe(0);
    expect(loadStoredTmdbSession()).toBeNull();
    expect(localStorage.getItem(TMDB_SESSION_STORAGE_KEY)).toBeNull();
    expect(calls.cleared).toHaveBeenCalledTimes(1);
    expect(keyErrors.at(-1)).toBeNull();
    expect(statuses.at(-1)).toBe('TMDB token cleared from this page.');
  });

  it('keeps the original saved-at and six-month expiry across restore, transient, and Retry', async () => {
    const savedAt = Date.now() - 30 * 24 * 60 * 60 * 1000;
    const saved = saveStoredTmdbSession(TOKEN, { savedAt, requestCount: 3 });
    expect(saved.ok).toBe(true);
    if (!saved.ok) {
      return;
    }
    const originalExpiry = saved.session.expiresAt;
    vi.stubGlobal(
      'fetch',
      fetchSequence([mockedResponse(429, { 'retry-after': '5' }), mockedResponse(200)]),
    );
    const { session } = makeHarness();
    session.restoreRememberedToken();
    await vi.waitFor(() => expect(session.keyState).toBe('transient'));
    expect(loadStoredTmdbSession()?.savedAt).toBe(savedAt);

    session.handleKeyRetry();
    await vi.waitFor(() => expect(session.keyState).toBe('active'));
    const restored = loadStoredTmdbSession();
    expect(restored?.savedAt).toBe(savedAt);
    expect(restored?.expiresAt).toBe(originalExpiry);
    expect(restored?.requestCount).toBe(5);
    expect(session.rememberedUntil).toBe(originalExpiry);
    expect(session.rememberToken).toBe(true);
  });

  it('removes a saved token rejected on restore and resets to idle', async () => {
    saveStoredTmdbSession(TOKEN, { savedAt: Date.now(), requestCount: 2 });
    vi.stubGlobal('fetch', fetchSequence([mockedResponse(401)]));
    const { session, statuses } = makeHarness();
    session.restoreRememberedToken();
    await vi.waitFor(() => expect(session.keyState).toBe('idle'));
    expect(session.keyNotice).toBe(
      'Your saved TMDB token was rejected and was removed from this device. Enter a new token.',
    );
    expect(session.keyError).toBeNull();
    expect(session.rememberToken).toBe(false);
    expect(loadStoredTmdbSession()).toBeNull();
    expect(statuses.at(-1)).toBe(session.keyNotice);
  });

  it('handles an enrichment auth failure, invokes the page hook, and clears the token', async () => {
    vi.stubGlobal('fetch', fetchSequence([mockedResponse(200)]));
    const { session, statuses, calls } = makeHarness();
    session.handleKeyRememberChange(true);
    session.handleKeySubmit(TOKEN);
    await vi.waitFor(() => expect(session.keyState).toBe('active'));
    expect(loadStoredTmdbSession()).not.toBeNull();

    session.handleMetadataAuthFailure();
    expect(calls.authFailure).toHaveBeenCalledTimes(1);
    expect(session.keyState).toBe('invalid');
    expect(session.keyError).toBe(TMDB_AUTH_FAILED_MESSAGE);
    expect(session.rememberToken).toBe(false);
    expect(session.rememberNotice).toBeNull();
    expect(session.rememberedUntil).toBeNull();
    expect(session.requestCount).toBe(0);
    expect(loadStoredTmdbSession()).toBeNull();
    expect(session.ensureByokTransport()?.hasToken).toBe(false);
    expect(statuses.at(-1)).toBe('TMDB metadata is now off because the token was rejected.');
  });

  it('is inert when the BYOK runtime is disabled and after dispose', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const { session } = makeHarness({ enabled: () => false });
    session.handleKeySubmit(TOKEN);
    session.handleKeyRememberChange(true);
    session.restoreRememberedToken();
    expect(session.ensureByokTransport()).toBeNull();
    expect(session.keyState).toBe('idle');
    expect(fetchSpy).not.toHaveBeenCalled();

    const enabled = makeHarness();
    enabled.session.handleKeySubmit(TOKEN);
    enabled.session.dispose();
    expect(enabled.session.keyState).toBe('validating');
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
