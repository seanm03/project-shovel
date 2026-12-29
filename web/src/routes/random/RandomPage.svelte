<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { focusElement, focusFirstResultHeading } from '../../lib/a11y/live';
  import AppShell from '../../lib/components/AppShell.svelte';
  import ErrorSummary from '../../lib/components/ErrorSummary.svelte';
  import ExportGuidance from '../../lib/components/ExportGuidance.svelte';
  import FileCard from '../../lib/components/FileCard.svelte';
  import FilmPoster from '../../lib/components/FilmPoster.svelte';
  import FilterPanel from '../../lib/components/FilterPanel.svelte';
  import Hero from '../../lib/components/Hero.svelte';
  import StatusRegion from '../../lib/components/StatusRegion.svelte';
  import TmdbKeyPanel from '../../lib/components/TmdbKeyPanel.svelte';
  import { createByokKeySession } from '../../lib/byok/byok-key-session.svelte';
  import {
    CoreError,
    MAX_FILE_BYTES,
    MAX_SAMPLE_COUNT,
    METADATA_BATCH_SIZE,
    METADATA_MAX_CANDIDATES,
    TMDB_PICK_MAX_CANDIDATE_CHECKS,
    TMDB_PICK_REQUEST_BUDGET,
    TMDB_RATE_LIMITED_LEAD,
    addMetadataSummaries,
    byokMetadataCapabilities,
    clearStoredWatchlist,
    clearStoredWatchlistMetadata,
    createCoreClient,
    createMetadataRuntime,
    emptyMetadataSummary,
    fileToBytes,
    formatStoredDate,
    isSafeLetterboxdUri,
    loadStoredWatchlist,
    loadStoredWatchlistMetadata,
    loadStoredWatchlistMetadataOverview,
    parseWatchlistCacheIdentity,
    saveStoredWatchlist,
    saveStoredWatchlistMetadata,
    type Capabilities,
    type CoreClient,
    type FilmMetadata,
    type Filters,
    type MetadataCandidate,
    type MetadataCapabilities,
    type MetadataEnrichFilm,
    type MetadataEnrichSummary,
    type MetadataMap,
    type RandomPickerOutput,
    type RandomRequestOptions,
    type ResultFilm,
    type StoredWatchlistMetadataSummary,
    type SummaryError,
    type WatchlistMetadataResolution,
    type WatchlistStats,
  } from '../../lib/core';
  import { buildRandomCsv, downloadCsv, RANDOM_EXPORT_FILENAME } from '../../lib/export/csv';
  import {
    metadataMatchesRuntimeGenres,
    parseRuntimeField,
    parseYearField,
    type RuntimeGenreConstraint,
  } from '../../lib/metadata/filters';
  import {
    isMetadataFeatureEnabled,
    METADATA_DISABLED_NOTICE,
  } from '../../lib/metadata/availability';
  import {
    retryAfterSeconds,
    retryDeadline,
    retryRemaining,
    retryWaitText,
  } from '../../lib/metadata/retry';

  let { client = createCoreClient() }: { client?: CoreClient } = $props();

  const DEFAULT_REQUIRE_KNOWN_YEAR = true;

  let file = $state<File | null>(null);
  let bytes = $state<Uint8Array | null>(null);
  let status = $state<'idle' | 'reading' | 'ready' | 'error'>('idle');
  let stats = $state<WatchlistStats | null>(null);
  let fileError = $state<string | null>(null);
  let confirmed = $state(false);
  let yearFrom = $state<string | number | null>('');
  let yearTo = $state<string | number | null>('');
  let requireKnownYear = $state(DEFAULT_REQUIRE_KNOWN_YEAR);
  let runtimeMin = $state<string | number | null>('');
  let runtimeMax = $state<string | number | null>('');
  let selectedGenres = $state<number[]>([]);
  let genresOpen = $state(false);
  let sampleCount = $state<number | undefined>(1);
  let picking = $state(false);
  let output = $state<RandomPickerOutput | null>(null);
  let errors = $state<SummaryError[]>([]);
  let statusMessage = $state('');
  let filteredCount = $state<number | null>(null);
  let filterCountAnnounced = false;
  let filterCountToken = 0;
  let suppressFilterCountNotice = false;
  let lastFilterSummary: string | null = null;
  let fileToken = 0;
  let fileController: AbortController | null = null;
  let filterController: AbortController | null = null;
  let pickController: AbortController | null = null;

  let serverCapabilities = $state<Capabilities | undefined>(undefined);
  let metadataCapabilityLoaded = $state(false);
  const keySession = createByokKeySession({
    enabled: () => isByokMetadata,
    matcher: () => client.tmdbMatcher,
    acceptedMessage:
      'TMDB token accepted. TMDB posters, director, tagline, synopsis, and Runtime/Genres filters are now available for this page.',
    onStatus: (message) => {
      statusMessage = message;
    },
    onKeyError: (message) => {
      errors =
        message === null
          ? errors.filter((error) => error.id !== 'tmdb-key-input')
          : [{ id: 'tmdb-key-input', text: message }];
    },
    onBeforeTokenCheck: () => {
      invalidateCandidate(true, true);
      candidateEnrichKey = null;
      clearResultsState();
      genresOpen = false;
    },
    onCleared: () => {
      invalidateCandidate(true, true);
      candidateWanted = false;
      candidateEnrichKey = null;
      clearResultsState();
      genresOpen = false;
      cancelFilterCount();
      suppressFilterCountNotice = true;
    },
    onAuthFailure: () => {
      const keepWanted = metadataMode === 'byok' ? candidateWanted : false;
      invalidateCandidate(true, true);
      candidateWanted = keepWanted;
      candidateEnrichKey = null;
      clearResultsState();
      genresOpen = false;
      cancelFilterCount();
      suppressFilterCountNotice = true;
    },
    onAccepted: () => {
      hydrateCandidateCacheFromStorage();
      if (output) {
        void enrichPickedResults();
      }
    },
  });
  const keyState = $derived(keySession.keyState);
  const keyError = $derived(keySession.keyError);
  const keyNotice = $derived(keySession.keyNotice);
  const rememberToken = $derived(keySession.rememberToken);
  const metadataDisabled = $derived(keySession.sessionDisabled);
  const rememberedUntil = $derived(keySession.rememberedUntil);
  const rememberNotice = $derived(keySession.rememberNotice);
  const tmdbRequestCount = $derived(keySession.requestCount);
  const tmdbRequestWarning = $derived(keySession.requestWarning);
  let watchlistCacheSavedAt = $state<number | null>(null);
  let watchlistCacheRestored = $state(false);
  let watchlistCacheNotice = $state<string | null>(null);
  let candidateWanted = $state(false);
  let candidateFilms: MetadataCandidate[] = [];
  let resultsMetadata = $state<MetadataMap>({});
  let resultsMetadataLoading = $state(false);
  let resultsMetadataError = $state<string | null>(null);
  let resultsMetadataToken = 0;
  let resultsMetadataController: AbortController | null = null;
  let candidateMetadata = $state<MetadataMap>({});
  let candidateStatus = $state<'idle' | 'loading' | 'complete' | 'partial' | 'error'>('idle');
  let candidateSummary = $state<MetadataEnrichSummary>(emptyMetadataSummary());
  let candidateTotal = $state(0);
  let candidateProcessed = $state(0);
  let candidateNotice = $state<string | null>(null);
  let candidateController: AbortController | null = null;
  let candidateToken = 0;
  let candidateEnrichKey = $state<string | null>(null);
  let candidateResume: {
    offset: number;
    summary: MetadataEnrichSummary;
    processed: number;
    total: number;
  } | null = null;
  let metadataVersion = $state(0);
  let candidateRetryNotBefore = 0;
  let resultsRetryNotBefore = 0;
  let candidateExhausted = $state(false);
  let candidateMatchCount = $state(0);
  let lastLazyPickAttempt: { moveFocus: boolean; prefix: string } | null = null;
  let pendingLazyRetry: { moveFocus: boolean; prefix: string } | null = null;
  let candidateListKey: string | null = null;
  let candidateCache = new Map<string, MetadataEnrichFilm>();
  let storedMetadataCaches = $state<StoredWatchlistMetadataSummary[]>([]);
  let metadataCacheFailure = $state(false);
  let metadataCacheCleared = $state(false);
  let clearSavedMetadataOnKeyClear = $state(false);

  const metadataRuntime = $derived(createMetadataRuntime(client, serverCapabilities));
  const metadataMode = $derived(metadataRuntime.mode);
  const isByokMetadata = $derived(metadataMode === 'byok');
  const isServerMetadata = $derived(metadataMode === 'server');
  const metadataBuildDisabled = !isMetadataFeatureEnabled();

  onMount(() => {
    if (client.runsLocally) {
      void restoreCachedWatchlist();
    }
    if (isByokMetadata) {
      keySession.restoreRememberedToken();
      refreshMetadataCacheOverview();
    }
    let cancelled = false;
    void (async () => {
      try {
        const capabilities = await client.capabilities();
        if (!cancelled) {
          serverCapabilities = capabilities;
        }
      } catch {
        if (!cancelled) {
          serverCapabilities = undefined;
        }
      } finally {
        if (!cancelled) {
          metadataCapabilityLoaded = true;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  });

  onDestroy(() => {
    fileController?.abort();
    filterController?.abort();
    pickController?.abort();
    keySession.dispose();
    resultsMetadataController?.abort();
    candidateController?.abort();
    client.dispose?.();
  });

  const needsConfirmation = $derived(Boolean(stats?.requires_confirmation));
  const confirmedOk = $derived(!needsConfirmation || confirmed);
  const hasFilms = $derived(stats !== null && stats.unique_film_count > 0);
  const validSampleCount = $derived.by(() => {
    const count = Number(sampleCount);
    return Number.isInteger(count) && count >= 1 && count <= MAX_SAMPLE_COUNT ? count : null;
  });
  const sampleAtMin = $derived(validSampleCount === 1);
  const sampleAtMax = $derived(validSampleCount === MAX_SAMPLE_COUNT);
  const heroSubtitle = $derived(
    client.runsLocally
      ? 'Upload one watchlist CSV exported from Letterboxd. The draw happens in your browser and nothing is uploaded; your latest watchlist can be saved in this browser.'
      : 'Upload one watchlist CSV exported from Letterboxd. The file is sent to the configured application service for this draw.',
  );
  const watchlistCacheHint = $derived.by(() => {
    if (!client.runsLocally) {
      return null;
    }
    if (status !== 'ready') {
      return watchlistCacheNotice;
    }
    if (watchlistCacheNotice) {
      return watchlistCacheNotice;
    }
    if (watchlistCacheSavedAt === null) {
      return null;
    }
    const date = formatStoredDate(watchlistCacheSavedAt);
    return watchlistCacheRestored
      ? `Loaded from saved watchlist (saved ${date}). Upload a newer export to replace it, or choose Remove file to delete the saved watchlist copy.`
      : `Saved in this browser (saved ${date}). Upload a newer export to replace it, or choose Remove file to delete the saved watchlist copy.`;
  });
  const metadataCapability = $derived<MetadataCapabilities | undefined>(
    metadataMode === 'byok'
      ? byokMetadataCapabilities(keyState === 'active' && !metadataDisabled)
      : metadataRuntime.capabilities,
  );
  const metadataEnabled = $derived(metadataCapability?.enabled === true);
  const metadataMaxFilms = $derived(metadataCapability?.max_films ?? METADATA_MAX_CANDIDATES);
  const metadataBatchSize = $derived(
    Math.max(1, metadataCapability?.batch_size ?? METADATA_BATCH_SIZE),
  );
  const metadataUnavailableNotice = $derived(
    metadataCapabilityLoaded && metadataMode === 'none' && (metadataBuildDisabled || !client.runsLocally),
  );
  const hasCandidateMetadata = $derived(Object.keys(candidateMetadata).length > 0);
  const candidateReady = $derived(
    metadataEnabled && candidateStatus === 'complete' && candidateExhausted && hasCandidateMetadata,
  );
  const runtimeControlsEnabled = $derived(metadataEnabled);
  const candidateLoading = $derived(candidateStatus === 'loading');
  const metadataSelectionPending = $derived(
    String(runtimeMin ?? '').trim() !== '' ||
      String(runtimeMax ?? '').trim() !== '' ||
      selectedGenres.length > 0,
  );
  const canPick = $derived(
    status === 'ready' &&
      stats !== null &&
      hasFilms &&
      confirmedOk &&
      !picking &&
      filteredCount !== 0 &&
      !(candidateLoading && metadataSelectionPending),
  );
  const metadataFilterDisclosure = $derived(
    isByokMetadata
      ? `Runtime or Genres filters check candidate films (after your year filters) directly from your browser to TMDB using your token when you press Pick for me. Films are checked in random order and stop once enough matches are found. Each pick checks at most ${TMDB_PICK_MAX_CANDIDATE_CHECKS} unchecked films, which can use up to about ${TMDB_PICK_REQUEST_BUDGET.toLocaleString('en-US')} TMDB requests (usually 1–3 per film); choose Retry to continue checking after that. Checked results are cached for this watchlist and saved in this browser's local storage for up to 6 months so later picks and updated watchlists can reuse them (filenames following the Letterboxd export pattern get a separate cache per username; other names share one cache); clear them with Clear saved metadata or the Clear key option. Project Shovel does not log these requests.`
      : `Runtime or Genres filters send those candidate film titles and years (up to ${metadataMaxFilms}) through this site's API to TMDB when you press Pick for me. Nothing is stored or logged.`,
  );
  const metadataFilterUnavailable = $derived.by(() => {
    if (runtimeControlsEnabled) {
      return null;
    }
    if (!metadataEnabled) {
      if (isByokMetadata && metadataDisabled) {
        return 'TMDB metadata is turned off for this session. Turn it back on in the TMDB key panel to use runtime and genre filters.';
      }
      return keyState === 'validating'
        ? 'Verifying your TMDB token before runtime and genre filters become available.'
        : 'Enter your TMDB API Read Access Token to use runtime and genre filters.';
    }
    return 'Runtime and genre filters require TMDB metadata.';
  });
  // The build-disabled hint (`#metadata-disabled-notice`) is the single notice surface in
  // that mode; the fallback only explains an HTTP server without metadata enabled.
  const metadataFilterFallbackNotice = $derived(
    !metadataBuildDisabled && metadataUnavailableNotice
      ? 'Runtime and genre filters require the optional metadata service, which is not enabled on this server.'
      : null,
  );
  const metadataLoadingText = $derived(
    isByokMetadata
      ? `Checking TMDB metadata… ${candidateProcessed} of ${candidateTotal > 0 ? candidateTotal : '…'} candidate films checked${candidateMatchCount > 0 ? `; ${candidateMatchCount} match your filters` : ''}. This pick checks up to ${TMDB_PICK_MAX_CANDIDATE_CHECKS} unchecked films (up to about ${TMDB_PICK_REQUEST_BUDGET.toLocaleString('en-US')} TMDB requests).`
      : `Enriching metadata… ${candidateProcessed} of ${candidateTotal > 0 ? candidateTotal : '…'} candidate films.`,
  );
  const hasActiveFilters = $derived(
    String(yearFrom ?? '').trim() !== '' ||
      String(yearTo ?? '').trim() !== '' ||
      requireKnownYear !== DEFAULT_REQUIRE_KNOWN_YEAR ||
      String(runtimeMin ?? '').trim() !== '' ||
      String(runtimeMax ?? '').trim() !== '' ||
      selectedGenres.length > 0,
  );
  const csvFilterKey = $derived(
    JSON.stringify({
      yearFrom,
      yearTo,
      requireKnownYear,
      yearMin: stats?.year_min ?? null,
      yearMax: stats?.year_max ?? null,
    }),
  );
  const watchlistCacheIdentity = $derived(file ? parseWatchlistCacheIdentity(file.name) : null);
  const currentStoredMetadata = $derived(
    watchlistCacheIdentity
      ? (storedMetadataCaches.find((cache) => cache.id === watchlistCacheIdentity.id) ?? null)
      : null,
  );
  const savedMetadataEntryCount = $derived(
    storedMetadataCaches.reduce((total, cache) => total + cache.entryCount, 0),
  );
  const metadataCacheHint = $derived.by(() => {
    if (!isByokMetadata || !client.runsLocally) {
      return null;
    }
    if (metadataCacheFailure) {
      return 'TMDB metadata could not be saved in this browser (storage is full or unavailable). It stays cached for this visit.';
    }
    if (metadataCacheCleared) {
      return 'Saved watchlist metadata cleared from this browser.';
    }
    if (storedMetadataCaches.length === 0) {
      return null;
    }
    const current = currentStoredMetadata;
    if (current && current.entryCount > 0) {
      const films = current.entryCount === 1 ? 'film' : 'films';
      const caches = storedMetadataCaches.length === 1 ? 'cache' : 'caches';
      return `Saved TMDB metadata for this watchlist (${current.entryCount} checked ${films}, updated ${formatStoredDate(current.updatedAt)}). ${storedMetadataCaches.length} watchlist metadata ${caches} stored in this browser; kept for up to 6 months after each update.`;
    }
    const films = savedMetadataEntryCount === 1 ? 'film' : 'films';
    const caches =
      storedMetadataCaches.length === 1
        ? '1 watchlist metadata cache'
        : `${storedMetadataCaches.length} watchlist metadata caches`;
    return `Saved ${caches} in this browser (${savedMetadataEntryCount} checked ${films}); kept for up to 6 months after each update.`;
  });

  function stepSample(delta: number) {
    const raw = Number(sampleCount);
    const base =
      validSampleCount ?? (Number.isFinite(raw) && raw > MAX_SAMPLE_COUNT ? MAX_SAMPLE_COUNT : 1);
    sampleCount = Math.min(MAX_SAMPLE_COUNT, Math.max(1, base + delta));
  }

  function fieldError(id: string): string | undefined {
    return errors.find((error) => error.id === id)?.text;
  }

  function resetFilterCount() {
    filteredCount = null;
    filterCountAnnounced = false;
    suppressFilterCountNotice = false;
    lastFilterSummary = null;
    filterCountToken += 1;
    filterController?.abort();
    filterController = null;
  }

  function cancelFilterCount(): void {
    filterCountToken += 1;
    filterController?.abort();
    filterController = null;
  }

  function metadataRequestMap(): MetadataMap | undefined {
    return candidateReady && hasCandidateMetadata ? candidateMetadata : undefined;
  }

  async function refreshFilterCount() {
    if (!file || !bytes || !stats || status !== 'ready') {
      return;
    }
    const { filters, validation } = buildFilters();
    if (validation.length > 0) {
      filteredCount = null;
      return;
    }
    const token = ++filterCountToken;
    filterController?.abort();
    const controller = new AbortController();
    filterController = controller;
    try {
      const count = await client.countEligible(
        { filename: file.name, bytes },
        Object.keys(filters).length > 0 ? filters : undefined,
        controller.signal,
        metadataRequestMap(),
      );
      if (token !== filterCountToken || controller.signal.aborted) {
        return;
      }
      filteredCount = count;
      const filtersActive =
        String(yearFrom ?? '').trim() !== '' ||
        String(yearTo ?? '').trim() !== '' ||
        filters.runtime_from !== undefined ||
        filters.runtime_to !== undefined ||
        (filters.genres !== undefined && filters.genres.length > 0);
      const suppressed = suppressFilterCountNotice;
      suppressFilterCountNotice = false;
      const summary =
        count === 0
          ? 'No films match these filters.'
          : `${count} of ${stats.unique_film_count} film(s) match your filters.`;
      // Token validation and in-flight candidate metadata make the count
      // transient (metadata constraints are not applied yet); do not let it
      // overwrite validation, accepted-token, or request-meter announcements.
      const transient = keyState === 'validating' || (candidateLoading && metadataSelectionPending);
      if (!transient) {
        // Only a changed summary may replace the single live region.
        if (
          !suppressed &&
          (filterCountAnnounced || filtersActive) &&
          stats &&
          summary !== lastFilterSummary
        ) {
          statusMessage = summary;
        }
        lastFilterSummary = summary;
      }
      filterCountAnnounced = true;
    } catch (error) {
      if (error instanceof CoreError && error.code === 'CANCELLED') {
        return;
      }
      if (token === filterCountToken) {
        filteredCount = null;
      }
    }
  }

  $effect(() => {
    const ready = status === 'ready' && stats !== null && bytes !== null && file !== null;
    void [
      status,
      stats,
      bytes,
      file,
      yearFrom,
      yearTo,
      requireKnownYear,
      runtimeMin,
      runtimeMax,
      selectedGenres.join(','),
      metadataVersion,
      candidateReady,
    ];
    if (!ready) {
      filteredCount = null;
      return;
    }
    const timer = setTimeout(() => {
      void refreshFilterCount();
    }, 120);
    return () => clearTimeout(timer);
  });

  function clearRuntimeSelection() {
    runtimeMin = '';
    runtimeMax = '';
    selectedGenres = [];
    errors = errors.filter((error) => !['runtime-min', 'runtime-max'].includes(error.id));
  }

  function abortCandidateWork() {
    candidateToken += 1;
    candidateController?.abort();
    candidateController = null;
  }

  function clearCandidateCache() {
    candidateCache = new Map();
    candidateMetadata = {};
    candidateSummary = emptyMetadataSummary();
    candidateTotal = 0;
    candidateProcessed = 0;
    candidateMatchCount = 0;
    candidateFilms = [];
    candidateListKey = null;
    candidateExhausted = false;
    candidateResume = null;
    metadataVersion += 1;
  }

  // Clears visible scan progress for the current candidate set while keeping
  // the in-memory lookup cache for this watchlist.
  function resetByokCandidateView() {
    candidateStatus = 'idle';
    candidateNotice = null;
    candidateResume = null;
    candidateRetryNotBefore = 0;
    candidateSummary = emptyMetadataSummary();
    candidateTotal = 0;
    candidateProcessed = 0;
    candidateMatchCount = 0;
    candidateFilms = [];
    candidateListKey = null;
    candidateExhausted = false;
    metadataVersion += 1;
  }

  function invalidateCandidate(clearMetadata: boolean, clearSelections = true) {
    const dropCache = clearMetadata || !isByokMetadata;
    abortCandidateWork();
    candidateStatus = 'idle';
    candidateNotice = null;
    candidateResume = null;
    candidateRetryNotBefore = 0;
    if (dropCache) {
      clearCandidateCache();
    } else {
      resetByokCandidateView();
    }
    if (clearSelections) {
      clearRuntimeSelection();
      candidateWanted = false;
    }
  }

  function parsedRuntimeGenreConstraint(): RuntimeGenreConstraint | null {
    const from = parseRuntimeField(runtimeMin);
    const to = parseRuntimeField(runtimeMax);
    if (from === 'invalid' || to === 'invalid') {
      return null;
    }
    return {
      runtimeFrom: typeof from === 'number' ? from : null,
      runtimeTo: typeof to === 'number' ? to : null,
      genres: [...selectedGenres].sort((a, b) => a - b),
    };
  }

  function recomputeCandidateSummary(): void {
    const summary = emptyMetadataSummary();
    let checked = 0;
    for (const film of candidateFilms) {
      const cached = candidateCache.get(film.key);
      if (!cached || cached.status === 'error') {
        continue;
      }
      checked += 1;
      summary[cached.status] += 1;
    }
    candidateSummary = summary;
    candidateProcessed = checked;
  }

  function recomputeCandidateMatchCount(): void {
    const constraint = parsedRuntimeGenreConstraint();
    if (constraint === null) {
      candidateMatchCount = 0;
      return;
    }
    let count = 0;
    for (const film of candidateFilms) {
      const cached = candidateCache.get(film.key);
      if (
        cached?.status === 'matched' &&
        cached.metadata &&
        metadataMatchesRuntimeGenres(cached.metadata, constraint)
      ) {
        count += 1;
      }
    }
    candidateMatchCount = count;
  }

  function cacheCandidateResolutions(films: MetadataEnrichFilm[]): boolean {
    let hadError = false;
    let metadataChanged = false;
    const nextMetadata: MetadataMap = { ...candidateMetadata };
    for (const film of films) {
      if (film.status === 'error') {
        hadError = true;
        continue;
      }
      candidateCache.set(film.key, film);
      if (film.status === 'matched' && film.metadata) {
        nextMetadata[film.key] = film.metadata;
        metadataChanged = true;
      }
    }
    if (metadataChanged) {
      candidateMetadata = nextMetadata;
      metadataVersion += 1;
    }
    recomputeCandidateSummary();
    recomputeCandidateMatchCount();
    persistCandidateResolutions(films);
    return hadError;
  }

  function refreshMetadataCacheOverview(): void {
    if (!isByokMetadata || !client.runsLocally) {
      storedMetadataCaches = [];
      return;
    }
    storedMetadataCaches = loadStoredWatchlistMetadataOverview().caches;
  }

  function hydrateCandidateCacheFromStorage(): void {
    refreshMetadataCacheOverview();
    if (!isByokMetadata || !client.runsLocally || !file) {
      return;
    }
    const stored = loadStoredWatchlistMetadata(parseWatchlistCacheIdentity(file.name));
    if (!stored) {
      return;
    }
    const nextMetadata: MetadataMap = { ...candidateMetadata };
    let changed = false;
    for (const [key, entry] of Object.entries(stored.entries)) {
      if (!candidateCache.has(key)) {
        changed = true;
      }
      candidateCache.set(key, {
        key,
        title: '',
        year: null,
        status: entry.status,
        metadata: entry.metadata,
      });
      if (entry.status === 'matched' && entry.metadata) {
        nextMetadata[key] = entry.metadata;
        changed = true;
      }
    }
    if (changed) {
      candidateMetadata = nextMetadata;
      metadataVersion += 1;
      recomputeCandidateSummary();
      recomputeCandidateMatchCount();
    }
  }

  function persistCandidateResolutions(films: MetadataEnrichFilm[]): void {
    if (!isByokMetadata || !client.runsLocally || !file) {
      return;
    }
    const resolutions: WatchlistMetadataResolution[] = films
      .filter((film) => film.status !== 'error')
      .map((film) => ({
        key: film.key,
        status: film.status,
        metadata: film.status === 'matched' ? film.metadata : null,
      }));
    if (resolutions.length === 0) {
      return;
    }
    const saved = saveStoredWatchlistMetadata(
      parseWatchlistCacheIdentity(file.name),
      resolutions,
    );
    if (saved.ok) {
      storedMetadataCaches = saved.caches;
      metadataCacheFailure = false;
      metadataCacheCleared = false;
    } else {
      metadataCacheFailure = true;
    }
  }

  function clearSavedMetadata(): void {
    clearStoredWatchlistMetadata();
    storedMetadataCaches = [];
    metadataCacheFailure = false;
    metadataCacheCleared = true;
    statusMessage = 'Saved watchlist metadata cleared from this browser.';
    void tick().then(() => focusElement('random-metadata-cache-status'));
  }

  function handleKeyClear(): void {
    const alsoClearMetadata = clearSavedMetadataOnKeyClear;
    clearSavedMetadataOnKeyClear = false;
    if (alsoClearMetadata) {
      clearStoredWatchlistMetadata();
      storedMetadataCaches = [];
      metadataCacheFailure = false;
      metadataCacheCleared = false;
    }
    keySession.handleKeyClear();
    if (alsoClearMetadata) {
      statusMessage =
        'TMDB token cleared from this page. Saved watchlist metadata was also cleared from this browser.';
    }
  }

  function shuffledCandidates(items: MetadataCandidate[]): MetadataCandidate[] {
    const copy = [...items];
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const left = copy[i]!;
      const right = copy[j]!;
      copy[i] = right;
      copy[j] = left;
    }
    return copy;
  }

  function cancelResultsEnrichment() {
    resultsMetadataToken += 1;
    resultsMetadataController?.abort();
    resultsMetadataController = null;
    resultsMetadataLoading = false;
  }

  function clearResultsState() {
    cancelResultsEnrichment();
    resultsMetadata = {};
    resultsMetadataError = null;
    resultsRetryNotBefore = 0;
  }

  function resetMetadataLifecycle() {
    invalidateCandidate(true, true);
    candidateWanted = false;
    candidateEnrichKey = null;
    clearResultsState();
    genresOpen = false;
  }

  function metadataActiveNow(): boolean {
    return (
      metadataMode === 'server' ||
      (metadataMode === 'byok' && keyState === 'active' && !metadataDisabled)
    );
  }

  function mergeEnrichedFilms(
    films: MetadataEnrichFilm[],
    target: 'candidate' | 'results',
  ) {
    const next: MetadataMap = target === 'candidate' ? { ...candidateMetadata } : { ...resultsMetadata };
    for (const film of films) {
      if (film.status === 'matched' && film.metadata) {
        next[film.key] = film.metadata;
      }
    }
    if (target === 'candidate') {
      candidateMetadata = next;
      metadataVersion += 1;
    } else {
      resultsMetadata = next;
    }
  }

  function parseLimitDetails(details: string[]): { limit?: number; candidates?: number } {
    const output: { limit?: number; candidates?: number } = {};
    for (const detail of details) {
      if (detail.startsWith('limit=')) {
        const value = Number(detail.slice('limit='.length));
        if (Number.isFinite(value)) {
          output.limit = value;
        }
      }
      if (detail.startsWith('candidates=')) {
        const value = Number(detail.slice('candidates='.length));
        if (Number.isFinite(value)) {
          output.candidates = value;
        }
      }
    }
    return output;
  }

  function candidateErrorNotice(error: unknown): string {
    const code = error instanceof CoreError ? error.code : '';
    if (code === 'METADATA_LIMIT_EXCEEDED') {
      const details = parseLimitDetails(error instanceof CoreError ? error.details : []);
      const limit = details.limit ?? metadataMaxFilms;
      const candidates =
        details.candidates !== undefined ? ` (${details.candidates} match your filters)` : '';
      return `Metadata enrichment is limited to ${limit} candidate films${candidates}. Narrow your filters, for example by year, then retry.`;
    }
    if (code === 'RATE_LIMITED') {
      return `${TMDB_RATE_LIMITED_LEAD}${retryWaitText(retryAfterSeconds(error))} Retry to load metadata before picking with Runtime and genre filters.`;
    }
    if (code === 'CANCELLED') {
      return 'Metadata enrichment was cancelled. Retry to load metadata before picking with Runtime and genre filters.';
    }
    if (code === 'API_UNAVAILABLE' || code === 'METADATA_UNAVAILABLE' || code === 'UPSTREAM_TIMEOUT') {
      return 'The metadata service could not be reached. Retry to load metadata before picking with Runtime and genre filters.';
    }
    const message =
      error instanceof CoreError && error.message
        ? error.message
        : 'Metadata enrichment could not be completed.';
    return `${message} Retry to load metadata before picking with Runtime and genre filters.`;
  }

  function failCandidateEnrichment(
    error: unknown,
    offset: number,
    summaryBefore: MetadataEnrichSummary,
    processedBefore: number,
    total: number,
  ) {
    if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
      keySession.handleMetadataAuthFailure();
      return;
    }
    candidateStatus = 'error';
    candidateSummary = summaryBefore;
    candidateProcessed = processedBefore;
    candidateTotal = total;
    candidateNotice = candidateErrorNotice(error);
    candidateRetryNotBefore = retryDeadline(error);
    candidateResume = { offset, summary: { ...summaryBefore }, processed: processedBefore, total };
    candidateController = null;
  }

  function candidateRequestStopped(
    token: number,
    controller: AbortController,
    offset: number,
    summary: MetadataEnrichSummary,
    processed: number,
    total: number,
  ): boolean {
    if (token !== candidateToken) {
      return true;
    }
    if (controller.signal.aborted) {
      failCandidateEnrichment(
        new CoreError('CANCELLED', 'Cancelled.'),
        offset,
        summary,
        processed,
        total,
      );
      return true;
    }
    return false;
  }

  function handleCandidateRequestError(
    token: number,
    error: unknown,
    offset: number,
    summary: MetadataEnrichSummary,
    processed: number,
    total: number,
  ): void {
    if (token !== candidateToken) {
      return;
    }
    if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
      keySession.handleMetadataAuthFailure();
      return;
    }
    failCandidateEnrichment(error, offset, summary, processed, total);
  }

  function failCandidateBatch(
    offset: number,
    summaryBefore: MetadataEnrichSummary,
    processedBefore: number,
    total: number,
  ): void {
    candidateStatus = 'partial';
    candidateNotice =
      'Some film details could not be loaded. Retry to load metadata before picking with Runtime and genre filters.';
    candidateResume = {
      offset,
      summary: { ...summaryBefore },
      processed: processedBefore,
      total,
    };
    candidateSummary = summaryBefore;
    candidateProcessed = processedBefore;
    candidateTotal = total;
    candidateController = null;
  }

  function clearProgrammaticSelection(): void {
    clearRuntimeSelection();
    candidateWanted = false;
  }

  function completeCandidateEnrichment(summary: MetadataEnrichSummary, total: number): void {
    candidateProcessed = total;
    candidateExhausted = true;
    candidateStatus = 'complete';
    candidateNotice = null;
    candidateController = null;
    metadataVersion += 1;
    if (summary.matched === 0) {
      clearProgrammaticSelection();
    }
  }

  function candidateBatchFailed(response: {
    summary: MetadataEnrichSummary;
    films: MetadataEnrichFilm[];
  }): boolean {
    return response.summary.error > 0 || response.films.some((film) => film.status === 'error');
  }

  interface LazyPickCandidateOutcome {
    kind: 'matched' | 'csv-fallback' | 'failed';
    pickMetadata?: MetadataMap;
    matchedKeys?: string[];
    checked?: number;
    total?: number;
    exhausted?: boolean;
  }

  function candidateStopState(
    token: number,
    controller: AbortController,
  ): 'stale' | 'cancelled' | null {
    if (token !== candidateToken) {
      return 'stale';
    }
    if (controller.signal.aborted) {
      return 'cancelled';
    }
    return null;
  }

  function setLazyScanCancelled(): void {
    candidateStatus = 'error';
    candidateNotice =
      'Metadata enrichment was cancelled. Retry to load metadata before picking with Runtime and genre filters.';
    candidateRetryNotBefore = 0;
    candidateController = null;
  }

  function cachedCandidateMatches(
    candidate: MetadataCandidate,
    constraint: RuntimeGenreConstraint,
  ): FilmMetadata | null {
    const cached = candidateCache.get(candidate.key);
    if (cached?.status !== 'matched' || !cached.metadata) {
      return null;
    }
    return metadataMatchesRuntimeGenres(cached.metadata, constraint) ? cached.metadata : null;
  }

  async function runByokLazyPick(
    token: number,
    controller: AbortController,
    csvFilters: Filters,
    targetCount: number,
  ): Promise<LazyPickCandidateOutcome> {
    const transport = keySession.ensureByokTransport();
    if (!transport || !client.listMetadataCandidates || !file || !bytes) {
      candidateStatus = 'error';
      candidateNotice = candidateErrorNotice(
        new CoreError('METADATA_UNAVAILABLE', 'TMDB metadata is unavailable.'),
      );
      candidateRetryNotBefore = 0;
      candidateController = null;
      return { kind: 'failed' };
    }
    try {
      if (candidateListKey !== csvFilterKey) {
        const list = await client.listMetadataCandidates(
          { filename: file.name, bytes },
          Object.keys(csvFilters).length > 0 ? csvFilters : undefined,
          controller.signal,
        );
        const stopped = candidateStopState(token, controller);
        if (stopped !== null) {
          if (stopped === 'cancelled') {
            setLazyScanCancelled();
          }
          return { kind: 'failed' };
        }
        candidateFilms = list.films;
        candidateListKey = csvFilterKey;
        candidateTotal = list.total_candidates;
        candidateExhausted = false;
        recomputeCandidateSummary();
        recomputeCandidateMatchCount();
      }
      if (candidateFilms.length === 0) {
        candidateSummary = emptyMetadataSummary();
        candidateProcessed = 0;
        candidateMatchCount = 0;
        candidateExhausted = true;
        candidateStatus = 'complete';
        candidateNotice = null;
        candidateRetryNotBefore = 0;
        candidateController = null;
        metadataVersion += 1;
        clearProgrammaticSelection();
        return { kind: 'csv-fallback' };
      }
      const constraint = parsedRuntimeGenreConstraint();
      if (constraint === null) {
        candidateStatus = 'idle';
        candidateController = null;
        return { kind: 'failed' };
      }
      const order = shuffledCandidates(candidateFilms);
      const matchedKeys: string[] = [];
      const pickMetadata: MetadataMap = {};
      let index = 0;
      let lookahead = 1;
      let uncheckedChecked = 0;
      while (matchedKeys.length < targetCount && index < order.length) {
        const stopped = candidateStopState(token, controller);
        if (stopped !== null) {
          if (stopped === 'cancelled') {
            setLazyScanCancelled();
          }
          return { kind: 'failed' };
        }
        while (index < order.length && matchedKeys.length < targetCount) {
          const candidate = order[index]!;
          if (!candidateCache.has(candidate.key)) {
            break;
          }
          index += 1;
          const metadata = cachedCandidateMatches(candidate, constraint);
          if (metadata) {
            matchedKeys.push(candidate.key);
            pickMetadata[candidate.key] = metadata;
          }
        }
        if (matchedKeys.length >= targetCount || index >= order.length) {
          break;
        }
        const remainingBudget = TMDB_PICK_MAX_CANDIDATE_CHECKS - uncheckedChecked;
        if (remainingBudget <= 0) {
          break;
        }
        const remainingNeed = targetCount - matchedKeys.length;
        const window = Math.min(Math.max(remainingNeed, lookahead), remainingBudget);
        const run: MetadataCandidate[] = [];
        while (
          index < order.length &&
          run.length < window &&
          !candidateCache.has(order[index]!.key)
        ) {
          run.push(order[index]!);
          index += 1;
        }
        if (run.length === 0) {
          continue;
        }
        uncheckedChecked += run.length;
        const response = await transport.enrichItems({ items: run }, { signal: controller.signal });
        const stoppedAfterFetch = candidateStopState(token, controller);
        if (stoppedAfterFetch !== null) {
          if (stoppedAfterFetch === 'cancelled') {
            setLazyScanCancelled();
          }
          return { kind: 'failed' };
        }
        const hadError = cacheCandidateResolutions(response.films);
        if (hadError) {
          candidateStatus = 'partial';
          candidateNotice =
            'Some film details could not be loaded. Retry to load metadata before picking with Runtime and genre filters.';
          candidateRetryNotBefore = 0;
          candidateController = null;
          return { kind: 'failed' };
        }
        let runMatchedFilter = false;
        for (const candidate of run) {
          const metadata = cachedCandidateMatches(candidate, constraint);
          if (metadata) {
            runMatchedFilter = true;
          }
          if (metadata && matchedKeys.length < targetCount) {
            matchedKeys.push(candidate.key);
            pickMetadata[candidate.key] = metadata;
          }
        }
        lookahead = runMatchedFilter ? 1 : Math.min(4, lookahead * 2);
      }
      const exhausted = index >= order.length;
      recomputeCandidateSummary();
      recomputeCandidateMatchCount();
      if (!exhausted && matchedKeys.length < targetCount && uncheckedChecked >= TMDB_PICK_MAX_CANDIDATE_CHECKS) {
        candidateExhausted = false;
        candidateStatus = 'error';
        candidateNotice = `Checked ${candidateProcessed} of ${candidateTotal} candidate films and reached the limit of ${TMDB_PICK_MAX_CANDIDATE_CHECKS} unchecked films (up to about ${TMDB_PICK_REQUEST_BUDGET.toLocaleString('en-US')} TMDB requests) for one pick. ${candidateMatchCount} match your filters. Choose Retry to keep checking or narrow your filters.`;
        candidateRetryNotBefore = 0;
        candidateController = null;
        metadataVersion += 1;
        return { kind: 'failed' };
      }
      candidateExhausted = exhausted;
      candidateStatus = 'complete';
      candidateNotice = null;
      candidateRetryNotBefore = 0;
      candidateController = null;
      metadataVersion += 1;
      if (matchedKeys.length >= targetCount) {
        return {
          kind: 'matched',
          pickMetadata,
          matchedKeys,
          checked: candidateProcessed,
          total: candidateTotal,
          exhausted,
        };
      }
      if (candidateSummary.matched === 0) {
        clearProgrammaticSelection();
        return { kind: 'csv-fallback' };
      }
      return {
        kind: 'matched',
        pickMetadata: matchedKeys.length > 0 ? pickMetadata : { ...candidateMetadata },
        matchedKeys,
        checked: candidateProcessed,
        total: candidateTotal,
        exhausted: true,
      };
    } catch (error) {
      if (token !== candidateToken) {
        return { kind: 'failed' };
      }
      if (error instanceof CoreError && error.code === 'CANCELLED') {
        setLazyScanCancelled();
        return { kind: 'failed' };
      }
      if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
        keySession.handleMetadataAuthFailure();
        return { kind: 'failed' };
      }
      candidateStatus = 'error';
      candidateNotice = candidateErrorNotice(error);
      candidateRetryNotBefore = retryDeadline(error);
      candidateController = null;
      return { kind: 'failed' };
    }
  }

  async function prepareLazyPickCandidates(
    targetCount: number,
  ): Promise<LazyPickCandidateOutcome> {
    if (
      !metadataActiveNow() ||
      !metadataSelectionPending ||
      !file ||
      !bytes ||
      !stats ||
      status !== 'ready'
    ) {
      return { kind: 'csv-fallback' };
    }
    const { filters: csvFilters, validation } = buildCsvFilters();
    if (validation.length > 0) {
      return { kind: 'failed' };
    }
    const token = ++candidateToken;
    candidateController?.abort();
    const controller = new AbortController();
    candidateController = controller;
    candidateWanted = true;
    candidateEnrichKey = csvFilterKey;
    candidateResume = null;
    candidateNotice = null;
    candidateRetryNotBefore = 0;
    candidateStatus = 'loading';
    recomputeCandidateSummary();
    recomputeCandidateMatchCount();
    const outcome = await runByokLazyPick(token, controller, csvFilters, targetCount);
    if (candidateController === controller) {
      candidateController = null;
    }
    return outcome;
  }

  async function runServerCandidateEnrichment(
    token: number,
    controller: AbortController,
    csvFilters: Filters,
    startOffset: number,
  ) {
    if (!client.enrichMetadata || !file || !bytes) {
      failCandidateEnrichment(
        new CoreError('METADATA_UNAVAILABLE', 'Metadata service is unavailable.'),
        startOffset,
        { ...candidateSummary },
        candidateProcessed,
        candidateTotal,
      );
      return;
    }
    let offset = startOffset;
    let summary = { ...candidateSummary };
    let processed = candidateProcessed;
    let total = candidateTotal;
    try {
      for (;;) {
        if (candidateRequestStopped(token, controller, offset, summary, processed, total)) {
          return;
        }
        const summaryBefore = { ...summary };
        const processedBefore = processed;
        let response;
        try {
          response = await client.enrichMetadata(
            { filename: file.name, bytes },
            { filters: csvFilters, offset, limit: metadataBatchSize },
            controller.signal,
          );
        } catch (error) {
          handleCandidateRequestError(
            token,
            error,
            offset,
            summaryBefore,
            processedBefore,
            total,
          );
          return;
        }
        if (
          candidateRequestStopped(token, controller, offset, summaryBefore, processedBefore, total)
        ) {
          return;
        }
        total = response.total_candidates;
        candidateTotal = total;
        processed = response.offset + response.films.length;
        summary = addMetadataSummaries(summary, response.summary);
        candidateSummary = summary;
        candidateProcessed = processed;
        if (candidateBatchFailed(response)) {
          failCandidateBatch(response.offset, summaryBefore, processedBefore, total);
          return;
        }
        mergeEnrichedFilms(response.films, 'candidate');
        if (response.next_offset === null) {
          break;
        }
        offset = response.next_offset;
      }
      completeCandidateEnrichment(summary, total);
    } catch (error) {
      handleCandidateRequestError(token, error, offset, summary, processed, total);
    }
  }

  async function runCandidateEnrichment(startOffset: number, keepProgress: boolean) {
    if (
      !metadataActiveNow() ||
      !candidateWanted ||
      !file ||
      !bytes ||
      !stats ||
      status !== 'ready'
    ) {
      return;
    }
    const { filters: csvFilters, validation } = buildCsvFilters();
    if (validation.length > 0) {
      candidateStatus = 'idle';
      return;
    }
    const token = ++candidateToken;
    candidateController?.abort();
    const controller = new AbortController();
    candidateController = controller;
    if (!keepProgress) {
      candidateMetadata = {};
      candidateSummary = emptyMetadataSummary();
      candidateTotal = 0;
      candidateProcessed = 0;
      candidateFilms = [];
      candidateExhausted = false;
      metadataVersion += 1;
    }
    candidateEnrichKey = csvFilterKey;
    candidateResume = null;
    candidateNotice = null;
    candidateRetryNotBefore = 0;
    candidateStatus = 'loading';
    if (metadataMode === 'server') {
      await runServerCandidateEnrichment(token, controller, csvFilters, startOffset);
    } else {
      candidateStatus = 'idle';
      candidateController = null;
    }
  }

  function retryCandidateEnrichment() {
    if (!metadataActiveNow() || !candidateWanted) {
      return;
    }
    const remaining = retryRemaining(candidateRetryNotBefore);
    if (remaining > 0) {
      candidateNotice = `${TMDB_RATE_LIMITED_LEAD} Try again in ${remaining} second(s). Retry to load metadata before picking with Runtime and genre filters.`;
      return;
    }
    if (isByokMetadata) {
      const attempt = lastLazyPickAttempt ?? { moveFocus: false, prefix: '' };
      if (picking) {
        pendingLazyRetry = attempt;
        return;
      }
      candidateNotice = null;
      void pick(attempt.moveFocus, attempt.prefix);
      return;
    }
    const resume = candidateResume;
    candidateResume = null;
    if (resume) {
      candidateSummary = { ...resume.summary };
      candidateProcessed = resume.processed;
      candidateTotal = resume.total;
      void runCandidateEnrichment(resume.offset, true);
    } else {
      void runCandidateEnrichment(0, false);
    }
  }

  function cancelCandidateEnrichment() {
    if (candidateStatus === 'loading') {
      candidateController?.abort();
    }
  }

  function handleRuntimeGenreChange() {
    if (!metadataEnabled) {
      return;
    }
    const from = parseRuntimeField(runtimeMin);
    const to = parseRuntimeField(runtimeMax);
    if (from === 'invalid' || to === 'invalid') {
      return;
    }
    const hasSelection =
      typeof from === 'number' || typeof to === 'number' || selectedGenres.length > 0;
    if (candidateLoading) {
      abortCandidateWork();
      candidateStatus = 'idle';
      candidateResume = null;
    }
    if (
      candidateStatus === 'error' ||
      candidateStatus === 'partial' ||
      candidateNotice !== null
    ) {
      candidateStatus = 'idle';
      candidateNotice = null;
      candidateResume = null;
      candidateRetryNotBefore = 0;
    }
    if (candidateEnrichKey !== csvFilterKey) {
      candidateEnrichKey = csvFilterKey;
      if (isByokMetadata) {
        resetByokCandidateView();
      } else {
        invalidateCandidate(true, false);
      }
    }
    if (!hasSelection) {
      candidateWanted = false;
      if (!candidateReady) {
        if (isByokMetadata) {
          resetByokCandidateView();
        } else if (
          candidateStatus !== 'idle' ||
          candidateNotice !== null ||
          candidateEnrichKey !== null ||
          hasCandidateMetadata
        ) {
          invalidateCandidate(true, false);
        }
      }
      if (isByokMetadata) {
        candidateEnrichKey = csvFilterKey;
      }
      return;
    }
    candidateWanted = true;
    if (isByokMetadata) {
      recomputeCandidateMatchCount();
      metadataVersion += 1;
    }
  }

  $effect(() => {
    const key = csvFilterKey;
    const ready = status === 'ready' && stats !== null && bytes !== null && file !== null;
    void metadataEnabled;
    if (!ready) {
      candidateEnrichKey = null;
      return;
    }
    if (candidateEnrichKey === null) {
      candidateEnrichKey = key;
      return;
    }
    if (key === candidateEnrichKey) {
      return;
    }
    candidateEnrichKey = key;
    if (isByokMetadata) {
      // Drop scan progress for the previous year filters but keep lookups cached
      // for films already checked on this watchlist. Enrichment is deferred until
      // the next Pick so changing filters never triggers TMDB requests.
      abortCandidateWork();
      resetByokCandidateView();
    } else {
      invalidateCandidate(true, false);
    }
  });

  function mergeResultMetadata(films: MetadataEnrichFilm[]) {
    mergeEnrichedFilms(films, 'results');
  }

  function resultErrorNotice(error: unknown): string {
    if (error instanceof CoreError && error.code === 'RATE_LIMITED') {
      return `${TMDB_RATE_LIMITED_LEAD}${retryWaitText(retryAfterSeconds(error))} Retry to look them up again.`;
    }
    const message =
      error instanceof CoreError && error.message
        ? error.message
        : 'Film details could not be loaded.';
    return `${message} Retry to look them up again.`;
  }

  async function enrichPickedResults() {
    cancelResultsEnrichment();
    resultsMetadataError = null;
    resultsRetryNotBefore = 0;
    if (!metadataActiveNow() || !output || !file || !bytes) {
      return;
    }
    if (metadataMode === 'byok') {
      const transport = keySession.ensureByokTransport();
      if (!transport) {
        return;
      }
      const items: MetadataCandidate[] = [];
      const seen = new Set<string>();
      for (const result of output.results) {
        if (result.metadata) {
          continue;
        }
        const key = result.key ?? '';
        if (!key || seen.has(key)) {
          continue;
        }
        seen.add(key);
        items.push({ key, title: result.title, year: result.year });
      }
      if (items.length === 0) {
        return;
      }
      const token = ++resultsMetadataToken;
      resultsMetadataController?.abort();
      const controller = new AbortController();
      resultsMetadataController = controller;
      resultsMetadataLoading = true;
      resultsMetadataError = null;
      try {
        const response = await transport.enrichItems({ items }, { signal: controller.signal });
        if (token !== resultsMetadataToken || controller.signal.aborted) {
          return;
        }
        mergeResultMetadata(response.films);
        if (response.summary.error > 0 || response.films.some((film) => film.status === 'error')) {
          resultsMetadataError = 'Some film details could not be loaded. Retry to look them up again.';
        }
      } catch (error) {
        if (token !== resultsMetadataToken) {
          return;
        }
        if (error instanceof CoreError) {
          if (error.code === 'CANCELLED') {
            return;
          }
          if (error.code === 'METADATA_AUTH_FAILED') {
            keySession.handleMetadataAuthFailure();
            return;
          }
        }
        resultsRetryNotBefore = retryDeadline(error);
        resultsMetadataError = resultErrorNotice(error);
      } finally {
        if (token === resultsMetadataToken) {
          resultsMetadataLoading = false;
        }
      }
      return;
    }
    if (!client.enrichMetadata) {
      return;
    }
    const keys = [...new Set(output.results.map((result) => result.key ?? '').filter(Boolean))];
    if (keys.length === 0) {
      return;
    }
    const token = ++resultsMetadataToken;
    resultsMetadataController?.abort();
    const controller = new AbortController();
    resultsMetadataController = controller;
    resultsMetadataLoading = true;
    resultsMetadataError = null;
    try {
      const response = await client.enrichMetadata(
        { filename: file.name, bytes },
        { keys },
        controller.signal,
      );
      if (token !== resultsMetadataToken || controller.signal.aborted) {
        return;
      }
      mergeResultMetadata(response.films);
      if (response.summary.error > 0 || response.films.some((film) => film.status === 'error')) {
        resultsMetadataError = 'Some film details could not be loaded. Retry to look them up again.';
      }
    } catch (error) {
      if (token !== resultsMetadataToken) {
        return;
      }
      if (error instanceof CoreError) {
        if (error.code === 'CANCELLED') {
          return;
        }
        if (error.code === 'METADATA_AUTH_FAILED') {
          keySession.handleMetadataAuthFailure();
          return;
        }
      }
      resultsRetryNotBefore = retryDeadline(error);
      resultsMetadataError = resultErrorNotice(error);
    } finally {
      if (token === resultsMetadataToken) {
        resultsMetadataLoading = false;
      }
    }
  }

  function retryResultsEnrichment() {
    if (!metadataActiveNow()) {
      return;
    }
    const remaining = retryRemaining(resultsRetryNotBefore);
    if (remaining > 0) {
      resultsMetadataError = `${TMDB_RATE_LIMITED_LEAD} Try again in ${remaining} second(s). Retry to look them up again.`;
      return;
    }
    void enrichPickedResults();
  }

  function metadataForResult(result: ResultFilm): FilmMetadata | null {
    if (!metadataEnabled) {
      return null;
    }
    const key = result.key ?? '';
    if (key) {
      if (resultsMetadata[key]) {
        return resultsMetadata[key];
      }
      if (candidateReady && candidateMetadata[key]) {
        return candidateMetadata[key];
      }
    }
    return result.metadata ?? null;
  }

  function clearPendingRuntimeGenres() {
    clearProgrammaticSelection();
    statusMessage = 'Runtime and genre filters cleared.';
  }

  // Per-session pause: drops loaded metadata and stops lookups while keeping
  // the active (and optionally remembered) token intact.
  function handleMetadataSessionToggle(disabled: boolean) {
    if (!isByokMetadata) {
      return;
    }
    keySession.setSessionDisabled(disabled);
    if (disabled) {
      abortCandidateWork();
      clearCandidateCache();
      candidateStatus = 'idle';
      candidateNotice = null;
      candidateRetryNotBefore = 0;
      clearResultsState();
      candidateEnrichKey = null;
      clearProgrammaticSelection();
      statusMessage =
        'TMDB metadata is turned off for this session. Your token stays active until you clear it.';
      return;
    }
    candidateEnrichKey = null;
    hydrateCandidateCacheFromStorage();
    statusMessage = 'TMDB metadata is turned back on for this session.';
    if (output) {
      void enrichPickedResults();
    }
  }

  function decodeWatchlistText(data: Uint8Array): string | null {
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    } catch {
      return null;
    }
  }

  function storeWatchlistCache(filename: string, data: Uint8Array): void {
    if (!client.runsLocally) {
      return;
    }
    const text = decodeWatchlistText(data);
    if (text === null) {
      watchlistCacheSavedAt = null;
      watchlistCacheRestored = false;
      watchlistCacheNotice =
        'This watchlist could not be saved in this browser because it could not be decoded as UTF-8. It stays loaded for this visit.';
      return;
    }
    const saved = saveStoredWatchlist({ filename, text });
    if (saved.ok) {
      watchlistCacheSavedAt = saved.savedAt;
      watchlistCacheRestored = false;
      watchlistCacheNotice = null;
    } else {
      watchlistCacheSavedAt = null;
      watchlistCacheRestored = false;
      watchlistCacheNotice =
        'This watchlist could not be saved in this browser (storage is full or unavailable). It stays loaded for this visit.';
    }
  }

  // A failed upload keeps the previously saved watchlist in storage; surface it so the
  // hint and storage never disagree about what a reload would restore.
  function restoreSavedWatchlistHint(): void {
    const cached = loadStoredWatchlist();
    if (!cached) {
      watchlistCacheSavedAt = null;
      watchlistCacheRestored = false;
      watchlistCacheNotice = null;
      return;
    }
    watchlistCacheSavedAt = cached.savedAt;
    watchlistCacheRestored = false;
    watchlistCacheNotice = `Your saved watchlist (saved ${formatStoredDate(cached.savedAt)}) is still stored in this browser. Reload the page to restore it, or upload a valid export to replace it.`;
  }

  async function restoreCachedWatchlist() {
    const cached = loadStoredWatchlist();
    if (!cached) {
      return;
    }
    const encoded = new TextEncoder().encode(cached.text);
    if (encoded.byteLength === 0 || encoded.byteLength > MAX_FILE_BYTES) {
      clearStoredWatchlist();
      return;
    }
    const token = ++fileToken;
    fileController?.abort();
    pickController?.abort();
    filterController?.abort();
    const controller = new AbortController();
    fileController = controller;
    errors = [];
    output = null;
    confirmed = false;
    fileError = null;
    metadataCacheFailure = false;
    metadataCacheCleared = false;
    resetFilterCount();
    resetMetadataLifecycle();
    const restored = new File([encoded], cached.filename, {
      type: 'text/csv',
      lastModified: cached.savedAt,
    });
    file = restored;
    bytes = null;
    stats = null;
    status = 'reading';
    statusMessage = 'Reading saved watchlist…';
    try {
      const summary = await client.parseWatchlist(
        { filename: cached.filename, bytes: encoded },
        controller.signal,
      );
      if (token !== fileToken || controller.signal.aborted) {
        return;
      }
      bytes = encoded;
      stats = summary;
      status = 'ready';
      watchlistCacheSavedAt = cached.savedAt;
      watchlistCacheRestored = true;
      watchlistCacheNotice = null;
      hydrateCandidateCacheFromStorage();
      const date = formatStoredDate(cached.savedAt);
      statusMessage = summary.requires_confirmation
        ? `Loaded saved watchlist from this device (saved ${date}). Confirm it is your watchlist export before picking. Found ${summary.unique_film_count} film(s).`
        : `Loaded saved watchlist from this device (saved ${date}). Found ${summary.unique_film_count} film(s).`;
    } catch (err) {
      if ((err instanceof CoreError && err.code === 'CANCELLED') || token !== fileToken) {
        return;
      }
      file = null;
      bytes = null;
      stats = null;
      status = 'idle';
      watchlistCacheSavedAt = null;
      watchlistCacheRestored = false;
      watchlistCacheNotice = null;
      metadataCacheFailure = false;
      metadataCacheCleared = false;
      clearStoredWatchlist();
      resetFilterCount();
      resetMetadataLifecycle();
      statusMessage = '';
    }
  }

  async function handleFile(selected: File | null) {
    const token = ++fileToken;
    fileController?.abort();
    pickController?.abort();
    filterController?.abort();
    const controller = new AbortController();
    fileController = controller;
    errors = [];
    output = null;
    confirmed = false;
    fileError = null;
    watchlistCacheSavedAt = null;
    watchlistCacheRestored = false;
    watchlistCacheNotice = null;
    metadataCacheFailure = false;
    metadataCacheCleared = false;
    resetFilterCount();
    resetMetadataLifecycle();
    if (!selected) {
      file = null;
      bytes = null;
      stats = null;
      status = 'idle';
      clearStoredWatchlist();
      statusMessage = 'File removed.';
      return;
    }
    file = selected;
    bytes = null;
    stats = null;
    status = 'reading';
    statusMessage = 'Reading file…';
    try {
      const data = await fileToBytes(selected);
      if (token !== fileToken) {
        return;
      }
      if (data.byteLength > MAX_FILE_BYTES) {
        throw new CoreError('FILE_TOO_LARGE', 'The file exceeds the 2 MiB limit.');
      }
      const summary = await client.parseWatchlist(
        { filename: selected.name, bytes: data },
        controller.signal,
      );
      if (token !== fileToken || controller.signal.aborted) {
        return;
      }
      bytes = data;
      stats = summary;
      status = 'ready';
      storeWatchlistCache(selected.name, data);
      hydrateCandidateCacheFromStorage();
      statusMessage = `Loaded watchlist. Found ${summary.unique_film_count} film(s).`;
      if (summary.requires_confirmation) {
        statusMessage = `Loaded imported file. Confirm it is your watchlist export before picking. Found ${summary.unique_film_count} film(s).`;
      }
    } catch (err) {
      if ((err instanceof CoreError && err.code === 'CANCELLED') || token !== fileToken) {
        return;
      }
      bytes = null;
      stats = null;
      status = 'error';
      restoreSavedWatchlistHint();
      resetFilterCount();
      const message = err instanceof CoreError ? err.message : 'The file could not be read.';
      fileError = message;
      errors = [{ id: 'random-watchlist-file', text: message }];
      statusMessage = '';
    }
  }

  function handleFileError(message: string) {
    fileToken += 1;
    fileController?.abort();
    fileController = null;
    pickController?.abort();
    filterController?.abort();
    file = null;
    bytes = null;
    stats = null;
    output = null;
    confirmed = false;
    status = 'error';
    watchlistCacheSavedAt = null;
    watchlistCacheRestored = false;
    watchlistCacheNotice = null;
    metadataCacheFailure = false;
    metadataCacheCleared = false;
    restoreSavedWatchlistHint();
    resetFilterCount();
    resetMetadataLifecycle();
    fileError = message;
    errors = [{ id: 'random-watchlist-file', text: message }];
    statusMessage = '';
  }

  function handleConfirm(value: boolean) {
    confirmed = value;
    statusMessage = value ? 'Renamed file confirmed.' : 'Renamed file confirmation cleared.';
  }

  function removeFile() {
    fileToken += 1;
    fileController?.abort();
    fileController = null;
    pickController?.abort();
    pickController = null;
    filterController?.abort();
    filterController = null;
    file = null;
    bytes = null;
    stats = null;
    output = null;
    confirmed = false;
    fileError = null;
    errors = [];
    status = 'idle';
    watchlistCacheSavedAt = null;
    watchlistCacheRestored = false;
    watchlistCacheNotice = null;
    metadataCacheFailure = false;
    metadataCacheCleared = false;
    clearStoredWatchlist();
    resetFilterCount();
    resetMetadataLifecycle();
    statusMessage = 'File removed.';
    void tick().then(() => focusElement('random-watchlist-file'));
  }

  function buildCsvFilters(): { filters: Filters; validation: SummaryError[] } {
    const validation: SummaryError[] = [];
    const from = parseYearField(yearFrom);
    const to = parseYearField(yearTo);
    if (from === 'invalid') {
      validation.push({ id: 'year-from', text: 'Enter a release year between 0 and 9999.' });
    }
    if (to === 'invalid') {
      validation.push({ id: 'year-to', text: 'Enter a release year between 0 and 9999.' });
    }
    const effectiveFrom = typeof from === 'number' ? from : null;
    const effectiveTo = typeof to === 'number' ? to : null;
    const filters: Filters = {};
    if (requireKnownYear) {
      filters.year_from = effectiveFrom ?? stats?.year_min ?? 0;
      filters.year_to = effectiveTo ?? stats?.year_max ?? 9999;
    } else {
      if (effectiveFrom !== null) {
        filters.year_from = effectiveFrom;
      }
      if (effectiveTo !== null) {
        filters.year_to = effectiveTo;
      }
    }
    if (
      filters.year_from !== undefined &&
      filters.year_to !== undefined &&
      filters.year_from > filters.year_to
    ) {
      validation.push({ id: 'year-from', text: 'The "from" year must not be after the "to" year.' });
    }
    return { filters, validation };
  }

  function buildFilters(
    includeMetadataFilters: boolean = candidateReady,
  ): { filters: Filters; validation: SummaryError[] } {
    const { filters, validation } = buildCsvFilters();
    const fromRuntime = parseRuntimeField(runtimeMin);
    const toRuntime = parseRuntimeField(runtimeMax);
    if (fromRuntime === 'invalid') {
      validation.push({ id: 'runtime-min', text: 'Enter runtime in whole minutes between 1 and 1440.' });
    }
    if (toRuntime === 'invalid') {
      validation.push({ id: 'runtime-max', text: 'Enter runtime in whole minutes between 1 and 1440.' });
    }
    const effectiveRuntimeFrom = typeof fromRuntime === 'number' ? fromRuntime : null;
    const effectiveRuntimeTo = typeof toRuntime === 'number' ? toRuntime : null;
    if (
      effectiveRuntimeFrom !== null &&
      effectiveRuntimeTo !== null &&
      effectiveRuntimeFrom > effectiveRuntimeTo
    ) {
      validation.push({
        id: 'runtime-min',
        text: 'The runtime "from" value must not be greater than the "to" value.',
      });
    }
    if (includeMetadataFilters) {
      if (effectiveRuntimeFrom !== null) {
        filters.runtime_from = effectiveRuntimeFrom;
      }
      if (effectiveRuntimeTo !== null) {
        filters.runtime_to = effectiveRuntimeTo;
      }
      if (selectedGenres.length > 0) {
        filters.genres = [...selectedGenres].sort((a, b) => a - b);
      }
    }
    return { filters, validation };
  }

  function buildOptions(
    includeMetadataFilters: boolean = candidateReady,
  ): { options: RandomRequestOptions | null; validation: SummaryError[] } {
    const { filters, validation } = buildFilters(includeMetadataFilters);
    const count = Number(sampleCount);
    if (!Number.isInteger(count) || count < 1 || count > MAX_SAMPLE_COUNT) {
      validation.push({
        id: 'sample-count',
        text: `Choose a sample count between 1 and ${MAX_SAMPLE_COUNT}.`,
      });
    }
    if (validation.length > 0) {
      return { options: null, validation };
    }
    const options: RandomRequestOptions = { sample_count: count };
    if (Object.keys(filters).length > 0) {
      options.filters = filters;
    }
    return { options, validation };
  }

  function clearFilters() {
    yearFrom = '';
    yearTo = '';
    requireKnownYear = DEFAULT_REQUIRE_KNOWN_YEAR;
    runtimeMin = '';
    runtimeMax = '';
    selectedGenres = [];
    genresOpen = false;
    errors = errors.filter(
      (error) => !['year-from', 'year-to', 'runtime-min', 'runtime-max'].includes(error.id),
    );
    handleRuntimeGenreChange();
    statusMessage = 'Filters cleared.';
  }

  async function prepareCandidateMetadataForPick(): Promise<boolean> {
    if (!metadataSelectionPending || !metadataActiveNow()) {
      return true;
    }
    if (candidateReady && candidateEnrichKey === csvFilterKey) {
      return true;
    }
    candidateWanted = true;
    candidateEnrichKey = csvFilterKey;
    await runCandidateEnrichment(0, false);
    if (candidateStatus === 'error' || candidateStatus === 'partial') {
      return false;
    }
    return !metadataSelectionPending || candidateReady;
  }

  async function pick(moveFocus: boolean, prefix = '') {
    if (picking || !file || !bytes || !stats) {
      return;
    }
    const precheck = buildOptions();
    if (!precheck.options) {
      errors = precheck.validation;
      statusMessage = '';
      return;
    }
    errors = [];
    picking = true;
    pickController?.abort();
    const controller = new AbortController();
    pickController = controller;
    try {
      const needsMetadata = metadataSelectionPending && metadataActiveNow();
      let lazyOutcome: LazyPickCandidateOutcome | null = null;
      if (needsMetadata) {
        if (isByokMetadata) {
          lastLazyPickAttempt = { moveFocus, prefix };
          const targetCount = Number(sampleCount);
          const outcome = await prepareLazyPickCandidates(targetCount);
          if (controller.signal.aborted) {
            return;
          }
          if (outcome.kind === 'failed') {
            return;
          }
          if (outcome.kind === 'matched') {
            lazyOutcome = outcome;
          }
        } else {
          const metadataReady = await prepareCandidateMetadataForPick();
          if (controller.signal.aborted) {
            return;
          }
          if (!metadataReady) {
            return;
          }
        }
      }
      const lazyMatched = lazyOutcome?.kind === 'matched' ? lazyOutcome : null;
      const { options, validation } = buildOptions(Boolean(lazyMatched) || candidateReady);
      if (!options) {
        errors = validation;
        statusMessage = '';
        return;
      }
      clearResultsState();
      const pickMetadata = lazyMatched ? lazyMatched.pickMetadata : metadataRequestMap();
      const result = await client.pickRandom(
        { filename: file.name, bytes },
        options,
        controller.signal,
        pickMetadata,
      );
      if (controller.signal.aborted) {
        return;
      }
      output = result;
      const lazyEarlyStop = Boolean(lazyMatched && !lazyMatched.exhausted);
      const pickedTitles = result.results
        .map((film) => `${film.title} (${film.year !== null ? film.year : 'Year unknown'})`)
        .join(', ');
      const countMessage =
        lazyEarlyStop && lazyMatched
          ? `Picked ${result.results.length} film(s) matching your Runtime/Genres filters (checked ${lazyMatched.checked ?? 0} of ${lazyMatched.total ?? 0} candidate films)`
          : `Picked ${result.results.length} film(s) from ${result.eligible_count} matching film(s)`;
      statusMessage = moveFocus
        ? `${prefix}${countMessage}.`
        : `${prefix}${countMessage}: ${pickedTitles}.`;
      if (metadataActiveNow()) {
        void enrichPickedResults();
      }
      if (moveFocus) {
        await tick();
        focusFirstResultHeading('result-heading-');
      }
    } catch (err) {
      if (err instanceof CoreError && err.code === 'CANCELLED') {
        return;
      }
      output = null;
      const code = err instanceof CoreError ? err.code : 'INTERNAL_ERROR';
      const message = err instanceof CoreError ? err.message : 'The pick could not be completed.';
      if (code === 'INSUFFICIENT_ELIGIBLE_FILMS') {
        const { filters, validation: filterValidation } = buildFilters();
        if (filterValidation.length === 0) {
          try {
            const eligible = await client.countEligible(
              { filename: file.name, bytes },
              Object.keys(filters).length > 0 ? filters : undefined,
              controller.signal,
              metadataRequestMap(),
            );
            if (controller.signal.aborted) {
              return;
            }
            if (eligible === 0) {
              filteredCount = 0;
              filterCountAnnounced = true;
              errors = [{ id: 'year-from', text: 'No films match these filters.' }];
              statusMessage = '';
              return;
            }
          } catch (countError) {
            if (
              (countError instanceof CoreError && countError.code === 'CANCELLED') ||
              controller.signal.aborted
            ) {
              return;
            }
            // Fall through to the generic error mapping below.
          }
        }
      }
      errors = [
        {
          id: code === 'INSUFFICIENT_ELIGIBLE_FILMS' ? 'sample-count' : 'random-watchlist-file',
          text: message,
        },
      ];
      statusMessage = '';
    } finally {
      picking = false;
      if (pendingLazyRetry) {
        const attempt = pendingLazyRetry;
        pendingLazyRetry = null;
        candidateNotice = null;
        void pick(attempt.moveFocus, attempt.prefix);
      }
    }
  }

  function handlePick() {
    void pick(true);
  }

  function rollAgain() {
    void pick(false, 'Rolled again. ');
  }

  function exportResults() {
    if (!output || output.results.length === 0) {
      return;
    }
    downloadCsv(RANDOM_EXPORT_FILENAME, buildRandomCsv(output.results));
    statusMessage = `Exported ${output.results.length} film(s) to ${RANDOM_EXPORT_FILENAME}.`;
  }
