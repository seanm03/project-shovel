<script lang="ts">
  import { onDestroy, onMount, tick } from 'svelte';
  import { focusElement, focusFirstResultHeading } from '../../lib/a11y/live';
  import AppShell from '../../lib/components/AppShell.svelte';
  import ErrorSummary from '../../lib/components/ErrorSummary.svelte';
  import ExportGuidance from '../../lib/components/ExportGuidance.svelte';
  import FileCard from '../../lib/components/FileCard.svelte';
  import FilmPoster from '../../lib/components/FilmPoster.svelte';
  import Hero from '../../lib/components/Hero.svelte';
  import StatusRegion from '../../lib/components/StatusRegion.svelte';
  import TmdbKeyPanel from '../../lib/components/TmdbKeyPanel.svelte';
  import {
    ByokMetadataTransport,
    CoreError,
    MAX_FILE_BYTES,
    MAX_SAMPLE_COUNT,
    byokMetadataCapabilities,
    capDisplayName,
    createCoreClient,
    createMetadataRuntime,
    fileToBytes,
    isSafeLetterboxdUri,
    normalizeTokenInput,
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
    type SummaryError,
    type WatchlistStats,
  } from '../../lib/core';
  import { buildRandomCsv, downloadCsv, RANDOM_EXPORT_FILENAME } from '../../lib/export/csv';
  import { GENRE_OPTIONS } from '../../lib/metadata/genres';

  let { client = createCoreClient() }: { client?: CoreClient } = $props();

  let file = $state<File | null>(null);
  let bytes = $state<Uint8Array | null>(null);
  let status = $state<'idle' | 'reading' | 'ready' | 'error'>('idle');
  let stats = $state<WatchlistStats | null>(null);
  let fileError = $state<string | null>(null);
  let confirmed = $state(false);
  let yearFrom = $state<string | number | null>('');
  let yearTo = $state<string | number | null>('');
  let requireKnownYear = $state(false);
  let runtimeMin = $state<string | number | null>('');
  let runtimeMax = $state<string | number | null>('');
  let selectedGenres = $state<number[]>([]);
  let genresOpen = $state(false);
  let genresTrigger: HTMLButtonElement | undefined = $state();
  let sampleCount = $state<number | undefined>(1);
  let picking = $state(false);
  let output = $state<RandomPickerOutput | null>(null);
  let errors = $state<SummaryError[]>([]);
  let statusMessage = $state('');
  let filteredCount = $state<number | null>(null);
  let filterCountAnnounced = false;
  let filterCountToken = 0;
  let fileToken = 0;
  let fileController: AbortController | null = null;
  let filterController: AbortController | null = null;
  let pickController: AbortController | null = null;

  let serverCapabilities = $state<Capabilities | undefined>(undefined);
  let metadataCapabilityLoaded = $state(false);
  let keyState = $state<'idle' | 'validating' | 'active' | 'invalid' | 'transient'>('idle');
  let keyError = $state<string | null>(null);
  let keyNotice = $state<string | null>(null);
  let keyToken = 0;
  let keyController: AbortController | null = null;
  let metadataTransport: ByokMetadataTransport | null = null;
  let candidateWanted = $state(false);
  let candidateFilms: MetadataCandidate[] = [];
  let resultsMetadata = $state<MetadataMap>({});
  let resultsMetadataLoading = $state(false);
  let resultsMetadataError = $state<string | null>(null);
  let resultsMetadataToken = 0;
  let resultsMetadataController: AbortController | null = null;
  let candidateMetadata = $state<MetadataMap>({});
  let candidateStatus = $state<'idle' | 'loading' | 'complete' | 'partial' | 'error'>('idle');
  let candidateSummary = $state<MetadataEnrichSummary>(emptySummary());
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
  let candidateDebounce: ReturnType<typeof setTimeout> | null = null;
  let metadataVersion = $state(0);
  let candidateRetryNotBefore = 0;
  let resultsRetryNotBefore = 0;

  const INVALID_KEY_MESSAGE =
    'TMDB rejected this token. Check that you pasted the API Read Access Token from your TMDB account settings, or generate a new token.';
  const metadataRuntime = $derived(createMetadataRuntime(client, serverCapabilities));
  const metadataMode = $derived(metadataRuntime.mode);
  const isByokMetadata = $derived(metadataMode === 'byok');
  const isServerMetadata = $derived(metadataMode === 'server');

  function emptySummary(): MetadataEnrichSummary {
    return { matched: 0, ambiguous: 0, year_mismatch: 0, unmatched: 0, error: 0 };
  }

  function addSummary(a: MetadataEnrichSummary, b: MetadataEnrichSummary): MetadataEnrichSummary {
    return {
      matched: a.matched + b.matched,
      ambiguous: a.ambiguous + b.ambiguous,
      year_mismatch: a.year_mismatch + b.year_mismatch,
      unmatched: a.unmatched + b.unmatched,
      error: a.error + b.error,
    };
  }

  onMount(() => {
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
    keyController?.abort();
    keyToken += 1;
    resultsMetadataController?.abort();
    candidateController?.abort();
    if (candidateDebounce) {
      clearTimeout(candidateDebounce);
    }
    metadataTransport?.clearToken();
    metadataTransport = null;
    client.dispose?.();
  });

  const needsConfirmation = $derived(Boolean(stats?.requires_confirmation));
  const confirmedOk = $derived(!needsConfirmation || confirmed);
  const hasFilms = $derived(stats !== null && stats.unique_film_count > 0);
  const displayFilename = $derived(stats?.filename_display || capDisplayName(file?.name ?? ''));
  const validSampleCount = $derived.by(() => {
    const count = Number(sampleCount);
    return Number.isInteger(count) && count >= 1 && count <= MAX_SAMPLE_COUNT ? count : null;
  });
  const sampleAtMin = $derived(validSampleCount === 1);
  const sampleAtMax = $derived(validSampleCount === MAX_SAMPLE_COUNT);
  const heroSubtitle = $derived(
    client.runsLocally
      ? 'Upload one watchlist CSV exported from Letterboxd. The draw happens in your browser; nothing is uploaded or stored.'
      : 'Upload one watchlist CSV exported from Letterboxd. The file is sent to the configured application service for this draw.',
  );
  const metadataCapability = $derived<MetadataCapabilities | undefined>(
    metadataMode === 'byok'
      ? byokMetadataCapabilities(keyState === 'active')
      : metadataRuntime.capabilities,
  );
  const metadataEnabled = $derived(metadataCapability?.enabled === true);
  const metadataMaxFilms = $derived(metadataCapability?.max_films ?? 250);
  const metadataBatchSize = $derived(Math.max(1, metadataCapability?.batch_size ?? 25));
  const metadataUnavailableNotice = $derived(
    metadataCapabilityLoaded && metadataMode === 'none' && !client.runsLocally,
  );
  const hasCandidateMetadata = $derived(Object.keys(candidateMetadata).length > 0);
  const candidateReady = $derived(
    metadataEnabled && candidateStatus === 'complete' && hasCandidateMetadata,
  );
  const runtimeControlsEnabled = $derived(
    metadataEnabled &&
      (candidateStatus === 'idle' || candidateStatus === 'loading' || candidateReady),
  );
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
      !(metadataSelectionPending && !candidateReady),
  );
  const genreSummary = $derived(
    selectedGenres.length === 0
      ? 'All genres'
      : selectedGenres.length === 1
        ? '1 genre selected'
        : `${selectedGenres.length} genres selected`,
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
      const filtersActive = Object.keys(filters).length > 0;
      if ((filterCountAnnounced || filtersActive) && stats) {
        statusMessage =
          count === 0
            ? 'No films match these filters.'
            : `${count} of ${stats.unique_film_count} film(s) match your filters.`;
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
    if (candidateDebounce) {
      clearTimeout(candidateDebounce);
      candidateDebounce = null;
    }
  }

  function invalidateCandidate(clearMetadata: boolean, clearSelections = true) {
    abortCandidateWork();
    candidateStatus = 'idle';
    candidateNotice = null;
    candidateResume = null;
    candidateRetryNotBefore = 0;
    if (clearMetadata) {
      candidateMetadata = {};
      candidateSummary = emptySummary();
      candidateTotal = 0;
      candidateProcessed = 0;
      candidateFilms = [];
      metadataVersion += 1;
    }
    if (clearSelections) {
      clearRuntimeSelection();
      candidateWanted = false;
    }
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

  function ensureByokTransport(): ByokMetadataTransport | null {
    if (metadataMode !== 'byok' || !client.tmdbMatcher) {
      return null;
    }
    if (!metadataTransport) {
      metadataTransport = new ByokMetadataTransport({ matcher: client.tmdbMatcher });
    }
    return metadataTransport;
  }

  function metadataActiveNow(): boolean {
    return metadataMode === 'server' || (metadataMode === 'byok' && keyState === 'active');
  }

  function handleMetadataAuthFailure() {
    const keepWanted = metadataMode === 'byok' ? candidateWanted : false;
    keyToken += 1;
    keyController?.abort();
    keyController = null;
    metadataTransport?.clearToken();
    invalidateCandidate(true, true);
    candidateWanted = keepWanted;
    candidateEnrichKey = null;
    clearResultsState();
    genresOpen = false;
    keyState = 'invalid';
    keyError = INVALID_KEY_MESSAGE;
    keyNotice = null;
    errors = [{ id: 'tmdb-key-input', text: INVALID_KEY_MESSAGE }];
    statusMessage = 'TMDB metadata is now off because the token was rejected.';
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

  function retryAfterSeconds(error: unknown): number | null {
    if (!(error instanceof CoreError)) {
      return null;
    }
    for (const detail of error.details) {
      if (!detail.startsWith('retry_after=')) {
        continue;
      }
      const value = Number(detail.slice('retry_after='.length));
      if (Number.isFinite(value) && value >= 0) {
        return Math.ceil(value);
      }
    }
    return null;
  }

  function retryWaitText(seconds: number | null): string {
    return seconds !== null && seconds > 0
      ? ` Try again in ${seconds} second(s).`
      : ' Wait a moment, then retry.';
  }

  function retryDeadline(error: unknown): number {
    const seconds = retryAfterSeconds(error);
    return seconds !== null && seconds > 0 ? Date.now() + seconds * 1_000 : 0;
  }

  function retryRemaining(notBefore: number): number {
    const remaining = notBefore - Date.now();
    return remaining > 0 ? Math.ceil(remaining / 1_000) : 0;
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
      return `TMDB is rate limiting requests right now.${retryWaitText(retryAfterSeconds(error))} Runtime and genre filters are unavailable until retry completes.`;
    }
    if (code === 'CANCELLED') {
      return 'Metadata enrichment was cancelled. Runtime and genre filters are unavailable until retry completes.';
    }
    if (code === 'API_UNAVAILABLE' || code === 'METADATA_UNAVAILABLE' || code === 'UPSTREAM_TIMEOUT') {
      return 'The metadata service could not be reached. Runtime and genre filters are unavailable until retry completes.';
    }
    const message =
      error instanceof CoreError && error.message
        ? error.message
        : 'Metadata enrichment could not be completed.';
    return `${message} Runtime and genre filters are unavailable until retry completes.`;
  }

  function failCandidateEnrichment(
    error: unknown,
    offset: number,
    summaryBefore: MetadataEnrichSummary,
    processedBefore: number,
    total: number,
  ) {
    if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
      handleMetadataAuthFailure();
      return;
    }
    candidateStatus = 'error';
    candidateSummary = summaryBefore;
    candidateProcessed = processedBefore;
    candidateTotal = total;
    candidateNotice = candidateErrorNotice(error);
    candidateRetryNotBefore = retryDeadline(error);
    candidateResume = { offset, summary: { ...summaryBefore }, processed: processedBefore, total };
    clearRuntimeSelection();
    candidateController = null;
  }

  async function runByokCandidateEnrichment(
    token: number,
    controller: AbortController,
    csvFilters: Filters,
    startOffset: number,
    keepProgress: boolean,
  ) {
    const transport = ensureByokTransport();
    if (!transport || !client.listMetadataCandidates || !file || !bytes) {
      failCandidateEnrichment(
        new CoreError('METADATA_UNAVAILABLE', 'TMDB metadata is unavailable.'),
        startOffset,
        { ...candidateSummary },
        candidateProcessed,
        candidateTotal,
      );
      return;
    }
    let summary = { ...candidateSummary };
    let processed = candidateProcessed;
    let total = candidateTotal;
    let currentIndex = Math.max(0, startOffset);
    try {
      if (startOffset === 0 || candidateFilms.length === 0) {
        const list = await client.listMetadataCandidates(
          { filename: file.name, bytes },
          Object.keys(csvFilters).length > 0 ? csvFilters : undefined,
          controller.signal,
        );
        if (token !== candidateToken) {
          return;
        }
        if (controller.signal.aborted) {
          failCandidateEnrichment(
            new CoreError('CANCELLED', 'The operation was cancelled.'),
            currentIndex,
            summary,
            processed,
            total,
          );
          return;
        }
        total = list.total_candidates;
        candidateTotal = total;
        candidateFilms = list.films;
        if (total > metadataMaxFilms) {
          candidateStatus = 'error';
          candidateNotice = `Metadata enrichment is limited to ${metadataMaxFilms} candidate films (${total} match your filters). Narrow your filters, for example by year, then retry.`;
          candidateResume = null;
          clearRuntimeSelection();
          candidateController = null;
          return;
        }
        if (total === 0 || candidateFilms.length === 0) {
          summary = emptySummary();
          processed = 0;
          candidateSummary = summary;
          candidateProcessed = 0;
          candidateStatus = 'complete';
          candidateNotice = null;
          metadataVersion += 1;
          clearRuntimeSelection();
          candidateController = null;
          return;
        }
        currentIndex = keepProgress ? currentIndex : 0;
      }
      while (currentIndex < candidateFilms.length) {
        if (token !== candidateToken) {
          return;
        }
        if (controller.signal.aborted) {
          failCandidateEnrichment(
            new CoreError('CANCELLED', 'The operation was cancelled.'),
            currentIndex,
            summary,
            processed,
            total,
          );
          return;
        }
        const chunk = candidateFilms.slice(currentIndex, currentIndex + metadataBatchSize);
        const summaryBefore = { ...summary };
        const processedBefore = processed;
        let response;
        try {
          response = await transport.enrichItems({ items: chunk }, { signal: controller.signal });
        } catch (error) {
          if (token !== candidateToken) {
            return;
          }
          if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
            handleMetadataAuthFailure();
            return;
          }
          failCandidateEnrichment(error, currentIndex, summaryBefore, processedBefore, total);
          return;
        }
        if (token !== candidateToken) {
          return;
        }
        if (controller.signal.aborted) {
          failCandidateEnrichment(
            new CoreError('CANCELLED', 'The operation was cancelled.'),
            currentIndex,
            summaryBefore,
            processedBefore,
            total,
          );
          return;
        }
        const batchHasError =
          response.summary.error > 0 || response.films.some((film) => film.status === 'error');
        if (batchHasError) {
          candidateStatus = 'partial';
          candidateNotice =
            'Some film details could not be loaded. Runtime and genre filters are disabled until retry completes.';
          candidateResume = {
            offset: currentIndex,
            summary: { ...summaryBefore },
            processed: processedBefore,
            total,
          };
          candidateSummary = summaryBefore;
          candidateProcessed = processedBefore;
          candidateTotal = total;
          clearRuntimeSelection();
          candidateController = null;
          return;
        }
        mergeEnrichedFilms(response.films, 'candidate');
        summary = addSummary(summary, response.summary);
        currentIndex += chunk.length;
        processed = currentIndex;
        candidateSummary = summary;
        candidateProcessed = processed;
        candidateTotal = total;
      }
      candidateProcessed = total;
      candidateStatus = 'complete';
      candidateNotice = null;
      candidateController = null;
      if (summary.matched === 0) {
        clearRuntimeSelection();
      }
    } catch (error) {
      if (token !== candidateToken) {
        return;
      }
      if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
        handleMetadataAuthFailure();
        return;
      }
      failCandidateEnrichment(error, currentIndex, summary, processed, total);
    }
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
        if (token !== candidateToken || controller.signal.aborted) {
          if (token === candidateToken && controller.signal.aborted) {
            failCandidateEnrichment(
              new CoreError('CANCELLED', 'Cancelled.'),
              offset,
              summary,
              processed,
              total,
            );
          }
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
          if (token !== candidateToken) {
            return;
          }
          if (error instanceof CoreError && error.code === 'METADATA_AUTH_FAILED') {
            handleMetadataAuthFailure();
            return;
          }
          failCandidateEnrichment(error, offset, summaryBefore, processedBefore, total);
          return;
        }
        if (token !== candidateToken) {
          return;
        }
        if (controller.signal.aborted) {
          failCandidateEnrichment(
            new CoreError('CANCELLED', 'Cancelled.'),
            offset,
            summaryBefore,
            processedBefore,
            total,
          );
          return;
        }
        total = response.total_candidates;
        candidateTotal = total;
        processed = response.offset + response.films.length;
        summary = addSummary(summary, response.summary);
        candidateSummary = summary;
        candidateProcessed = processed;
        const batchHasError =
          response.summary.error > 0 || response.films.some((film) => film.status === 'error');
        if (batchHasError) {
          candidateStatus = 'partial';
          candidateNotice =
            'Some film details could not be loaded. Runtime and genre filters are disabled until retry completes.';
          candidateResume = {
            offset: response.offset,
            summary: summaryBefore,
            processed: processedBefore,
            total,
          };
          candidateSummary = summaryBefore;
          candidateProcessed = processedBefore;
          clearRuntimeSelection();
          candidateController = null;
          return;
        }
        mergeEnrichedFilms(response.films, 'candidate');
        if (response.next_offset === null) {
          break;
        }
        offset = response.next_offset;
      }
      candidateProcessed = total;
      candidateStatus = 'complete';
      candidateNotice = null;
      candidateController = null;
      if (summary.matched === 0) {
        clearRuntimeSelection();
      }
    } catch (error) {
      if (token !== candidateToken) {
        return;
      }
      failCandidateEnrichment(error, offset, summary, processed, total);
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
      candidateSummary = emptySummary();
      candidateTotal = 0;
      candidateProcessed = 0;
      candidateFilms = [];
      metadataVersion += 1;
    }
    candidateEnrichKey = csvFilterKey;
    candidateResume = null;
    candidateNotice = null;
    candidateRetryNotBefore = 0;
    candidateStatus = 'loading';
    if (metadataMode === 'byok') {
      await runByokCandidateEnrichment(token, controller, csvFilters, startOffset, keepProgress);
    } else if (metadataMode === 'server') {
      await runServerCandidateEnrichment(token, controller, csvFilters, startOffset);
    } else {
      candidateStatus = 'idle';
      candidateController = null;
    }
  }

  function scheduleCandidateEnrichment(delayMs = 120) {
    if (candidateDebounce) {
      clearTimeout(candidateDebounce);
    }
    candidateDebounce = setTimeout(() => {
      candidateDebounce = null;
      void runCandidateEnrichment(0, false);
    }, delayMs);
  }

  function retryCandidateEnrichment() {
    if (!metadataActiveNow() || !candidateWanted) {
      return;
    }
    const remaining = retryRemaining(candidateRetryNotBefore);
    if (remaining > 0) {
      candidateNotice = `TMDB is rate limiting requests right now. Try again in ${remaining} second(s). Runtime and genre filters are unavailable until retry completes.`;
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
    if (!hasSelection) {
      candidateWanted = false;
      return;
    }
    if (!candidateWanted) {
      candidateWanted = true;
      candidateEnrichKey = csvFilterKey;
      if (candidateStatus === 'idle') {
        scheduleCandidateEnrichment(120);
      }
    }
  }

  function updateRuntimeMin(event: Event) {
    runtimeMin = (event.currentTarget as HTMLInputElement).value;
    handleRuntimeGenreChange();
  }

  function updateRuntimeMax(event: Event) {
    runtimeMax = (event.currentTarget as HTMLInputElement).value;
    handleRuntimeGenreChange();
  }

  $effect(() => {
    const key = csvFilterKey;
    const ready = status === 'ready' && stats !== null && bytes !== null && file !== null;
    void metadataEnabled;
    void candidateWanted;
    if (!ready) {
      candidateEnrichKey = null;
      return;
    }
    if (!metadataEnabled || !candidateWanted) {
      candidateEnrichKey = key;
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
    invalidateCandidate(true, false);
    scheduleCandidateEnrichment(300);
  });

  function mergeResultMetadata(films: MetadataEnrichFilm[]) {
    mergeEnrichedFilms(films, 'results');
  }

  function resultErrorNotice(error: unknown): string {
    if (error instanceof CoreError && error.code === 'RATE_LIMITED') {
      return `TMDB is rate limiting requests right now.${retryWaitText(retryAfterSeconds(error))} Retry to look them up again.`;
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
      const transport = ensureByokTransport();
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
            handleMetadataAuthFailure();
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
          handleMetadataAuthFailure();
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
      resultsMetadataError = `TMDB is rate limiting requests right now. Try again in ${remaining} second(s). Retry to look them up again.`;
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

  function tokenInputError(code: 'EMPTY' | 'INVALID' | 'TOO_LONG'): string {
    if (code === 'EMPTY') {
      return 'Enter your TMDB API Read Access Token.';
    }
    if (code === 'TOO_LONG') {
      return 'That value is too long to be a TMDB API Read Access Token. Paste only the token.';
    }
    return 'That value contains characters that cannot be part of a TMDB API Read Access Token.';
  }

  async function validateKey(tokenValue: number, controller: AbortController) {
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
        statusMessage =
          'TMDB token accepted. TMDB posters, director, tagline, and Runtime/Genres filters are now available for this page.';
        if (output) {
          void enrichPickedResults();
        }
        if (candidateWanted) {
          candidateEnrichKey = csvFilterKey;
          scheduleCandidateEnrichment(0);
        }
        return;
      }
      if (result.state === 'invalid') {
        transport.clearToken();
        keyState = 'invalid';
        keyError = INVALID_KEY_MESSAGE;
        keyNotice = null;
        errors = [{ id: 'tmdb-key-input', text: INVALID_KEY_MESSAGE }];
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
          ? `TMDB is rate limiting requests right now.${retryAfter}`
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

  function prepareForKeyValidation(): { controller: AbortController; token: number } {
    keyToken += 1;
    keyController?.abort();
    const controller = new AbortController();
    keyController = controller;
    invalidateCandidate(true, true);
    candidateEnrichKey = null;
    clearResultsState();
    genresOpen = false;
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
    invalidateCandidate(true, true);
    candidateWanted = false;
    candidateEnrichKey = null;
    clearResultsState();
    genresOpen = false;
    keyState = 'idle';
    keyError = null;
    keyNotice = null;
    errors = errors.filter((error) => error.id !== 'tmdb-key-input');
    statusMessage = 'TMDB token cleared from this page.';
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
    resetFilterCount();
    resetMetadataLifecycle();
    if (!selected) {
      file = null;
      bytes = null;
      stats = null;
      status = 'idle';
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
    resetFilterCount();
    resetMetadataLifecycle();
    statusMessage = 'File removed.';
    void tick().then(() => focusElement('random-watchlist-file'));
  }

  function parseYearField(raw: string | number | null | undefined): number | null | 'invalid' {
    if (raw === null || raw === undefined) {
      return null;
    }
    const trimmed = String(raw).trim();
    if (trimmed === '') {
      return null;
    }
    if (!/^\d+$/.test(trimmed)) {
      return 'invalid';
    }
    const value = Number(trimmed);
    if (!Number.isInteger(value) || value < 0 || value > 9999) {
      return 'invalid';
    }
    return value;
  }

  function parseRuntimeField(raw: string | number | null): number | null | 'invalid' {
    if (raw === null || raw === undefined) {
      return null;
    }
    const trimmed = String(raw).trim();
    if (trimmed === '') {
      return null;
    }
    if (!/^\d+$/.test(trimmed)) {
      return 'invalid';
    }
    const value = Number(trimmed);
    if (!Number.isInteger(value) || value < 1 || value > 1440) {
      return 'invalid';
    }
    return value;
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

  function buildFilters(): { filters: Filters; validation: SummaryError[] } {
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
    if (candidateReady) {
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

  function toggleGenres() {
    if (!runtimeControlsEnabled) {
      return;
    }
    genresOpen = !genresOpen;
  }

  function toggleGenre(id: number, checked: boolean) {
    if (checked) {
      if (!selectedGenres.includes(id)) {
        selectedGenres = [...selectedGenres, id];
      }
    } else {
      selectedGenres = selectedGenres.filter((genreId) => genreId !== id);
    }
  }

  function clearGenres() {
    if (selectedGenres.length === 0) {
      return;
    }
    selectedGenres = [];
    handleRuntimeGenreChange();
  }

  function handleGenresEscape(event: KeyboardEvent) {
    if (event.key === 'Escape' && genresOpen) {
      event.preventDefault();
      genresOpen = false;
      genresTrigger?.focus();
    }
  }

  function buildOptions(): { options: RandomRequestOptions | null; validation: SummaryError[] } {
    const { filters, validation } = buildFilters();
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
    requireKnownYear = false;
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

  async function pick(moveFocus: boolean, prefix = '') {
    if (picking || !file || !bytes || !stats) {
      return;
    }
    if (metadataSelectionPending && !candidateReady) {
      return;
    }
    const { options, validation } = buildOptions();
    if (!options) {
      errors = validation;
      statusMessage = '';
      return;
    }
    errors = [];
    picking = true;
    pickController?.abort();
    clearResultsState();
    const controller = new AbortController();
    pickController = controller;
    try {
      const result = await client.pickRandom(
        { filename: file.name, bytes },
        options,
        controller.signal,
        metadataRequestMap(),
      );
      if (controller.signal.aborted) {
        return;
      }
      output = result;
      const pickedTitles = result.results
        .map((film) => `${film.title} (${film.year !== null ? film.year : 'Year unknown'})`)
        .join(', ');
      const countMessage = `Picked ${result.results.length} film(s) from ${result.eligible_count} matching film(s)`;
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

      {#if file}
        <div class="actions">
          <button type="button" class="secondary ps-btn--danger" id="remove-file-button" onclick={removeFile}>
            Remove file
          </button>
        </div>
      {/if}

      {#if isByokMetadata}
        <TmdbKeyPanel
          keyState={keyState}
          error={keyError}
          notice={keyNotice}
          onSubmit={handleKeySubmit}
          onClear={handleKeyClear}
          onRetry={handleKeyRetry}
        />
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

        <details id="filters-section">
          <summary>Filters</summary>
          <div class="inline-controls">
            <div class="field-group">
              <label for="year-from">Released from</label>
              <input
                id="year-from"
                type="number"
                inputmode="numeric"
                min="0"
                max="9999"
                placeholder={stats.year_min !== null ? String(stats.year_min) : 'any'}
                bind:value={yearFrom}
                aria-invalid={fieldError('year-from') ? 'true' : undefined}
                aria-describedby={fieldError('year-from') ? 'year-from-error' : undefined}
              />
              {#if fieldError('year-from')}
                <p id="year-from-error" class="field-error">{fieldError('year-from')}</p>
              {/if}
            </div>
            <div class="field-group">
              <label for="year-to">Released to</label>
              <input
                id="year-to"
                type="number"
                inputmode="numeric"
                min="0"
                max="9999"
                placeholder={stats.year_max !== null ? String(stats.year_max) : 'any'}
                bind:value={yearTo}
                aria-invalid={fieldError('year-to') ? 'true' : undefined}
                aria-describedby={fieldError('year-to') ? 'year-to-error' : undefined}
              />
              {#if fieldError('year-to')}
                <p id="year-to-error" class="field-error">{fieldError('year-to')}</p>
              {/if}
            </div>
          </div>
          <div class="field-group">
            <label for="require-known-year" class="ps-check">
              <input id="require-known-year" type="checkbox" bind:checked={requireKnownYear} />
              <span>Only films with a known year</span>
            </label>
          </div>
          <p class="hint">
            Watchlist years run from {stats.year_min ?? 'unknown'} to {stats.year_max ?? 'unknown'} and
            options apply when you pick.
          </p>

          {#if isByokMetadata || isServerMetadata}
            {#if metadataEnabled}
              <p class="hint" id="metadata-filter-disclosure">
                {#if isByokMetadata}
                  Using Runtime or Genres automatically loads TMDB metadata for up to
                  {metadataMaxFilms} candidate films (after your year filters) directly from your browser to
                  TMDB using your token. Project Shovel does not store or log these requests. If more than
                  {metadataMaxFilms} candidates match, no request is sent until you narrow your filters.
                {:else}
                  Applies your year filters, then sends those candidate film titles and years (up to
                  {metadataMaxFilms}) through this site's API to TMDB. Nothing is stored or logged.
                {/if}
              </p>
            {/if}
            {#if candidateLoading}
              <p class="hint" id="metadata-enrich-progress">
                Enriching metadata… {candidateProcessed} of {candidateTotal > 0 ? candidateTotal : '…'} candidate films.
              </p>
              <div class="actions">
                <button
                  type="button"
                  class="secondary"
                  id="metadata-enrich-cancel"
                  onclick={cancelCandidateEnrichment}>Cancel</button
                >
              </div>
            {/if}
            {#if candidateNotice}
              <div class="empty-state" id="metadata-enrich-notice">
                <p>{candidateNotice}</p>
                <button
                  type="button"
                  class="secondary"
                  id="metadata-enrich-retry"
                  onclick={retryCandidateEnrichment}>Retry</button
                >
              </div>
            {/if}

            <fieldset class="field-group" disabled={!runtimeControlsEnabled}>
              <legend>Runtime (minutes)</legend>
              <div class="inline-controls">
                <div class="field-group">
                  <label for="runtime-min">From</label>
                  <input
                    id="runtime-min"
                    type="number"
                    inputmode="numeric"
                    min="1"
                    max="1440"
                    placeholder="Any"
                    value={runtimeMin ?? ''}
                    oninput={updateRuntimeMin}
                    disabled={!runtimeControlsEnabled}
                    aria-invalid={fieldError('runtime-min') ? 'true' : undefined}
                    aria-describedby={fieldError('runtime-min') ? 'runtime-hint runtime-min-error' : 'runtime-hint'}
                  />
                  {#if fieldError('runtime-min')}
                    <p id="runtime-min-error" class="field-error">{fieldError('runtime-min')}</p>
                  {/if}
                </div>
                <div class="field-group">
                  <label for="runtime-max">To</label>
                  <input
                    id="runtime-max"
                    type="number"
                    inputmode="numeric"
                    min="1"
                    max="1440"
                    placeholder="Any"
                    value={runtimeMax ?? ''}
                    oninput={updateRuntimeMax}
                    disabled={!runtimeControlsEnabled}
                    aria-invalid={fieldError('runtime-max') ? 'true' : undefined}
                    aria-describedby={fieldError('runtime-max') ? 'runtime-hint runtime-max-error' : 'runtime-hint'}
                  />
                  {#if fieldError('runtime-max')}
                    <p id="runtime-max-error" class="field-error">{fieldError('runtime-max')}</p>
                  {/if}
                </div>
              </div>
              <p class="hint" id="runtime-hint">
                Blank = no limit; films missing runtime are excluded while active.
              </p>
            </fieldset>

            <!-- svelte-ignore a11y_no_static_element_interactions -->
            <div class="field-group" onkeydown={handleGenresEscape}>
              <button
                type="button"
                id="genres-trigger"
                class="secondary"
                aria-expanded={genresOpen ? 'true' : 'false'}
                aria-controls="genres-panel"
                aria-describedby="genres-hint"
                disabled={!runtimeControlsEnabled}
                bind:this={genresTrigger}
                onclick={toggleGenres}
                onkeydown={handleGenresEscape}
              >Genres: {genreSummary}</button>
              <div id="genres-panel" class="genre-panel" hidden={!genresOpen}>
                <fieldset disabled={!runtimeControlsEnabled}>
                  <legend class="visually-hidden">Filter by genres</legend>
                  <ul class="genre-list">
                    {#each GENRE_OPTIONS as genre (genre.id)}
                      <li>
                        <label class="ps-check">
                          <input
                            type="checkbox"
                            id={`genre-${genre.id}`}
                            checked={selectedGenres.includes(genre.id)}
                            disabled={!runtimeControlsEnabled}
                            onchange={(event) => {
                              toggleGenre(genre.id, event.currentTarget.checked);
                              handleRuntimeGenreChange();
                            }}
                          />
                          <span dir="auto">{genre.name}</span>
                        </label>
                      </li>
                    {/each}
                  </ul>
                  <button
                    type="button"
                    class="secondary"
                    id="clear-genres-button"
                    disabled={!runtimeControlsEnabled}
                    aria-disabled={selectedGenres.length === 0 ? 'true' : undefined}
                    onclick={clearGenres}>Clear genres</button
                  >
                </fieldset>
              </div>
              <p class="hint" id="genres-hint">
                All genres when none are selected. Selected genres match films in any chosen genre,
                combined with year and runtime; films missing genre data are excluded while active.
              </p>
            </div>

            {#if !runtimeControlsEnabled}
              <p class="hint" id="metadata-filter-unavailable">
                {#if !metadataEnabled}
                  {keyState === 'validating'
                    ? 'Verifying your TMDB token before runtime and genre filters become available.'
                    : 'Enter your TMDB API Read Access Token to use runtime and genre filters.'}
                {:else if candidateLoading}
                  Runtime and genre filters will apply when TMDB metadata loading completes.
                {:else if candidateStatus === 'partial' || candidateStatus === 'error'}
                  Runtime and genre filters are disabled until metadata enrichment completes for this candidate set.
                {:else if candidateStatus === 'complete' && !hasCandidateMetadata}
                  No candidate films matched metadata; runtime and genre filters are unavailable.
                {:else}
                  Runtime and genre filters require TMDB metadata.
                {/if}
              </p>
            {/if}
            {#if candidateStatus === 'complete'}
              <p class="hint" id="metadata-match-summary">
                Matched {candidateSummary.matched} of {candidateTotal} candidate films; ambiguous
                {candidateSummary.ambiguous}, year mismatch {candidateSummary.year_mismatch}, unmatched
                {candidateSummary.unmatched}, errors {candidateSummary.error}.
              </p>
              <p class="hint" id="metadata-match-hint">
                Films missing runtime or genre metadata are excluded only while that constraint is
                active.
              </p>
            {/if}
          {:else if metadataUnavailableNotice}
            <p class="hint" id="metadata-unavailable-notice">
              Runtime and genre filters require the optional metadata service, which is not enabled on
              this server.
            </p>
          {/if}

          <p class="hint" id="filter-match-count">
            {filteredCount !== null
              ? `${filteredCount} of ${stats.unique_film_count} film(s) match your filters.`
              : ''}
          </p>
        </details>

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
      {#if isByokMetadata && !metadataEnabled}
        <p class="hint" id="metadata-results-prompt">
          Add your TMDB token above to load posters, director, and tagline for picks.
        </p>
      {/if}
      {#if metadataEnabled}
        <div class="field-group" id="metadata-results-status">
          <p class="hint" id="metadata-results-disclosure">
            {#if isByokMetadata}
              TMDB posters, director, and tagline load automatically for your 1–10 picks using your token.
              Only the picked films' titles and years are sent directly from your browser to TMDB; poster
              images load from the TMDB CDN. Project Shovel does not store or log these requests.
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
                <p class="hint result-card__meta">from {displayFilename} · {index + 1} of {output.eligible_count} matching films</p>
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
