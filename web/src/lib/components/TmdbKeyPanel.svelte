<script lang="ts">
  import { formatStoredDate } from '../core/browser-storage';
  import { METADATA_MAX_CANDIDATES } from '../core/client';
  import {
    TMDB_PICK_MAX_CANDIDATE_CHECKS,
    TMDB_PICK_REQUEST_BUDGET,
  } from '../core/tmdb-byok';

  type KeyState = 'idle' | 'validating' | 'active' | 'invalid' | 'transient';

  let {
    keyState = 'idle',
    error = null,
    notice = null,
    variant = 'random',
    maxFilms = METADATA_MAX_CANDIDATES,
    remember = false,
    sessionDisabled = false,
    rememberedUntil = null,
    rememberNotice = null,
    requestCount = 0,
    requestWarning = null,
    showClearSavedMetadata = false,
    clearSavedMetadata = false,
    onSubmit,
    onClear,
    onRetry,
    onRemember,
    onToggleSession,
    onClearSavedMetadataChange,
  }: {
    keyState?: KeyState;
    error?: string | null;
    notice?: string | null;
    variant?: 'random' | 'group';
    maxFilms?: number;
    remember?: boolean;
    sessionDisabled?: boolean;
    rememberedUntil?: number | null;
    rememberNotice?: string | null;
    requestCount?: number;
    requestWarning?: string | null;
    showClearSavedMetadata?: boolean;
    clearSavedMetadata?: boolean;
    onSubmit: (token: string) => void;
    onClear: () => void;
    onRetry: () => void;
    onRemember?: (checked: boolean) => void;
    onToggleSession?: (disabled: boolean) => void;
    onClearSavedMetadataChange?: (checked: boolean) => void;
  } = $props();

  let draft = $state('');
  let infoOpen = $state(false);
  const canSubmit = $derived(draft.trim().length > 0 && keyState !== 'validating');
  const showClear = $derived(keyState !== 'idle');
  const canToggleRemember = $derived(
    keyState === 'idle' ||
      keyState === 'invalid' ||
      keyState === 'transient' ||
      (keyState === 'active' && rememberedUntil !== null),
  );

  function handleRememberChange(event: Event) {
    onRemember?.((event.currentTarget as HTMLInputElement).checked);
  }

  function handleSessionToggle(event: Event) {
    onToggleSession?.((event.currentTarget as HTMLInputElement).checked);
  }

  function handleClearSavedMetadataChange(event: Event) {
    onClearSavedMetadataChange?.((event.currentTarget as HTMLInputElement).checked);
  }

  function submit() {
    if (!canSubmit) {
      return;
    }
    const value = draft;
    draft = '';
    onSubmit(value);
  }

  function clear() {
    draft = '';
    onClear();
  }

  function toggleInfo() {
    infoOpen = !infoOpen;
  }

  function handleKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  }
</script>

