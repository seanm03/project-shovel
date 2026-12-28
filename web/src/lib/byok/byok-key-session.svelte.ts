import { CoreError, type TmdbMatcher } from '../core/client';
import {
  clearStoredTmdbSession,
  loadStoredTmdbSession,
  saveStoredTmdbSession,
  updateStoredTmdbRequestCount,
} from '../core/browser-storage';
import { TmdbRequestMeter, type TmdbRequestMeterState } from '../core/tmdb-request-meter';
import {
  ByokMetadataTransport,
  TMDB_AUTH_FAILED_MESSAGE,
  TMDB_RATE_LIMITED_LEAD,
  normalizeTokenInput,
} from '../core/tmdb-byok';

export type ByokKeyState = 'idle' | 'validating' | 'active' | 'invalid' | 'transient';

export interface ByokKeySessionOptions {
  /** Whether BYOK is the active metadata runtime (false disables every handler). */
  enabled: () => boolean;
  /** Local TMDb matcher used by the single allowlisted BYOK transport. */
  matcher: () => TmdbMatcher | undefined;
  /** Status-region copy used when a token becomes active. */
  acceptedMessage: string;
  /** Writes the page's single polite status region. */
  onStatus: (message: string) => void;
  /** Sets or clears the `tmdb-key-input` error entry in the page error list. */
  onKeyError: (message: string | null) => void;
  /** Clears page metadata state before validating a newly submitted token. */
  onBeforeTokenCheck: () => void;
  /** Clears page selection state before retrying a transient validation failure. */
  onRetryValidation?: () => void;
  /** Clears page metadata state after Clear key resets the shared token state. */
  onCleared?: () => void;
  /** Clears page metadata state after an auth failure resets the shared token state. */
  onAuthFailure?: () => void;
  /** Starts page enrichment once a token is active (submitted, retried, or restored). */
  onAccepted?: () => void;
}

function tokenInputError(code: 'EMPTY' | 'INVALID' | 'TOO_LONG'): string {
  if (code === 'EMPTY') {
    return 'Enter your TMDB API Read Access Token.';
  }
  if (code === 'TOO_LONG') {
    return 'That value is too long to be a TMDB API Read Access Token. Paste only the token.';
  }
  return 'That value contains characters that cannot be part of a TMDB API Read Access Token.';
}

/**
 * Shared BYOK TMDB key and session lifecycle for the Random and Group pages:
 * token input validation, token validation/retry, optional remembered storage,
 * the request meter, per-session metadata pause, and Clear key / auth-failure
 * resets. Page-specific metadata cleanup and enrichment hooks run through the
 * callbacks in {@link ByokKeySessionOptions}.
 */
