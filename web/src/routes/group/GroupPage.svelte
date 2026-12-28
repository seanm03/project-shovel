<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { focusElement } from '../../lib/a11y/live';
  import AppShell from '../../lib/components/AppShell.svelte';
  import ErrorSummary from '../../lib/components/ErrorSummary.svelte';
  import ExportGuidance from '../../lib/components/ExportGuidance.svelte';
  import FilterPanel from '../../lib/components/FilterPanel.svelte';
  import Hero from '../../lib/components/Hero.svelte';
  import ParticipantCard from '../../lib/components/ParticipantCard.svelte';
  import ResultsTable from '../../lib/components/ResultsTable.svelte';
  import StatusRegion from '../../lib/components/StatusRegion.svelte';
  import TmdbKeyPanel from '../../lib/components/TmdbKeyPanel.svelte';
  import {
    ByokMetadataTransport,
    CoreError,
    DEFAULT_THRESHOLD,
    MAX_FILES_GROUP,
    MAX_FILE_BYTES,
    MAX_LABEL_CHARS,
    METADATA_BATCH_SIZE,
    METADATA_MAX_CANDIDATES,
    MIN_FILES_GROUP,
    TMDB_AUTH_FAILED_MESSAGE,
    TMDB_RATE_LIMITED_LEAD,
    TmdbRequestMeter,
    addMetadataSummaries,
    byokMetadataCapabilities,
    clearStoredTmdbSession,
    createCoreClient,
    createMetadataRuntime,
    emptyMetadataSummary,
    fileToBytes,
    loadStoredTmdbSession,
    normalizeTokenInput,
    saveStoredTmdbSession,
    updateStoredTmdbRequestCount,
    unicodeLower,
    type Capabilities,
    type CoreClient,
    type FilmMetadata,
    type GroupMatch,
    type GroupWatchlistOutput,
    type MetadataCandidate,
    type MetadataCapabilities,
    type MetadataEnrichFilm,
    type MetadataEnrichSummary,
    type MetadataMap,
    type SummaryError,
    type WatchlistStats,
  } from '../../lib/core';
  import { buildGroupCsv, downloadCsv, GROUP_EXPORT_FILENAME } from '../../lib/export/csv';
  import {
    isMetadataFeatureEnabled,
    METADATA_DISABLED_NOTICE,
  } from '../../lib/metadata/availability';
  import { matchesMetadataFilters, parseMetadataFilters } from '../../lib/metadata/filters';
  import {
    retryAfterSeconds,
    retryDeadline,
    retryRemaining,
    retryWaitText,
  } from '../../lib/metadata/retry';

  type RowStatus = 'empty' | 'reading' | 'ready' | 'error';
  type SortKey = 'overlap' | 'title' | 'year';
  type SortDirection = 'ascending' | 'descending';

  interface ParticipantRow {
    id: number;
    label: string;
    file: File | null;
    bytes: Uint8Array | null;
    status: RowStatus;
    stats: WatchlistStats | null;
    error: string | null;
    confirmed: boolean;
  }

  let { client = createCoreClient() }: { client?: CoreClient } = $props();

  let nextId = 1;
  const parseTokens = new Map<number, number>();
  const parseControllers = new Map<number, AbortController>();
  let compareController: AbortController | null = null;

  onDestroy(() => {
    for (const controller of parseControllers.values()) {
      controller.abort();
    }
    parseControllers.clear();
    if (filterNoticeTimer) {
      clearTimeout(filterNoticeTimer);
      filterNoticeTimer = null;
    }
    compareController?.abort();
    keyToken += 1;
    keyController?.abort();
    keyController = null;
    abortGroupMetadata();
    metadataTransport?.clearToken();
    metadataTransport = null;
    requestMeter?.dispose();
    requestMeter = null;
    client.dispose?.();
  });

  onMount(() => {
    if (isByokMetadata) {
      restoreRememberedToken();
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

  function makeRow(): ParticipantRow {
    const row: ParticipantRow = {
      id: nextId,
      label: '',
      file: null,
      bytes: null,
      status: 'empty',
      stats: null,
      error: null,
      confirmed: false,
    };
    nextId += 1;
    return row;
  }

  let rows = $state<ParticipantRow[]>([makeRow(), makeRow()]);
  let threshold = $state<number | undefined>(DEFAULT_THRESHOLD);
  let output = $state<GroupWatchlistOutput | null>(null);
  let comparing = $state(false);
  let errors = $state<SummaryError[]>([]);
  let statusMessage = $state('');
  let sortKey = $state<SortKey>('overlap');
  let sortDir = $state<SortDirection>('descending');
  let yearFrom = $state<string | number | null>('');
  let yearTo = $state<string | number | null>('');
  let requireKnownYear = $state(false);
  let runtimeMin = $state<string | number | null>('');
  let runtimeMax = $state<string | number | null>('');
  let selectedGenres = $state<number[]>([]);
  let genresOpen = $state(false);
  let pendingFilterNotice = $state<string | null>(null);
  let filterNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  let serverCapabilities = $state<Capabilities | undefined>(undefined);
  let metadataCapabilityLoaded = $state(false);
  let keyState = $state<'idle' | 'validating' | 'active' | 'invalid' | 'transient'>('idle');
  let keyError = $state<string | null>(null);
  let keyNotice = $state<string | null>(null);
  let keyToken = 0;
  let keyController: AbortController | null = null;
  let metadataTransport: ByokMetadataTransport | null = null;
  let rememberToken = $state(false);
  let rememberedUntil = $state<number | null>(null);
  let rememberNotice = $state<string | null>(null);
  let tmdbRequestCount = $state(0);
  let tmdbRequestWarning = $state<string | null>(null);
  let requestMeter: TmdbRequestMeter | null = null;
  let pendingToken: string | null = null;
  let pendingRemember = false;
  let pendingSavedAt: number | null = null;
  let groupMetadata = $state<MetadataMap>({});
  let groupMetadataStatus = $state<
    'idle' | 'loading' | 'complete' | 'partial' | 'error' | 'cancelled' | 'limit'
  >('idle');
  let groupMetadataSummary = $state<MetadataEnrichSummary>(emptyMetadataSummary());
  let groupMetadataNotice = $state<string | null>(null);
  let groupMetadataProcessed = $state(0);
  let groupMetadataTotal = $state(0);
  let groupMetadataController: AbortController | null = null;
  let groupMetadataToken = 0;
  let groupMetadataItems: MetadataCandidate[] = [];
  let groupMetadataResumeOffset = 0;
  let groupMetadataRetryNotBefore = 0;

  const metadataRuntime = $derived(createMetadataRuntime(client, serverCapabilities));
  const metadataMode = $derived(metadataRuntime.mode);
  const isByokMetadata = $derived(metadataMode === 'byok');
  const isServerMetadata = $derived(metadataMode === 'server');
  const metadataBuildDisabled = !isMetadataFeatureEnabled();
  const metadataCapability = $derived<MetadataCapabilities | undefined>(
    metadataMode === 'byok'
      ? byokMetadataCapabilities(keyState === 'active')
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

  const heroSubtitle = $derived(
    client.runsLocally
      ? 'Upload two to ten watchlist CSV files exported from Letterboxd. Everything is compared in your browser; nothing is uploaded or stored.'
      : 'Upload two to ten watchlist CSV files exported from Letterboxd. The files are compared by the application.',
  );
  const unconfirmedRenamed = $derived(
    rows.some((row) => row.stats?.requires_confirmation && !row.confirmed),
  );
  const allRowsReady = $derived(
    rows.every(
      (row) => row.file !== null && row.status === 'ready' && row.stats !== null && row.bytes !== null,
    ),
  );
  const canCompare = $derived(
    !comparing &&
      rows.length >= MIN_FILES_GROUP &&
      rows.length <= MAX_FILES_GROUP &&
      allRowsReady &&
      !unconfirmedRenamed,
  );
  const thresholdPreview = $derived.by(() => {
    const max = Math.max(DEFAULT_THRESHOLD, rows.length);
    const raw = Number(threshold);
    if (!Number.isFinite(raw)) {
      return DEFAULT_THRESHOLD;
    }
    return Math.min(Math.max(Math.trunc(raw), DEFAULT_THRESHOLD), max);
  });

  const sortedMatches = $derived.by(() => {
    if (!output) {
      return [] as Array<GroupMatch & { originalIndex: number }>;
    }
    const entries = output.matches.map((match, originalIndex) => ({ ...match, originalIndex }));
    const direction = sortDir === 'ascending' ? 1 : -1;
    entries.sort((a, b) => {
      let cmp = 0;
      if (sortKey === 'overlap') {
        cmp = a.overlap_count - b.overlap_count;
      } else if (sortKey === 'title') {
        const at = a.title.toLowerCase();
        const bt = b.title.toLowerCase();
        cmp = at < bt ? -1 : at > bt ? 1 : 0;
      } else {
        if (a.year === null && b.year === null) {
          cmp = 0;
        } else if (a.year === null) {
          return 1;
        } else if (b.year === null) {
          return -1;
        } else {
          cmp = a.year - b.year;
        }
      }
      if (cmp !== 0) {
        return cmp * direction;
      }
      if (a.overlap_count !== b.overlap_count) {
        return b.overlap_count - a.overlap_count;
      }
      if (a.title !== b.title) {
        return a.title < b.title ? -1 : 1;
      }
      if (a.year !== b.year) {
        if (a.year === null) return 1;
        if (b.year === null) return -1;
        return a.year - b.year;
      }
      return a.originalIndex - b.originalIndex;
    });
    return entries;
  });

  const parsedFilters = $derived(
    parseMetadataFilters({
      yearFrom,
      yearTo,
      requireKnownYear,
      runtimeMin,
      runtimeMax,
      genres: selectedGenres,
    }),
  );
  const hasGroupMetadata = $derived(Object.keys(groupMetadata).length > 0);
  const runtimeGenreReady = $derived(
    metadataEnabled && groupMetadataStatus === 'complete' && hasGroupMetadata,
  );
  const hasActiveGroupFilters = $derived(parsedFilters.hasActive);
  const filteredSortedMatches = $derived.by(() => {
    if (!output) {
      return [] as Array<GroupMatch & { originalIndex: number }>;
    }
    if (!hasActiveGroupFilters) {
      return sortedMatches;
    }
    return sortedMatches.filter((match) =>
      matchesMetadataFilters(
        match,
        match.key ? groupMetadata[match.key] : undefined,
        parsedFilters,
        { applyMetadataConstraints: runtimeGenreReady },
      ),
    );
  });
  const filteredMatchCount = $derived(filteredSortedMatches.length);
  const groupYearRange = $derived.by(() => {
    let min: number | null = null;
    let max: number | null = null;
    if (output) {
      for (const match of output.matches) {
        if (match.year === null) {
          continue;
        }
        if (min === null || match.year < min) {
          min = match.year;
        }
        if (max === null || match.year > max) {
          max = match.year;
        }
      }
    }
    return { min, max };
  });
  const groupFilterDisclosure = $derived(
    metadataEnabled
      ? 'Runtime and genre filters use TMDB metadata already loaded for the matched shared films; changing filters makes no new TMDb requests.'
      : null,
  );
  const groupFilterUnavailable = $derived.by(() => {
    if (runtimeGenreReady) {
      return null;
    }
    if (!metadataEnabled) {
      if (isByokMetadata && keyState === 'validating') {
        return 'Verifying your TMDB token before runtime and genre filters become available.';
      }
      return isByokMetadata
        ? 'Enter your TMDB API Read Access Token to use runtime and genre filters.'
        : 'Runtime and genre filters require TMDB metadata.';
    }
    if (groupMetadataStatus === 'idle' || groupMetadataStatus === 'loading') {
      return 'Runtime and genre filters will become available when TMDB metadata loading completes.';
    }
    if (
      groupMetadataStatus === 'partial' ||
      groupMetadataStatus === 'error' ||
      groupMetadataStatus === 'cancelled'
    ) {
      return 'Runtime and genre filters are disabled until TMDB metadata loading completes; retry to load the remaining film details.';
    }
    if (groupMetadataStatus === 'limit') {
      return `Runtime and genre filters are unavailable above the ${metadataMaxFilms}-matched-film metadata limit.`;
    }
    if (groupMetadataStatus === 'complete' && !hasGroupMetadata) {
      return 'No matched films have TMDB metadata; runtime and genre filters are unavailable.';
    }
    return 'Runtime and genre filters require TMDB metadata.';
  });

  function updateRow(id: number, patch: Partial<ParticipantRow>) {
    const index = rows.findIndex((row) => row.id === id);
    if (index >= 0) {
      rows[index] = { ...rows[index], ...patch };
    }
  }

  function fieldError(id: string): string | undefined {
    return errors.find((error) => error.id === id)?.text;
  }

  function ensureRequestMeter(initialCount?: number): TmdbRequestMeter {
    if (!requestMeter) {
      requestMeter = new TmdbRequestMeter({
        initialCount: initialCount ?? tmdbRequestCount,
        onChange: (state) => {
          tmdbRequestCount = state.count;
          tmdbRequestWarning = state.warning?.message ?? null;
        },
        onCountPersist: (count) => {
          updateStoredTmdbRequestCount(count);
        },
        onAnnounce: (message) => {
          statusMessage = message;
        },
      });
      tmdbRequestCount = requestMeter.count;
    }
    return requestMeter;
  }

  function ensureByokTransport(): ByokMetadataTransport | null {
    if (metadataMode !== 'byok' || !client.tmdbMatcher) {
      return null;
    }
    if (!metadataTransport) {
      metadataTransport = new ByokMetadataTransport({
        matcher: client.tmdbMatcher,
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

  function metadataActiveNow(): boolean {
    return metadataMode === 'server' || (metadataMode === 'byok' && keyState === 'active');
  }

  function abortGroupMetadata() {
    groupMetadataToken += 1;
    groupMetadataController?.abort();
    groupMetadataController = null;
  }

  function clearGroupMetadata() {
    abortGroupMetadata();
    groupMetadata = {};
    groupMetadataStatus = 'idle';
    groupMetadataSummary = emptyMetadataSummary();
    groupMetadataNotice = null;
    groupMetadataProcessed = 0;
    groupMetadataTotal = 0;
    groupMetadataItems = [];
    groupMetadataResumeOffset = 0;
    groupMetadataRetryNotBefore = 0;
  }

  function mergeGroupMetadata(films: MetadataEnrichFilm[]) {
    const next: MetadataMap = { ...groupMetadata };
    for (const film of films) {
      if (film.status === 'matched' && film.metadata) {
        next[film.key] = film.metadata;
      }
    }
    groupMetadata = next;
  }

  function groupItemsFor(result: GroupWatchlistOutput): MetadataCandidate[] {
    const seen = new Set<string>();
    const items: MetadataCandidate[] = [];
    for (const match of result.matches) {
      const key = match.key ?? '';
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      items.push({ key, title: match.title, year: match.year });
    }
    return items;
  }

  function groupMetadataErrorNotice(error: unknown): string {
    const code = error instanceof CoreError ? error.code : '';
    if (code === 'RATE_LIMITED') {
      return `${TMDB_RATE_LIMITED_LEAD}${retryWaitText(retryAfterSeconds(error))} Retry to load the remaining film details.`;
    }
    if (code === 'API_UNAVAILABLE' || code === 'METADATA_UNAVAILABLE' || code === 'UPSTREAM_TIMEOUT') {
      return 'The metadata service could not be reached. Retry to load the remaining film details.';
    }
    const message =
      error instanceof CoreError && error.message
        ? error.message
        : 'Film details could not be loaded.';
    return `${message} Retry to load the remaining film details.`;
  }

  function failGroupMetadata(error: unknown, offset: number) {
    if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
      handleMetadataAuthFailure();
      return;
    }
    groupMetadataProcessed = offset;
    groupMetadataResumeOffset = offset;
    if (error instanceof CoreError && error.code === 'CANCELLED') {
      groupMetadataStatus = 'cancelled';
      groupMetadataNotice = 'Metadata loading was cancelled. Retry to load the remaining film details.';
      groupMetadataController = null;
      statusMessage = 'TMDB metadata loading cancelled.';
      return;
    }
    groupMetadataStatus = 'error';
    groupMetadataNotice = groupMetadataErrorNotice(error);
    groupMetadataRetryNotBefore = retryDeadline(error);
    groupMetadataController = null;
  }

  async function runByokGroupMetadata(
    token: number,
    controller: AbortController,
    startOffset: number,
  ) {
    const transport = ensureByokTransport();
    if (!transport) {
      failGroupMetadata(
        new CoreError('METADATA_UNAVAILABLE', 'TMDB metadata is unavailable.'),
        startOffset,
      );
      return;
    }
    let index = Math.max(0, startOffset);
    try {
      while (index < groupMetadataItems.length) {
        if (token !== groupMetadataToken) {
          return;
        }
        if (controller.signal.aborted) {
          failGroupMetadata(new CoreError('CANCELLED', 'The operation was cancelled.'), index);
          return;
        }
        const chunk = groupMetadataItems.slice(index, index + metadataBatchSize);
        let response;
        try {
          response = await transport.enrichItems({ items: chunk }, { signal: controller.signal });
        } catch (error) {
          if (token !== groupMetadataToken) {
            return;
          }
          if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
            handleMetadataAuthFailure();
            return;
          }
          failGroupMetadata(error, index);
          return;
        }
        if (token !== groupMetadataToken) {
          return;
        }
        if (controller.signal.aborted) {
          failGroupMetadata(new CoreError('CANCELLED', 'The operation was cancelled.'), index);
          return;
        }
        const batchHasError =
          response.summary.error > 0 || response.films.some((film) => film.status === 'error');
        if (batchHasError) {
          groupMetadataStatus = 'partial';
          groupMetadataNotice =
            'Some film details could not be loaded. Retry to load the remaining film details.';
          groupMetadataProcessed = index;
          groupMetadataResumeOffset = index;
          groupMetadataController = null;
          return;
        }
        mergeGroupMetadata(response.films);
        groupMetadataSummary = addMetadataSummaries(groupMetadataSummary, response.summary);
        index += chunk.length;
        groupMetadataProcessed = index;
      }
      groupMetadataProcessed = groupMetadataItems.length;
      groupMetadataStatus = 'complete';
      groupMetadataNotice = null;
      groupMetadataController = null;
      if (groupMetadataSummary.matched === 0) {
        clearRuntimeGenreSelection();
      }
    } catch (error) {
      if (token !== groupMetadataToken) {
        return;
      }
      if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
        handleMetadataAuthFailure();
        return;
      }
      failGroupMetadata(error, index);
    }
  }

  async function runServerGroupMetadata(
    token: number,
    controller: AbortController,
    startOffset: number,
  ) {
    if (!client.enrichMetadataItems) {
      failGroupMetadata(
        new CoreError('METADATA_UNAVAILABLE', 'Metadata service is unavailable.'),
        startOffset,
      );
      return;
    }
    let offset = Math.max(0, startOffset);
    try {
      for (;;) {
        if (token !== groupMetadataToken || controller.signal.aborted) {
          if (token === groupMetadataToken && controller.signal.aborted) {
            failGroupMetadata(new CoreError('CANCELLED', 'The operation was cancelled.'), offset);
          }
          return;
        }
        let response;
        try {
          response = await client.enrichMetadataItems(
            groupMetadataItems,
            { offset, limit: metadataBatchSize },
            controller.signal,
          );
        } catch (error) {
          if (token !== groupMetadataToken) {
            return;
          }
          failGroupMetadata(error, offset);
          return;
        }
        if (token !== groupMetadataToken) {
          return;
        }
        if (controller.signal.aborted) {
          failGroupMetadata(new CoreError('CANCELLED', 'The operation was cancelled.'), offset);
          return;
        }
        groupMetadataTotal = response.total_candidates;
        const batchHasError =
          response.summary.error > 0 || response.films.some((film) => film.status === 'error');
        if (batchHasError) {
          groupMetadataStatus = 'partial';
          groupMetadataNotice =
            'Some film details could not be loaded. Retry to load the remaining film details.';
          groupMetadataProcessed = response.offset;
          groupMetadataResumeOffset = response.offset;
          groupMetadataController = null;
          return;
        }
        mergeGroupMetadata(response.films);
        groupMetadataSummary = addMetadataSummaries(groupMetadataSummary, response.summary);
        groupMetadataProcessed = response.offset + response.films.length;
        if (
          response.next_offset === null ||
          response.offset + response.films.length >= response.total_candidates
        ) {
          break;
        }
        offset = response.next_offset;
      }
      groupMetadataProcessed = groupMetadataItems.length;
      groupMetadataStatus = 'complete';
      groupMetadataNotice = null;
      groupMetadataController = null;
      if (groupMetadataSummary.matched === 0) {
        clearRuntimeGenreSelection();
      }
    } catch (error) {
      if (token !== groupMetadataToken) {
        return;
      }
      failGroupMetadata(error, offset);
    }
  }

  async function runGroupMetadataEnrichment(startOffset: number) {
    if (!metadataActiveNow() || !output || groupMetadataItems.length === 0) {
      return;
    }
    const token = ++groupMetadataToken;
    groupMetadataController?.abort();
    const controller = new AbortController();
    groupMetadataController = controller;
    groupMetadataNotice = null;
    groupMetadataRetryNotBefore = 0;
    groupMetadataProcessed = startOffset > 0 ? startOffset : 0;
    groupMetadataStatus = 'loading';
    if (metadataMode === 'byok') {
      await runByokGroupMetadata(token, controller, startOffset);
    } else if (metadataMode === 'server') {
      await runServerGroupMetadata(token, controller, startOffset);
    } else {
      groupMetadataStatus = 'idle';
      groupMetadataController = null;
    }
  }

  function startGroupEnrichment(result: GroupWatchlistOutput) {
    clearGroupMetadata();
    if (!metadataActiveNow() || result.match_count === 0) {
      return;
    }
    const items = groupItemsFor(result);
    if (items.length === 0) {
      return;
    }
    groupMetadataItems = items;
    groupMetadataTotal = items.length;
    if (items.length > metadataMaxFilms) {
      groupMetadataStatus = 'limit';
      groupMetadataNotice = `Metadata enrichment is limited to ${metadataMaxFilms} matched films (${items.length} match your threshold). Raise the overlap threshold or use fewer watchlists, then compare again.`;
      return;
    }
    void runGroupMetadataEnrichment(0);
  }

  function cancelGroupMetadata() {
    if (groupMetadataStatus === 'loading') {
      groupMetadataController?.abort();
    }
  }

  function retryGroupMetadata() {
    if (!metadataActiveNow() || groupMetadataItems.length === 0) {
      return;
    }
    const remaining = retryRemaining(groupMetadataRetryNotBefore);
    if (remaining > 0) {
      groupMetadataNotice = `${TMDB_RATE_LIMITED_LEAD} Try again in ${remaining} second(s). Retry to load the remaining film details.`;
      return;
    }
    void runGroupMetadataEnrichment(groupMetadataResumeOffset);
  }

  function handleMetadataAuthFailure() {
    keyToken += 1;
    keyController?.abort();
    keyController = null;
    metadataTransport?.clearToken();
    resetRememberedSessionState();
    rememberToken = false;
    clearRuntimeGenreSelection();
    clearGroupMetadata();
    keyState = 'invalid';
    keyError = TMDB_AUTH_FAILED_MESSAGE;
    keyNotice = null;
    errors = [{ id: 'tmdb-key-input', text: TMDB_AUTH_FAILED_MESSAGE }];
    statusMessage = 'TMDB metadata is now off because the token was rejected.';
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

  async function validateKey(
    tokenValue: number,
    controller: AbortController,
    restored = false,
  ) {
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
        errors = errors.filter((error) => error.id !== 'tmdb-key-input');
        if (pendingRemember && pendingToken) {
          const saved = saveStoredTmdbSession(pendingToken, {
            savedAt: pendingSavedAt ?? Date.now(),
            requestCount: requestMeter?.count ?? tmdbRequestCount,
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
        statusMessage =
          'TMDB token accepted. TMDB posters, director, tagline, and synopsis are now available for shared films on this page.';
        if (output && output.match_count > 0) {
          startGroupEnrichment(output);
        }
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
          errors = errors.filter((error) => error.id !== 'tmdb-key-input');
          statusMessage = keyNotice;
          return;
        }
        keyState = 'invalid';
        keyError = TMDB_AUTH_FAILED_MESSAGE;
        keyNotice = null;
        errors = [{ id: 'tmdb-key-input', text: TMDB_AUTH_FAILED_MESSAGE }];
        statusMessage = 'TMDB token was not accepted.';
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
      statusMessage = keyNotice;
      errors = errors.filter((error) => error.id !== 'tmdb-key-input');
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
      statusMessage = keyNotice;
    }
  }

  function restoreRememberedToken() {
    if (!isByokMetadata) {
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
    statusMessage = 'Validating saved TMDB token…';
    void validateKey(keyToken, controller, true);
  }

  function handleKeyRememberChange(checked: boolean) {
    if (!isByokMetadata) {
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
          statusMessage =
            'Saved TMDB token removed from this device. The token stays active for this page session.';
        }
      }
    }
  }

  function prepareForKeyValidation(): { controller: AbortController; token: number } {
    keyToken += 1;
    keyController?.abort();
    const controller = new AbortController();
    keyController = controller;
    clearRuntimeGenreSelection();
    clearGroupMetadata();
    keyError = null;
    keyNotice = null;
    errors = errors.filter((error) => error.id !== 'tmdb-key-input');
    return { controller, token: keyToken };
  }

  function handleKeySubmit(raw: string) {
    if (!isByokMetadata) {
      return;
    }
    const normalized = normalizeTokenInput(raw);
    if (!normalized.ok) {
      const message = tokenInputError(normalized.code);
      keyError = message;
      errors = [{ id: 'tmdb-key-input', text: message }];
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
    statusMessage = 'Validating TMDB token…';
    void validateKey(token, controller);
  }

  function handleKeyRetry() {
    if (!isByokMetadata || keyState !== 'transient') {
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
    clearRuntimeGenreSelection();
    keyNotice = null;
    keyError = null;
    keyState = 'validating';
    statusMessage = 'Validating TMDB token…';
    void validateKey(keyToken, controller);
  }

  function handleKeyClear() {
    if (!isByokMetadata) {
      return;
    }
    keyToken += 1;
    keyController?.abort();
    keyController = null;
    metadataTransport?.clearToken();
    resetRememberedSessionState();
    rememberToken = false;
    clearRuntimeGenreSelection();
    clearGroupMetadata();
    keyState = 'idle';
    keyError = null;
    keyNotice = null;
    errors = errors.filter((error) => error.id !== 'tmdb-key-input');
    statusMessage = 'TMDB token cleared from this page.';
  }

  const CLEARED_NOTICE = 'Results cleared. Compare again to refresh.';

  let resultsInvalidated = $state(false);

  function withClearNotice(message: string, cleared: boolean): string {
    return cleared || resultsInvalidated ? `${message} ${CLEARED_NOTICE}` : message;
  }

  function clearFilterNoticeTimer() {
    if (filterNoticeTimer) {
      clearTimeout(filterNoticeTimer);
      filterNoticeTimer = null;
    }
  }

  function clearRuntimeGenreSelection() {
    runtimeMin = '';
    runtimeMax = '';
    selectedGenres = [];
    genresOpen = false;
    clearFilterNoticeTimer();
    pendingFilterNotice = null;
  }

  function filterNoticeMessage(): string | null {
    if (!output) {
      return null;
    }
    return filteredMatchCount === 0
      ? 'No matched films match these filters.'
      : `${filteredMatchCount} of ${output.match_count} matched film(s) match your filters.`;
  }

  function handleFilterChange(source?: 'year' | 'runtime' | 'genre') {
    clearFilterNoticeTimer();
    if (!output || parsedFilters.errors.length > 0) {
      pendingFilterNotice = null;
      return;
    }
    const message = filterNoticeMessage();
    if (!message) {
      pendingFilterNotice = null;
      return;
    }
    pendingFilterNotice = message;
    if (source !== 'year' && source !== 'runtime') {
      statusMessage = message;
      filterNoticeTimer = setTimeout(() => {
        filterNoticeTimer = null;
        if (pendingFilterNotice === message) {
          pendingFilterNotice = null;
        }
      }, 0);
      return;
    }
    filterNoticeTimer = setTimeout(() => {
      filterNoticeTimer = null;
      if (pendingFilterNotice === null) {
        return;
      }
      pendingFilterNotice = null;
      statusMessage = message;
    }, 150);
  }

  function clearGroupFilters() {
    clearFilterNoticeTimer();
    yearFrom = '';
    yearTo = '';
    requireKnownYear = false;
    runtimeMin = '';
    runtimeMax = '';
    selectedGenres = [];
    genresOpen = false;
    pendingFilterNotice = null;
    statusMessage = 'Filters cleared.';
  }

  function invalidateResults(): boolean {
    const hadOutput = output !== null;
    const wasComparing = comparing || compareController !== null;
    clearRuntimeGenreSelection();
    clearGroupMetadata();
    if (compareController) {
      compareController.abort();
      compareController = null;
    }
    if (wasComparing) {
      comparing = false;
    }
    if (hadOutput) {
      output = null;
    }
    if (hadOutput || wasComparing) {
      resultsInvalidated = true;
      statusMessage = CLEARED_NOTICE;
    }
    return resultsInvalidated;
  }

  function mergeError(id: string, text: string) {
    const index = errors.findIndex((error) => error.id === id);
    if (index >= 0) {
      errors[index] = { id, text };
    } else {
      errors = [...errors, { id, text }];
    }
  }

  function clampThreshold() {
    const max = Math.max(DEFAULT_THRESHOLD, rows.length);
    const raw = Number(threshold);
    threshold = Number.isFinite(raw)
      ? Math.min(Math.max(Math.trunc(raw), DEFAULT_THRESHOLD), max)
      : DEFAULT_THRESHOLD;
  }

  function invalidateRowParse(id: number) {
    parseControllers.get(id)?.abort();
    parseControllers.delete(id);
    parseTokens.set(id, (parseTokens.get(id) ?? 0) + 1);
  }

  function filenameStem(name: string): string {
    const base = name.split(/[\\/]/).pop() ?? name;
    const stem = base.replace(/\.csv$/i, '').trim();
    return (Array.from(stem).slice(0, MAX_LABEL_CHARS).join('') || 'Participant').trim();
  }

  function dedupeLabel(base: string, excludeId?: number): string {
    const existing = new Set(
      rows
        .filter((row) => row.id !== excludeId)
        .map((row) => unicodeLower(row.label.trim()))
        .filter((label) => label !== ''),
    );
    const normalizedBase =
      Array.from(base.trim() || 'Participant')
        .slice(0, MAX_LABEL_CHARS)
        .join('')
        .trim() || 'Participant';
    if (!existing.has(unicodeLower(normalizedBase))) {
      return normalizedBase;
    }
    let suffix = 2;
    while (true) {
      const suffixText = ` (${suffix})`;
      const maxBaseChars = MAX_LABEL_CHARS - Array.from(suffixText).length;
      const truncatedBase = Array.from(normalizedBase)
        .slice(0, maxBaseChars)
        .join('')
        .trim();
      const candidate = `${truncatedBase}${suffixText}`;
      if (!existing.has(unicodeLower(candidate))) {
        return candidate;
      }
      suffix += 1;
    }
  }

  function prevalidateFile(selected: File): string | null {
    if (!/\.csv$/i.test(selected.name)) {
      return 'Choose a .csv file exported from Letterboxd.';
    }
    if (selected.size > MAX_FILE_BYTES) {
      return 'The file exceeds the 2 MiB limit.';
    }
    return null;
  }

  function rowExists(id: number): boolean {
    return rows.some((row) => row.id === id);
  }

  async function parseRow(id: number, selected: File, cleared = false) {
    const token = (parseTokens.get(id) ?? 0) + 1;
    parseTokens.set(id, token);
    parseControllers.get(id)?.abort();
    const controller = new AbortController();
    parseControllers.set(id, controller);
    try {
      const data = await fileToBytes(selected);
      if (token !== parseTokens.get(id) || !rowExists(id) || controller.signal.aborted) {
        return;
      }
      if (data.byteLength > MAX_FILE_BYTES) {
        throw new CoreError('FILE_TOO_LARGE', 'The file exceeds the 2 MiB limit.');
      }
      const summary = await client.parseWatchlist(
        { filename: selected.name, bytes: data },
        controller.signal,
      );
      if (token !== parseTokens.get(id) || !rowExists(id) || controller.signal.aborted) {
        return;
      }
      updateRow(id, { bytes: data, stats: summary, status: 'ready', error: null });
      const rowLabel = rows.find((row) => row.id === id)?.label.trim() || 'watchlist';
      statusMessage = withClearNotice(
        `Loaded ${rowLabel}: ${summary.unique_film_count} film(s).`,
        cleared,
      );
    } catch (err) {
      if (
        (err instanceof CoreError && err.code === 'CANCELLED') ||
        token !== parseTokens.get(id) ||
        !rowExists(id)
      ) {
        return;
      }
      const message = err instanceof CoreError ? err.message : 'The file could not be read.';
      updateRow(id, { bytes: null, stats: null, status: 'error', error: message });
      mergeError(`participant-file-${id}`, message);
      statusMessage = cleared || resultsInvalidated ? CLEARED_NOTICE : '';
    }
  }

  async function handleRowFile(id: number, selected: File | null) {
    errors = [];
    const cleared = invalidateResults();
    invalidateRowParse(id);
    if (!selected) {
      updateRow(id, {
        file: null,
        bytes: null,
        status: 'empty',
        stats: null,
        error: null,
        confirmed: false,
      });
      if (!cleared) {
        statusMessage = '';
      }
      return;
    }
    const row = rows.find((item) => item.id === id);
    if (!row) {
      return;
    }
    const patch: Partial<ParticipantRow> = {
      file: selected,
      bytes: null,
      stats: null,
      status: 'reading',
      error: null,
      confirmed: false,
    };
    if (row.label.trim() === '') {
      patch.label = dedupeLabel(filenameStem(selected.name), id);
    }
    updateRow(id, patch);
    statusMessage = withClearNotice('Reading file…', cleared);
    await parseRow(id, selected, cleared);
  }

  function handleRowFileError(id: number, message: string) {
    const cleared = invalidateResults();
    invalidateRowParse(id);
    updateRow(id, {
      file: null,
      bytes: null,
      status: 'error',
      stats: null,
      error: message,
      confirmed: false,
    });
    mergeError(`participant-file-${id}`, message);
    statusMessage = cleared || resultsInvalidated ? CLEARED_NOTICE : '';
  }

  function handleRowConfirm(id: number, value: boolean) {
    const cleared = invalidateResults();
    updateRow(id, { confirmed: value });
    statusMessage = withClearNotice(
      value ? 'Renamed file confirmed.' : 'Renamed file confirmation cleared.',
      cleared,
    );
  }

  function handleLabelInput(id: number, value: string) {
    invalidateResults();
    updateRow(id, { label: value });
    errors = [];
  }

  async function addParticipant() {
    if (rows.length >= MAX_FILES_GROUP) {
      return;
    }
    invalidateResults();
    const row = makeRow();
    rows = [...rows, row];
    errors = [];
    await tick();
    focusElement(`participant-label-${row.id}`);
  }

  async function removeParticipant(id: number) {
    if (rows.length <= MIN_FILES_GROUP) {
      return;
    }
    const cleared = invalidateResults();
    invalidateRowParse(id);
    parseTokens.delete(id);
    parseControllers.delete(id);
    const index = rows.findIndex((row) => row.id === id);
    const neighbour = rows[index + 1] ?? rows[index - 1];
    rows = rows.filter((row) => row.id !== id);
    clampThreshold();
    errors = [];
    statusMessage = withClearNotice('Participant removed.', cleared);
    await tick();
    if (neighbour) {
      if (!focusElement(`remove-participant-${neighbour.id}`)) {
        focusElement('add-participant-button');
      }
    } else {
      focusElement('add-participant-button');
    }
  }

  async function handleMultiFiles(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const files = Array.from(input.files ?? []);
    input.value = '';
    errors = [];
    const cleared = invalidateResults();
    if (files.length === 0) {
      return;
    }
    const assignments: Array<{ id: number; file: File }> = [];
    let overflow = 0;
    for (const selected of files) {
      if (rows.length >= MAX_FILES_GROUP) {
        overflow += 1;
        continue;
      }
      let target = rows.find(
        (row) => row.file === null && row.status === 'empty' && row.label.trim() === '',
      );
      if (!target) {
        target = makeRow();
        rows = [...rows, target];
      }
      const label = dedupeLabel(filenameStem(selected.name), target.id);
      const preError = prevalidateFile(selected);
      if (preError) {
        updateRow(target.id, {
          file: selected,
          label,
          bytes: null,
          stats: null,
          status: 'error',
          error: preError,
          confirmed: false,
        });
        errors = [...errors, { id: `participant-file-${target.id}`, text: preError }];
        continue;
      }
      updateRow(target.id, {
        file: selected,
        label,
        bytes: null,
        stats: null,
        status: 'reading',
        error: null,
        confirmed: false,
      });
      assignments.push({ id: target.id, file: selected });
    }
    if (overflow > 0) {
      const message = `Only ${MAX_FILES_GROUP} participants can be added; ${overflow} file(s) were not added.`;
      errors = [...errors, { id: 'group-multi-files', text: message }];
    }
    if (assignments.length === 0) {
      if (overflow === 0 && errors.length === 0) {
        statusMessage = `At most ${MAX_FILES_GROUP} participants are allowed.`;
      }
      return;
    }
    if (overflow === 0) {
      statusMessage = withClearNotice('Reading files…', cleared);
    } else if (cleared) {
      statusMessage = CLEARED_NOTICE;
    }
    for (const assignment of assignments) {
      await parseRow(assignment.id, assignment.file, cleared);
    }
  }

  function handleThresholdChange() {
    clampThreshold();
    if (output) {
      void runCompare(false);
    } else if (compareController) {
      invalidateResults();
    }
  }

  async function runCompare(moveFocus: boolean) {
    const validation: SummaryError[] = [];
    if (rows.length < MIN_FILES_GROUP) {
      validation.push({
        id: 'add-participant-button',
        text: `Add at least ${MIN_FILES_GROUP} watchlists to find common films.`,
      });
    }
    if (rows.length > MAX_FILES_GROUP) {
      validation.push({
        id: 'add-participant-button',
        text: `At most ${MAX_FILES_GROUP} watchlists are allowed.`,
      });
    }
    const seenLabels = new Map<string, number>();
    rows.forEach((row, index) => {
      const label = row.label.trim();
      if (label === '') {
        validation.push({
          id: `participant-label-${row.id}`,
          text: `Enter a label for participant ${index + 1}.`,
        });
      } else {
        const lower = label.toLowerCase();
        const count = Array.from(label).length;
        if (count > MAX_LABEL_CHARS) {
          validation.push({
            id: `participant-label-${row.id}`,
            text: `Labels must be ${MAX_LABEL_CHARS} characters or fewer.`,
          });
        } else if (seenLabels.has(lower)) {
          const firstIndex = seenLabels.get(lower) ?? 0;
          validation.push({
            id: `participant-label-${row.id}`,
            text: `Labels must be unique (case-insensitive): participant ${index + 1} repeats participant ${firstIndex + 1}.`,
          });
        } else {
          seenLabels.set(lower, index);
        }
      }
      if (!row.file || row.status !== 'ready' || !row.stats || !row.bytes) {
        validation.push({
          id: `participant-file-${row.id}`,
          text: `Choose a valid watchlist CSV for participant ${index + 1}.`,
        });
      }
    });
    const thresholdNumber = Number(threshold);
    if (
      !Number.isInteger(thresholdNumber) ||
      thresholdNumber < DEFAULT_THRESHOLD ||
      thresholdNumber > rows.length
    ) {
      validation.push({
        id: 'overlap-threshold',
        text: `Choose an overlap threshold between ${DEFAULT_THRESHOLD} and ${Math.max(DEFAULT_THRESHOLD, rows.length)}.`,
      });
    }
    if (validation.length > 0) {
      errors = validation;
      statusMessage = '';
      return;
    }
    errors = [];
    clearFilterNoticeTimer();
    pendingFilterNotice = null;
    clearGroupMetadata();
    compareController?.abort();
    const controller = new AbortController();
    compareController = controller;
    comparing = true;
    try {
      const hadOutput = output !== null;
      const participants = rows.map((row) => ({
        filename: row.file!.name,
        label: row.label.trim(),
        bytes: row.bytes!,
      }));
      const result = await client.compareWatchlists(
        participants,
        { threshold: thresholdNumber },
        controller.signal,
      );
      if (controller.signal.aborted || compareController !== controller) {
        return;
      }
      output = result;
      resultsInvalidated = false;
      if (moveFocus || !hadOutput) {
        sortKey = 'overlap';
        sortDir = 'descending';
      }
      statusMessage = `${result.match_count} film(s) appear in at least ${result.threshold} of ${result.participant_count} watchlists.`;
      startGroupEnrichment(result);
      if (moveFocus) {
        await tick();
        focusElement('overlap-results-heading');
      }
    } catch (err) {
      if (
        (err instanceof CoreError && err.code === 'CANCELLED') ||
        controller.signal.aborted ||
        compareController !== controller
      ) {
        return;
      }
      output = null;
      const message = err instanceof CoreError ? err.message : 'The comparison could not be completed.';
      const code = err instanceof CoreError ? err.code : 'INTERNAL_ERROR';
      errors = [
        {
          id: code === 'THRESHOLD_EXCEEDS_PARTICIPANTS' ? 'overlap-threshold' : 'group-controls',
          text: message,
        },
      ];
      statusMessage = '';
    } finally {
      if (compareController === controller) {
        compareController = null;
        comparing = false;
      }
    }
  }

  function toggleSort(key: SortKey) {
    if (sortKey === key) {
      sortDir = sortDir === 'ascending' ? 'descending' : 'ascending';
    } else {
      sortKey = key;
      sortDir = key === 'overlap' ? 'descending' : 'ascending';
    }
    const label = key === 'overlap' ? 'overlap count' : key === 'title' ? 'film title' : 'year';
    statusMessage = `Sorted by ${label}, ${sortDir}.`;
  }

  function exportResults() {
    if (!output || output.match_count === 0 || filteredMatchCount === 0) {
      return;
    }
    downloadCsv(GROUP_EXPORT_FILENAME, buildGroupCsv(filteredSortedMatches));
    statusMessage = `Exported ${filteredMatchCount} film(s) to ${GROUP_EXPORT_FILENAME}.`;
  }

  async function startOver() {
    for (const controller of parseControllers.values()) {
      controller.abort();
    }
    parseControllers.clear();
    parseTokens.clear();
    compareController?.abort();
    compareController = null;
    clearRuntimeGenreSelection();
    clearFilterNoticeTimer();
    clearGroupMetadata();
    yearFrom = '';
    yearTo = '';
    requireKnownYear = false;
    pendingFilterNotice = null;
    rows = [makeRow(), makeRow()];
    threshold = DEFAULT_THRESHOLD;
    output = null;
    resultsInvalidated = false;
    errors = [];
    comparing = false;
    sortKey = 'overlap';
    sortDir = 'descending';
    statusMessage = 'Started over.';
    await tick();
    focusElement('group-heading');
  }
</script>

<AppShell {client} current="group">
  <Hero
    kicker="Compare"
    title="Group Watchlist Picker"
    subtitle={heroSubtitle}
    variant="compare"
    headingId="group-heading"
    headingTabindex={-1}
  />

  <div class="ps-panel">
    <ErrorSummary {errors} />
    <StatusRegion message={statusMessage} />
    <ExportGuidance />
    {#if client.runsLocally}
      <p class="hint">Files stay in your browser and are never uploaded.</p>
    {/if}

    <ol class="participant-list">
      {#each rows as row, index (row.id)}
        <ParticipantCard
          {row}
          {index}
          canRemove={rows.length > MIN_FILES_GROUP}
          labelError={fieldError(`participant-label-${row.id}`)}
          onlabel={(value) => handleLabelInput(row.id, value)}
          onfile={(selected) => {
            void handleRowFile(row.id, selected);
          }}
          onerror={(message) => handleRowFileError(row.id, message)}
          onconfirm={(value) => handleRowConfirm(row.id, value)}
          onremove={() => {
            void removeParticipant(row.id);
          }}
        />
      {/each}
    </ol>

    <div class="ps-batch">
      <div class="actions">
        <button
          type="button"
          id="add-participant-button"
          class="secondary"
          onclick={() => {
            void addParticipant();
          }}
          disabled={rows.length >= MAX_FILES_GROUP}>Add participant</button
        >
      </div>
      <div class="ps-batch__file">
        <label for="group-multi-files">Add CSV files…</label>
        <input
          id="group-multi-files"
          type="file"
          accept=".csv,text/csv"
          multiple
          onchange={handleMultiFiles}
        />
      </div>
    </div>
    {#if rows.length >= MAX_FILES_GROUP}
      <p class="hint">Maximum of {MAX_FILES_GROUP} participants reached.</p>
    {/if}
    {#if rows.length <= MIN_FILES_GROUP}
      <p class="hint">At least {MIN_FILES_GROUP} participants are required.</p>
    {/if}

    {#if isByokMetadata}
      <TmdbKeyPanel
        keyState={keyState}
        error={keyError}
        notice={keyNotice}
        variant="group"
        maxFilms={metadataMaxFilms}
        remember={rememberToken}
        rememberedUntil={rememberedUntil}
        rememberNotice={rememberNotice}
        requestCount={tmdbRequestCount}
        requestWarning={tmdbRequestWarning}
        onSubmit={handleKeySubmit}
        onClear={handleKeyClear}
        onRetry={handleKeyRetry}
        onRemember={handleKeyRememberChange}
      />
    {/if}

    {#if metadataBuildDisabled}
      <p class="hint" id="group-metadata-disabled-notice">
        {METADATA_DISABLED_NOTICE} Comparing, sorting, and CSV export still work without it; shared films
        keep placeholder posters.
      </p>
    {/if}

    <div class="ps-threshold">
      <div class="ps-threshold__row">
        <div class="field-group">
          <label for="overlap-threshold">
            Show films in at least how many watchlists? (2–{Math.max(MIN_FILES_GROUP, rows.length)})
          </label>
          <input
            id="overlap-threshold"
            type="number"
            inputmode="numeric"
            min="2"
            max={Math.max(MIN_FILES_GROUP, rows.length)}
            step="1"
            bind:value={threshold}
            onchange={handleThresholdChange}
            aria-describedby={fieldError('overlap-threshold') ? 'threshold-preview overlap-threshold-error' : 'threshold-preview'}
            aria-invalid={fieldError('overlap-threshold') ? 'true' : undefined}
          />
        </div>
        <p id="threshold-preview" class="hint">
          Films that show up in at least {thresholdPreview} of the {rows.length} watchlists
        </p>
      </div>
      {#if fieldError('overlap-threshold')}
        <p id="overlap-threshold-error" class="field-error">{fieldError('overlap-threshold')}</p>
      {/if}
    </div>

    <div class="actions" id="group-controls" tabindex="-1">
      <button
        type="button"
        id="compare-button"
        class="primary"
        onclick={() => {
          void runCompare(true);
        }}
        disabled={!canCompare}>{comparing ? 'Comparing…' : 'Find common films'}</button
      >
      {#if unconfirmedRenamed}
        <p class="hint">Confirm every renamed file above to enable the comparison.</p>
      {/if}
      <button
        type="button"
        id="start-over-button"
        class="secondary"
        onclick={() => {
          void startOver();
        }}>Start over</button
      >
    </div>
  </div>

  {#if output}
    <section class="results ps-results-section" aria-labelledby="overlap-results-heading">
      <h2 id="overlap-results-heading" tabindex="-1">
        Films that show up in at least {output.threshold} of the {output.participant_count} watchlists
      </h2>
      <p class="hint">
        {output.match_count} film(s) found from {output.unique_film_count} unique film(s).
        Participants: {output.participants
          .map((participant) => `${participant.label} (${participant.unique_film_count})`)
          .join(', ')}
      </p>

      {#if output.match_count > 0}
        {#if isByokMetadata && !metadataEnabled}
          <p class="hint" id="group-metadata-results-prompt">
            Add your TMDB token above to load posters, director, tagline, and synopsis for shared films.
          </p>
        {/if}
        {#if metadataEnabled}
          <div class="field-group" id="group-metadata-status">
            <p class="hint" id="group-metadata-disclosure">
              {#if isByokMetadata}
                TMDB posters, director, tagline, and synopsis load automatically for up to {metadataMaxFilms} matched
                shared films using your token. Only those shared film titles and years are sent directly
                from your browser to TMDB; poster images load from the TMDB CDN. Your watchlist files stay
                in your browser, and Project Shovel does not log these requests or store their contents.
              {:else}
                Sends the titles and years of up to {metadataMaxFilms} matched shared films through this
                site's API to TMDB. Nothing is stored or logged. Poster images load from the TMDB CDN.
              {/if}
            </p>
            {#if groupMetadataStatus === 'loading'}
              <p class="hint" id="group-metadata-progress">
                Loading film details… {groupMetadataProcessed} of {groupMetadataTotal} matched films.
              </p>
              <div class="actions">
                <button
                  type="button"
                  class="secondary"
                  id="group-metadata-cancel"
                  onclick={cancelGroupMetadata}>Cancel</button
                >
              </div>
            {/if}
            {#if groupMetadataStatus === 'limit'}
              <div class="empty-state" id="group-metadata-limit">
                <p>{groupMetadataNotice}</p>
              </div>
            {:else if groupMetadataNotice}
              <div class="empty-state" id="group-metadata-notice">
                <p>{groupMetadataNotice}</p>
                {#if groupMetadataStatus === 'partial' || groupMetadataStatus === 'error' || groupMetadataStatus === 'cancelled'}
                  <button
                    type="button"
                    class="secondary"
                    id="group-metadata-retry"
                    onclick={retryGroupMetadata}>Retry</button
                  >
                {/if}
              </div>
            {/if}
            {#if groupMetadataStatus === 'complete'}
              <p class="hint" id="group-metadata-summary">
                Matched {groupMetadataSummary.matched} of {groupMetadataTotal} matched films; ambiguous
                {groupMetadataSummary.ambiguous}, year mismatch {groupMetadataSummary.year_mismatch},
                unmatched {groupMetadataSummary.unmatched}, errors {groupMetadataSummary.error}.
              </p>
            {/if}
          </div>
        {:else if metadataUnavailableNotice}
          <p class="hint" id="group-metadata-unavailable">
            {#if metadataBuildDisabled}
              {METADATA_DISABLED_NOTICE} Shared films keep placeholder posters.
            {:else}
              TMDB metadata is not enabled on this server; shared films keep placeholder posters.
            {/if}
          </p>
        {/if}
      {/if}

      {#if output.match_count > 0}
        <FilterPanel
          bind:yearFrom
          bind:yearTo
          bind:requireKnownYear
          bind:runtimeMin
          bind:runtimeMax
          bind:selectedGenres
          bind:genresOpen
          yearMin={groupYearRange.min}
          yearMax={groupYearRange.max}
          yearHint="Uses CSV release years from the matched films; films with an unknown year are excluded while a year filter is active."
          runtimeEnabled={runtimeGenreReady}
          metadataControls={isByokMetadata || isServerMetadata}
          metadataDisclosureText={groupFilterDisclosure}
          metadataUnavailableMessage={groupFilterUnavailable}
          metadataComplete={groupMetadataStatus === 'complete'}
          metadataMatchSummary={groupMetadataSummary}
          metadataMatchLabel="matched"
          metadataMatchTotal={output.match_count}
          filterErrors={parsedFilters.errors}
          hasActiveFilters={hasActiveGroupFilters}
          filteredCount={filteredMatchCount}
          totalCount={output.match_count}
          countLabel="matched film(s)"
          onchange={handleFilterChange}
          onclear={clearGroupFilters}
        />
      {/if}

      {#if output.match_count > 0 && filteredMatchCount > 0}
        <div class="actions">
          <button
            type="button"
            id="export-group-csv"
            class="secondary"
            aria-describedby="export-group-hint"
            onclick={exportResults}>Export results (.csv)</button
          >
          <p id="export-group-hint" class="hint">
            Exports the films shown after filters in the current sort order. Formula-leading cells are
            prefixed for safety.
          </p>
        </div>
      {/if}

      {#if output.match_count === 0}
        <div class="empty-state">
          {#if output.unique_film_count === 0}
            <p>These watchlists contain no films to compare.</p>
          {:else}
            <p>No film appears in at least {output.threshold} of the {output.participant_count} watchlists.</p>
            <p>Try lowering the threshold or adding watchlists that share more films.</p>
          {/if}
        </div>
      {:else if filteredMatchCount === 0}
        <div class="empty-state" id="group-zero-filter-state">
          <p>No matched films match these filters.</p>
          <button
            type="button"
            class="secondary"
            id="group-clear-filters-button"
            onclick={clearGroupFilters}>Reset filters</button
          >
        </div>
      {:else}
        <ResultsTable
          matches={filteredSortedMatches}
          threshold={output.threshold}
          participantCount={output.participant_count}
          {sortKey}
          {sortDir}
          metadata={groupMetadata}
          ontoggle={toggleSort}
          onpagechange={(message) => {
            const prefix = pendingFilterNotice;
            pendingFilterNotice = null;
            statusMessage = prefix ? `${prefix} ${message}` : message;
          }}
        />
      {/if}
    </section>
  {/if}
</AppShell>