</script>

<AppShell {client} current="random">
  <Hero
    kicker="Decide"
    title="Random Movie Picker"
    subtitle={heroSubtitle}
    variant="decide"
  />

  <div class="ps-workspace">
    <div class="ps-panel">
      <ErrorSummary {errors} />
      <StatusRegion message={statusMessage} />
      <ExportGuidance />

      <FileCard
        inputId="random-watchlist-file"
        label="Watchlist CSV"
        {file}
        {status}
        {stats}
        error={fileError}
        {confirmed}
        onfile={handleFile}
        onerror={handleFileError}
        onconfirm={handleConfirm}
      />
      {#if watchlistCacheHint}
        <p class="hint" id="random-watchlist-cache-status">{watchlistCacheHint}</p>
      {/if}

      {#if file}
        <div class="actions">
          <button type="button" class="secondary ps-btn--danger" id="remove-file-button" onclick={removeFile}>
            Remove file
          </button>
        </div>
      {/if}

      {#if status === 'ready' && stats}
        {#if !hasFilms}
          <p class="empty-state">
            This watchlist has no films to pick from. Export a watchlist with at least one film and try
            again.
          </p>
        {/if}

        {#if hasFilms && filteredCount === 0}
          <div class="empty-state" id="zero-filter-state">
            <p>No films match these filters.</p>
            <button type="button" class="secondary" id="clear-filters-button" onclick={clearFilters}>
              Clear filters
            </button>
          </div>
        {/if}

        <FilterPanel
          bind:yearFrom
          bind:yearTo
          bind:requireKnownYear
          bind:runtimeMin
          bind:runtimeMax
          bind:selectedGenres
          bind:genresOpen
          yearMin={stats.year_min}
          yearMax={stats.year_max}
          yearHint={`Watchlist years run from ${stats.year_min ?? 'unknown'} to ${stats.year_max ?? 'unknown'} and options apply when you pick.`}
          runtimeEnabled={runtimeControlsEnabled}
          metadataControls={isByokMetadata || isServerMetadata}
          metadataDisclosureText={metadataEnabled ? metadataFilterDisclosure : null}
          metadataLoading={candidateLoading}
          metadataLoadingText={metadataLoadingText}
          onmetadataCancel={cancelCandidateEnrichment}
          metadataNotice={candidateNotice}
          onmetadataRetry={retryCandidateEnrichment}
          metadataUnavailableMessage={metadataFilterUnavailable}
          onclearMetadataSelection={clearPendingRuntimeGenres}
          metadataComplete={candidateStatus === 'complete'}
          metadataMatchSummary={candidateSummary}
          metadataMatchLabel={isByokMetadata ? 'checked candidate' : 'candidate'}
          metadataMatchTotal={isByokMetadata ? candidateProcessed : candidateTotal}
          fallbackUnavailableNotice={metadataFilterFallbackNotice}
          filterErrors={errors}
          hasActiveFilters={hasActiveFilters}
          filteredCount={filteredCount}
          totalCount={stats.unique_film_count}
          countLabel="film(s)"
          onchange={(source) => {
            if (source !== 'year') {
              handleRuntimeGenreChange();
            }
          }}
          onclear={clearFilters}
        />
      {/if}

      {#if isByokMetadata}
        <TmdbKeyPanel
          keyState={keyState}
          error={keyError}
          notice={keyNotice}
          remember={rememberToken}
          sessionDisabled={metadataDisabled}
          rememberedUntil={rememberedUntil}
          rememberNotice={rememberNotice}
          requestCount={tmdbRequestCount}
          requestWarning={tmdbRequestWarning}
          onSubmit={keySession.handleKeySubmit}
          onClear={handleKeyClear}
          onRetry={keySession.handleKeyRetry}
          onRemember={keySession.handleKeyRememberChange}
          onToggleSession={handleMetadataSessionToggle}
          showClearSavedMetadata={storedMetadataCaches.length > 0}
          clearSavedMetadata={clearSavedMetadataOnKeyClear}
          onClearSavedMetadataChange={(checked) => {
            clearSavedMetadataOnKeyClear = checked;
          }}
        />
        {#if metadataCacheHint}
          <div class="field-group" id="random-metadata-cache">
            <p class="hint" id="random-metadata-cache-status" tabindex="-1">{metadataCacheHint}</p>
            {#if storedMetadataCaches.length > 0}
              <div class="actions">
                <button
                  type="button"
                  class="secondary ps-btn--danger"
                  id="clear-saved-metadata-button"
                  aria-describedby="random-metadata-cache-status"
                  onclick={clearSavedMetadata}
                >
                  Clear saved metadata
                </button>
              </div>
            {/if}
          </div>
        {/if}
      {/if}

      {#if metadataBuildDisabled}
        <p class="hint" id="metadata-disabled-notice">
          {METADATA_DISABLED_NOTICE} Picking, year filters, and CSV export still work without it; Runtime and
          genre filters are disabled.
        </p>
      {/if}

      {#if status === 'ready' && stats}
        <div class="field-group">
          <label for="sample-count">How many films? (1–{MAX_SAMPLE_COUNT})</label>
          <div class="ps-stepper">
            <button
              type="button"
              class="ps-stepper__btn"
              aria-label="Decrease sample count"
              aria-disabled={sampleAtMin ? 'true' : undefined}
              onclick={() => stepSample(-1)}>−</button
            >
            <input
              id="sample-count"
              type="number"
              inputmode="numeric"
              min="1"
              max={MAX_SAMPLE_COUNT}
              step="1"
              bind:value={sampleCount}
              aria-describedby={fieldError('sample-count') ? 'sample-count-hint sample-count-error' : 'sample-count-hint'}
              aria-invalid={fieldError('sample-count') ? 'true' : undefined}
            />
            <button
              type="button"
              class="ps-stepper__btn"
              aria-label="Increase sample count"
              aria-disabled={sampleAtMax ? 'true' : undefined}
              onclick={() => stepSample(1)}>+</button
            >
          </div>
          <p id="sample-count-hint" class="hint">
            Default is 1. Each roll is an independent random draw, not a rotation through the list.
          </p>
          {#if fieldError('sample-count')}
            <p id="sample-count-error" class="field-error">{fieldError('sample-count')}</p>
          {/if}
        </div>

        <div class="ps-pick-action">
          <button type="button" id="pick-button" class="primary" onclick={handlePick} disabled={!canPick}>
            {picking ? 'Picking…' : 'Pick for me!'}
          </button>
          {#if needsConfirmation && !confirmed}
            <p class="hint">Confirm the renamed file above to enable picking.</p>
          {/if}
        </div>
      {/if}
    </div>

    <section class="results" aria-labelledby="results-heading">
      <h2 id="results-heading">{output && output.results.length > 1 ? 'Your picks' : 'Your pick'}</h2>
      {#if isByokMetadata && !metadataEnabled && keyState !== 'active'}
        <p class="hint" id="metadata-results-prompt">
          Add your TMDB token above to load posters, director, tagline, and synopsis for picks.
        </p>
      {:else if isByokMetadata && metadataDisabled}
        <p class="hint" id="metadata-results-session-off">
          TMDB metadata is turned off for this session. Turn it back on in the TMDB key panel above to
          load posters, director, tagline, and synopsis.
        </p>
      {/if}
      {#if metadataEnabled}
        <div class="field-group" id="metadata-results-status">
          <p class="hint" id="metadata-results-disclosure">
            {#if isByokMetadata}
              TMDB posters, director, tagline, and synopsis load automatically for your 1–10 picks using your token.
              The picked films' titles and years, plus any candidate films checked for Runtime or Genres filters
              above, are sent directly from your browser to TMDB; poster images load from the TMDB CDN. Project
              Shovel does not log these requests. Runtime or Genres candidate results are saved in this browser
              per watchlist for up to 6 months; other film details stay in memory.
            {:else}
              Sends only the titles and years of your 1–10 picked films through this site's API to TMDB.
              Nothing is stored or logged. Poster images load from the TMDB CDN.
            {/if}
          </p>
          {#if resultsMetadataLoading}
            <p class="hint" id="results-metadata-loading">Loading film details…</p>
          {/if}
          {#if resultsMetadataError}
            <div class="empty-state" id="results-metadata-notice">
              <p>{resultsMetadataError}</p>
              <button
                type="button"
                class="secondary"
                id="results-metadata-retry"
                onclick={retryResultsEnrichment}>Retry</button
              >
            </div>
          {/if}
        </div>
      {/if}
      {#if output}
        <div
          class={output.results.length > 4 ? 'ps-result-grid ps-result-grid--compact' : 'ps-result-grid'}
          data-result-count={output.results.length}
        >
          {#each output.results as result, index}
            <article class="result-card">
              <div class="result-card__poster">
                <FilmPoster
                  title={result.title}
                  year={result.year}
                  posterUrl={metadataForResult(result)?.poster_url ?? null}
                  eager={index === 0}
                />
              </div>
              <div class="result-card__body">
                <h3 id={`result-heading-${index}`} tabindex="-1">
                  <span dir="auto">{result.title}</span> ({result.year !== null ? result.year : 'Year unknown'})
                </h3>
                {#if metadataForResult(result)?.director?.trim()}
                  <p class="hint result-card__director" dir="auto">Directed by {metadataForResult(result)?.director?.trim()}</p>
                {/if}
                {#if metadataForResult(result)?.tagline?.trim()}
                  <p class="result-card__tagline" dir="auto">
                    <span class="visually-hidden">Tagline: </span>{metadataForResult(result)?.tagline?.trim()}
                  </p>
                {/if}
                {#if metadataForResult(result)?.overview?.trim()}
                  <p class="result-card__overview" dir="auto">
                    <span class="visually-hidden">Synopsis:{' '}</span>{metadataForResult(result)?.overview?.trim()}
                  </p>
                {/if}
                {#if result.letterboxd_uri}
                  {#if isSafeLetterboxdUri(result.letterboxd_uri)}
                    <p>
                      <a
                        class="result-card__link"
                        href={result.letterboxd_uri}
                        target="_blank"
                        rel="noopener noreferrer"
                      >View on Letterboxd <span class="visually-hidden">(opens in a new tab)</span></a>
                    </p>
                  {:else}
                    <p class="hint">{result.letterboxd_uri}</p>
                  {/if}
                {/if}
              </div>
            </article>
          {/each}
        </div>
        <div class="actions">
          <button type="button" id="roll-again-button" class="primary" onclick={rollAgain}>Roll again</button>
          <button
            type="button"
            id="export-random-csv"
            class="secondary"
            aria-describedby="export-random-hint"
            onclick={exportResults}>Export results (.csv)</button
          >
        </div>
        <p id="export-random-hint" class="hint">
          Generated locally as CSV. Cells that could run as spreadsheet formulas are prefixed for
          safety.
        </p>
      {:else}
        <div class="ps-preview">
          <div class="ps-poster-stack" aria-hidden="true"><span></span><span></span><span></span></div>
          <p class="ps-preview__guidance">Upload a watchlist and press Pick for me.</p>
        </div>
      {/if}
    </section>
  </div>
</AppShell>