export function createByokKeySession(options: ByokKeySessionOptions) {
  let keyState = $state<ByokKeyState>('idle');
  let keyError = $state<string | null>(null);
  let keyNotice = $state<string | null>(null);
  let rememberToken = $state(false);
  let sessionDisabled = $state(false);
  let rememberedUntil = $state<number | null>(null);
  let rememberNotice = $state<string | null>(null);
  let requestCount = $state(0);
  let requestWarning = $state<string | null>(null);
  let keyToken = 0;
  let keyController: AbortController | null = null;
  let metadataTransport: ByokMetadataTransport | null = null;
  let requestMeter: TmdbRequestMeter | null = null;
  let pendingToken: string | null = null;
  let pendingRemember = false;
  let pendingSavedAt: number | null = null;

  function ensureRequestMeter(initialCount?: number): TmdbRequestMeter {
    if (!requestMeter) {
      requestMeter = new TmdbRequestMeter({
        initialCount: initialCount ?? requestCount,
        onChange: (state: TmdbRequestMeterState) => {
          requestCount = state.count;
          requestWarning = state.warning?.message ?? null;
        },
        onCountPersist: (count) => {
          updateStoredTmdbRequestCount(count);
        },
        onAnnounce: (message) => {
          options.onStatus(message);
        },
      });
      requestCount = requestMeter.count;
    }
    return requestMeter;
  }

  function ensureByokTransport(): ByokMetadataTransport | null {
    if (!options.enabled()) {
      return null;
    }
    const matcher = options.matcher();
    if (!matcher) {
      return null;
    }
    if (!metadataTransport) {
      metadataTransport = new ByokMetadataTransport({
        matcher,
        onRequest: () => {
          ensureRequestMeter().handleRequest();
        },
        onResponse: (event) => {
          ensureRequestMeter().handleResponse(event);
        },
      });
    }
    return metadataTransport;
  }

  function resetRememberedSessionState(): void {
    clearStoredTmdbSession();
    requestMeter?.reset(0);
    rememberedUntil = null;
    rememberNotice = null;
    pendingToken = null;
    pendingRemember = false;
    pendingSavedAt = null;
  }

  function handleMetadataAuthFailure() {
    keyToken += 1;
    keyController?.abort();
    keyController = null;
    metadataTransport?.clearToken();
    resetRememberedSessionState();
    rememberToken = false;
    sessionDisabled = false;
    options.onAuthFailure?.();
    keyState = 'invalid';
    keyError = TMDB_AUTH_FAILED_MESSAGE;
    keyNotice = null;
    options.onKeyError(TMDB_AUTH_FAILED_MESSAGE);
    options.onStatus('TMDB metadata is now off because the token was rejected.');
  }

  async function validateKey(tokenValue: number, controller: AbortController, restored = false) {
    const transport = ensureByokTransport();
    if (!transport) {
      return;
    }
    try {
      const result = await transport.validateToken(controller.signal);
      if (tokenValue !== keyToken || controller.signal.aborted) {
        return;
      }
      keyController = null;
      if (result.state === 'active') {
        keyState = 'active';
        keyError = null;
        keyNotice = null;
        options.onKeyError(null);
        if (pendingRemember && pendingToken) {
          const saved = saveStoredTmdbSession(pendingToken, {
            savedAt: pendingSavedAt ?? Date.now(),
            requestCount: requestMeter?.count ?? requestCount,
          });
          if (saved.ok) {
            rememberedUntil = saved.session.expiresAt;
            rememberToken = true;
            rememberNotice = null;
          } else {
            clearStoredTmdbSession();
            rememberedUntil = null;
            rememberToken = false;
            rememberNotice =
              saved.reason === 'expired'
                ? 'The saved TMDB token expired and was not restored. Enter a new token to continue.'
                : 'TMDB token accepted, but it could not be saved in this browser (storage is full or unavailable). It stays active for this page session only.';
          }
        } else {
          clearStoredTmdbSession();
          rememberedUntil = null;
          rememberToken = false;
          rememberNotice = null;
        }
        pendingToken = null;
        pendingRemember = false;
        pendingSavedAt = null;
        options.onStatus(
          rememberNotice ? `${options.acceptedMessage} ${rememberNotice}` : options.acceptedMessage,
        );
        options.onAccepted?.();
        return;
      }
      if (result.state === 'invalid') {
        transport.clearToken();
        clearStoredTmdbSession();
        requestMeter?.reset(0);
        rememberedUntil = null;
        rememberNotice = null;
        pendingToken = null;
        pendingRemember = false;
        pendingSavedAt = null;
        if (restored) {
          rememberToken = false;
          keyState = 'idle';
          keyError = null;
          keyNotice =
            'Your saved TMDB token was rejected and was removed from this device. Enter a new token.';
          options.onKeyError(null);
          options.onStatus(keyNotice);
          return;
        }
        keyState = 'invalid';
        keyError = TMDB_AUTH_FAILED_MESSAGE;
        keyNotice = null;
        options.onKeyError(TMDB_AUTH_FAILED_MESSAGE);
        options.onStatus('TMDB token was not accepted.');
        return;
      }
      keyState = 'transient';
      keyError = null;
      const retryAfter =
        result.retryAfterSeconds !== undefined
          ? ` Try again in ${result.retryAfterSeconds} second(s).`
          : ' Wait a moment, then retry token validation.';
      keyNotice =
        result.code === 'RATE_LIMITED'
          ? `${TMDB_RATE_LIMITED_LEAD}${retryAfter}`
          : result.code === 'UPSTREAM_TIMEOUT'
            ? 'TMDB did not respond in time to verify the token. Retry validation or clear the key.'
            : 'TMDB could not be reached to verify the token. Retry validation or clear the key.';
      options.onStatus(keyNotice);
      options.onKeyError(null);
    } catch (error) {
      if (tokenValue !== keyToken) {
        return;
      }
      if (error instanceof CoreError && error.code === 'CANCELLED') {
        return;
      }
      keyController = null;
      keyState = 'transient';
      keyError = null;
      keyNotice = 'TMDB could not be reached to verify the token. Retry validation or clear the key.';
      options.onStatus(keyNotice);
    }
  }

  function restoreRememberedToken() {
    if (!options.enabled()) {
      return;
    }
    const session = loadStoredTmdbSession();
    if (!session) {
      return;
    }
    const transport = ensureByokTransport();
    if (!transport) {
      return;
    }
    ensureRequestMeter(session.requestCount);
    pendingToken = session.token;
    pendingRemember = true;
    pendingSavedAt = session.savedAt;
    rememberToken = true;
    rememberedUntil = session.expiresAt;
    rememberNotice = null;
    transport.setToken(session.token);
    keyToken += 1;
    keyController?.abort();
    const controller = new AbortController();
    keyController = controller;
    keyState = 'validating';
    options.onStatus('Validating saved TMDB token…');
    void validateKey(keyToken, controller, true);
  }

  function handleKeyRememberChange(checked: boolean) {
    if (!options.enabled()) {
      return;
    }
    rememberToken = checked;
    rememberNotice = null;
    if (!checked) {
      pendingRemember = false;
      if (rememberedUntil !== null) {
        clearStoredTmdbSession();
        rememberedUntil = null;
        if (keyState === 'active') {
          options.onStatus(
            'Saved TMDB token removed from this device. The token stays active for this page session.',
          );
        }
      }
    }
  }

  function prepareForKeyValidation(): { controller: AbortController; token: number } {
    keyToken += 1;
    keyController?.abort();
    const controller = new AbortController();
    keyController = controller;
    sessionDisabled = false;
    options.onBeforeTokenCheck();
    keyError = null;
    keyNotice = null;
    options.onKeyError(null);
    return { controller, token: keyToken };
  }

  function handleKeySubmit(raw: string) {
    if (!options.enabled()) {
      return;
    }
    const normalized = normalizeTokenInput(raw);
    if (!normalized.ok) {
      const message = tokenInputError(normalized.code);
      keyError = message;
      options.onKeyError(message);
      return;
    }
    const transport = ensureByokTransport();
    if (!transport) {
      return;
    }
    const { controller, token } = prepareForKeyValidation();
    clearStoredTmdbSession();
    rememberedUntil = null;
    rememberNotice = null;
    pendingToken = normalized.token;
    pendingRemember = rememberToken;
    pendingSavedAt = null;
    ensureRequestMeter().reset(0);
    transport.setToken(normalized.token);
    keyState = 'validating';
    options.onStatus('Validating TMDB token…');
    void validateKey(token, controller);
  }

  function handleKeyRetry() {
    if (!options.enabled() || keyState !== 'transient') {
      return;
    }
    const transport = ensureByokTransport();
    if (!transport || !transport.hasToken) {
      return;
    }
    keyToken += 1;
    keyController?.abort();
    const controller = new AbortController();
    keyController = controller;
    pendingRemember = rememberToken && pendingToken !== null;
    options.onRetryValidation?.();
    keyNotice = null;
    keyError = null;
    keyState = 'validating';
    options.onStatus('Validating TMDB token…');
    void validateKey(keyToken, controller);
  }

  function handleKeyClear() {
    if (!options.enabled()) {
      return;
    }
    keyToken += 1;
    keyController?.abort();
    keyController = null;
    metadataTransport?.clearToken();
    resetRememberedSessionState();
    rememberToken = false;
    sessionDisabled = false;
    options.onCleared?.();
    keyState = 'idle';
    keyError = null;
    keyNotice = null;
    options.onKeyError(null);
    options.onStatus('TMDB token cleared from this page.');
  }

  function setSessionDisabled(disabled: boolean) {
    sessionDisabled = disabled;
  }

  function dispose() {
    keyToken += 1;
    keyController?.abort();
    keyController = null;
    metadataTransport?.clearToken();
    metadataTransport = null;
    requestMeter?.dispose();
    requestMeter = null;
  }

  return {
    get keyState(): ByokKeyState {
      return keyState;
    },
    get keyError(): string | null {
      return keyError;
    },
    get keyNotice(): string | null {
      return keyNotice;
    },
    get rememberToken(): boolean {
      return rememberToken;
    },
    get rememberedUntil(): number | null {
      return rememberedUntil;
    },
    get rememberNotice(): string | null {
      return rememberNotice;
    },
    get requestCount(): number {
      return requestCount;
    },
    get requestWarning(): string | null {
      return requestWarning;
    },
    get sessionDisabled(): boolean {
      return sessionDisabled;
    },
    setSessionDisabled,
    ensureRequestMeter,
    ensureByokTransport,
    restoreRememberedToken,
    handleKeyRememberChange,
    handleKeySubmit,
    handleKeyRetry,
    handleKeyClear,
    handleMetadataAuthFailure,
    dispose,
  };
}

export type ByokKeySession = ReturnType<typeof createByokKeySession>;