<section class="field-group" id="tmdb-key-panel" aria-labelledby="tmdb-key-heading">
  <h2 id="tmdb-key-heading" class="tmdb-key-panel__heading">
    TMDB metadata (use your own API Read Access Token)
  </h2>
  <div class="field-group">
    <label for="tmdb-key-input">TMDB API Read Access Token</label>
    <input
      id="tmdb-key-input"
      name="tmdb-read-access-token"
      type="password"
      autocomplete="off"
      autocapitalize="off"
      autocorrect="off"
      spellcheck="false"
      aria-invalid={error ? 'true' : undefined}
      aria-describedby={infoOpen
        ? 'tmdb-key-hint tmdb-key-disclosure tmdb-key-error'
        : 'tmdb-key-hint tmdb-key-error'}
      bind:value={draft}
      onkeydown={handleKeydown}
    />
  </div>
  <label class="ps-check" for="tmdb-key-remember">
    <input
      id="tmdb-key-remember"
      type="checkbox"
      checked={remember}
      disabled={!canToggleRemember}
      aria-describedby="tmdb-key-remember-hint"
      onchange={handleRememberChange}
    />
    <span>Remember this token on this device</span>
  </label>
  <p class="hint" id="tmdb-key-remember-hint">
    {#if rememberedUntil !== null}
      Saved in this browser until {formatStoredDate(rememberedUntil)}. Uncheck to forget the saved
      copy, or choose Clear key.
    {:else}
      When on, the token is saved in this browser's local storage for up to 6 months; Clear key
      deletes it.
    {/if}
  </p>
  {#if keyState === 'active' || sessionDisabled}
    <label class="ps-check" for="tmdb-key-session-toggle">
      <input
        id="tmdb-key-session-toggle"
        type="checkbox"
        checked={sessionDisabled}
        aria-describedby="tmdb-key-session-hint"
        onchange={handleSessionToggle}
      />
      <span>Disable TMDB metadata for this session</span>
    </label>
    <p class="hint" id="tmdb-key-session-hint">
      Turns off TMDB lookups, posters, and film details on this page until you turn it back on or
      close the page. Your token stays active, and any saved copy is kept until Clear key or
      unchecking "Remember this token on this device".
    </p>
  {/if}
  <p class="hint" id="tmdb-key-hint">
    {#if variant === 'group'}
      To use TMDB posters, director, tagline, and synopsis for shared films, enter your own TMDB API Read
      Access Token. Sign in at themoviedb.org, open Account settings → API, apply for a developer key
      (choose personal use for your own non-commercial watchlists), and copy the API Read Access
      Token.
    {:else}
      To use TMDB posters, director/tagline/synopsis, and Runtime/Genres filters, enter your own TMDB API Read
      Access Token. Sign in at themoviedb.org, open Account settings → API, apply for a developer key
      (choose personal use for your own non-commercial watchlist), and copy the API Read Access Token.
    {/if}
    It is tied to your TMDB account and rate limit and is not shared with Project Shovel.
    <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener noreferrer"
      >Open TMDB API settings <span class="visually-hidden">(opens in a new tab)</span></a
    >. If you paste the v3 API Key instead of the API Read Access Token, TMDB will reject it here;
    paste the API Read Access Token (the long v4 token).
  </p>
  <div class="actions">
    <button type="button" class="primary" id="tmdb-key-submit" disabled={!canSubmit} onclick={submit}>
      Use TMDB token
    </button>
    <button
      type="button"
      class="secondary tmdb-key-panel__info-toggle"
      id="tmdb-key-info-toggle"
      aria-expanded={infoOpen ? 'true' : 'false'}
      aria-controls="tmdb-key-disclosure"
      aria-label="More information about TMDB token handling"
      onclick={toggleInfo}
    >
      <span class="tmdb-key-panel__info-circle" aria-hidden="true">?</span>
    </button>
    {#if keyState === 'transient'}
      <button type="button" class="secondary" id="tmdb-key-retry" onclick={onRetry}>
        Retry validation
      </button>
    {/if}
    {#if showClear}
      <button type="button" class="secondary" id="tmdb-key-clear" onclick={clear}>Clear key</button>
    {/if}
  </div>
  {#if showClear && showClearSavedMetadata}
    <label class="ps-check" for="tmdb-key-clear-metadata">
      <input
        id="tmdb-key-clear-metadata"
        type="checkbox"
        checked={clearSavedMetadata}
        onchange={handleClearSavedMetadataChange}
      />
      <span>Also clear saved watchlist metadata when I choose Clear key</span>
    </label>
  {/if}
  {#if keyState === 'validating'}
    <p class="hint" id="tmdb-key-status">Validating TMDB token…</p>
  {:else if keyState === 'active'}
    <p class="hint" id="tmdb-key-status">TMDB token is active for this page session.</p>
    {#if sessionDisabled}
      <p class="hint" id="tmdb-key-session-status">TMDB metadata is disabled for this session.</p>
    {/if}
  {:else if notice}
    <p class="hint" id="tmdb-key-notice">{notice}</p>
  {/if}
  {#if rememberNotice}
    <div class="confirm">
      <p id="tmdb-key-remember-notice">{rememberNotice}</p>
    </div>
  {/if}
  {#if requestCount > 0}
    <p class="hint" id="tmdb-key-request-count">TMDB requests made with this token: {requestCount}.</p>
  {/if}
  {#if requestWarning}
    <div class="confirm">
      <p id="tmdb-key-request-warning" role="note">{requestWarning}</p>
    </div>
  {/if}
  <p id="tmdb-key-error" class="field-error" hidden={!error}>{error ?? ''}</p>
  <p class="hint" id="tmdb-key-disclosure" hidden={!infoOpen}>
    Your TMDB API Read Access Token stays in this page's memory unless you tick "Remember this
    token on this device": then it is saved in this browser's local storage and expires after 6
    months; an expired copy is deleted the next time this page opens. Clear key or unchecking the
    box while the key is active deletes the saved copy immediately. It is sent only to
    api.themoviedb.org in an Authorization header — never logged or added to the URL. Any script running on this page (for
    example through an XSS flaw) could read a token held in memory or browser storage, so use your
    own token and clear it when finished. Project Shovel counts TMDB requests made with this token
    in this browser to show a usage total and a warning near TMDB's rate limits; that count is saved
    only with a remembered token. Once a token is accepted, TMDB metadata loads automatically unless
    you tick "Disable TMDB metadata for this session":
    {#if variant === 'group'}
      the titles and years of up to {maxFilms} matched shared films are sent to TMDB after a
      comparison; if more than {maxFilms} films match your threshold, no request is sent. Poster
      images load from the TMDB CDN (image.tmdb.org). Your watchlist CSV files stay in your browser;
      Project Shovel does not log these requests or store their contents.
    {:else}
      the titles and years of your 1–10 picks are sent to TMDB after you pick, and when you pick with
      Runtime or Genres selected, candidate film titles and years are checked in random order until
      enough matches are found. Each pick checks at most {TMDB_PICK_MAX_CANDIDATE_CHECKS} unchecked
      candidates, which can use up to about {TMDB_PICK_REQUEST_BUDGET.toLocaleString('en-US')} TMDB
      requests; choose Retry to continue checking after that. Poster images load from the TMDB CDN
      (image.tmdb.org). Your watchlist CSV stays in your browser. Runtime or Genres candidate results
      are saved in this browser for up to 6 months per watchlist: renaming your CSV to match the
      export name (letterboxd-USERNAME-DATE-TIME.csv) keys a separate cache per Letterboxd username,
      and other names such as watchlist.csv share one cache; Clear saved metadata or the Clear key
      option deletes them. Project Shovel does not log these requests.
    {/if}
  </p>
</section>

<style>
  .tmdb-key-panel__heading {
    font-size: var(--text-h3);
    line-height: var(--leading-snug);
    letter-spacing: var(--tracking-h3);
  }

  .tmdb-key-panel__info-toggle {
    width: var(--target-min);
    min-width: var(--target-min);
    padding: 0;
    background: transparent;
    border-color: transparent;
    font-family: var(--font-body);
    letter-spacing: var(--tracking-none);
  }

  button.tmdb-key-panel__info-toggle:hover:not(:disabled):not([aria-disabled='true']),
  button.tmdb-key-panel__info-toggle:active:not(:disabled):not([aria-disabled='true']) {
    background: transparent;
    border-color: transparent;
  }

  button.tmdb-key-panel__info-toggle:focus-visible {
    outline: none;
    box-shadow: none;
  }

  .tmdb-key-panel__info-circle {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: calc(var(--target-min) / 2);
    height: calc(var(--target-min) / 2);
    background: var(--color-surface-raised);
    border: var(--border-width) solid var(--color-border-control);
    border-radius: var(--radius-circle);
    font-size: var(--text-body);
    line-height: var(--leading-single);
  }

  button.tmdb-key-panel__info-toggle:hover .tmdb-key-panel__info-circle {
    background: var(--color-surface-hover);
    border-color: var(--color-border-control-hover);
  }

  button.tmdb-key-panel__info-toggle:focus-visible .tmdb-key-panel__info-circle {
    outline: var(--focus-ring-contrast-width) solid var(--color-focus-ring-contrast);
    outline-offset: var(--focus-ring-contrast-offset);
    box-shadow: var(--shadow-focus);
  }
</style>
