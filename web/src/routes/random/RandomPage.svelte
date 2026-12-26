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
  import {
    CoreError,
    MAX_FILE_BYTES,
    MAX_SAMPLE_COUNT,
    capDisplayName,
    createCoreClient,
    fileToBytes,
    isSafeLetterboxdUri,
    type CoreClient,
    type FilmMetadata,
    type Filters,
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
  import { deriveDedupeKey, deriveResultKeys } from '../../lib/metadata/keys';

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

  let metadataCapability = $state<MetadataCapabilities | undefined>(undefined);
  let metadataCapabilityLoaded = $state(false);
  let resultsConsent = $state(false);
  let filtersConsent = $state(false);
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
          metadataCapability = capabilities.metadata;
        }
      } catch {
        if (!cancelled) {
          metadataCapability = undefined;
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
    resultsMetadataController?.abort();
    candidateController?.abort();
    if (candidateDebounce) {
      clearTimeout(candidateDebounce);
    }
    client.dispose?.();
  });

  const needsConfirmation = $derived(Boolean(stats?.requires_confirmation));
  const confirmedOk = $derived(!needsConfirmation || confirmed);
  const hasFilms = $derived(stats !== null && stats.unique_film_count > 0);
  const canPick = $derived(
    status === 'ready' &&
      stats !== null &&
      hasFilms &&
      confirmedOk &&
      !picking &&
      filteredCount !== 0,
  );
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
  const metadataEnabled = $derived(metadataCapability?.enabled === true);
  const metadataMaxFilms = $derived(metadataCapability?.max_films ?? 250);
  const metadataBatchSize = $derived(Math.max(1, metadataCapability?.batch_size ?? 25));
  const metadataUnavailableNotice = $derived(
    metadataCapabilityLoaded && !metadataEnabled && !client.runsLocally,
  );
  const hasCandidateMetadata = $derived(Object.keys(candidateMetadata).length > 0);
  const candidateReady = $derived(
    metadataEnabled && filtersConsent && candidateStatus === 'complete' && hasCandidateMetadata,
  );
  const runtimeControlsEnabled = $derived(candidateReady);
  const candidateLoading = $derived(candidateStatus === 'loading');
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

  function invalidateCandidate(clearMetadata: boolean) {
    candidateToken += 1;
    candidateController?.abort();
    candidateController = null;
    if (candidateDebounce) {
      clearTimeout(candidateDebounce);
      candidateDebounce = null;
    }
    candidateStatus = 'idle';
    candidateNotice = null;
    candidateResume = null;
    if (clearMetadata) {
      candidateMetadata = {};
      candidateSummary = emptySummary();
      candidateTotal = 0;
      candidateProcessed = 0;
      metadataVersion += 1;
    }
    clearRuntimeSelection();
  }

  function resetMetadataLifecycle() {
    invalidateCandidate(true);
    candidateEnrichKey = null;
    resultsMetadataToken += 1;
    resultsMetadataController?.abort();
    resultsMetadataController = null;
    resultsMetadata = {};
    resultsMetadataError = null;
    resultsMetadataLoading = false;
    resultsConsent = false;
    filtersConsent = false;
    genresOpen = false;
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
      return 'The metadata service is rate limited. Wait a moment, then retry.';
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
    candidateStatus = 'error';
    candidateSummary = summaryBefore;
    candidateProcessed = processedBefore;
    candidateTotal = total;
    candidateNotice = candidateErrorNotice(error);
    candidateResume = { offset, summary: { ...summaryBefore }, processed: processedBefore, total };
    clearRuntimeSelection();
    candidateController = null;
  }

  async function runCandidateEnrichment(startOffset: number, keepProgress: boolean) {
    if (!metadataEnabled || !client.enrichMetadata || !file || !bytes || !stats || status !== 'ready') {
      return;
    }
    if (!filtersConsent) {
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
      metadataVersion += 1;
    }
    candidateEnrichKey = csvFilterKey;
    candidateResume = null;
    candidateNotice = null;
    candidateStatus = 'loading';
    let offset = startOffset;
    let summary = { ...candidateSummary };
    let processed = candidateProcessed;
    let total = candidateTotal;
    try {
      for (;;) {
        if (token !== candidateToken || controller.signal.aborted) {
          if (token === candidateToken && controller.signal.aborted) {
            failCandidateEnrichment(new CoreError('CANCELLED', 'Cancelled.'), offset, summary, processed, total);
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
    } catch (error) {
      if (token !== candidateToken) {
        return;
      }
      failCandidateEnrichment(error, offset, summary, processed, total);
    }
  }

  function scheduleCandidateEnrichment() {
    if (candidateDebounce) {
      clearTimeout(candidateDebounce);
    }
    candidateDebounce = setTimeout(() => {
      candidateDebounce = null;
      void runCandidateEnrichment(0, false);
    }, 120);
  }

  function retryCandidateEnrichment() {
    if (!filtersConsent) {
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

  function handleFiltersConsent(event: Event) {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    filtersConsent = checked;
    if (checked) {
      candidateEnrichKey = csvFilterKey;
      void runCandidateEnrichment(0, false);
    } else {
      invalidateCandidate(true);
      candidateEnrichKey = csvFilterKey;
    }
  }

  $effect(() => {
    const key = csvFilterKey;
    const ready = status === 'ready' && stats !== null && bytes !== null && file !== null;
    void metadataEnabled;
    void filtersConsent;
    if (!ready) {
      candidateEnrichKey = null;
      return;
    }
    if (!metadataEnabled || !filtersConsent) {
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
    invalidateCandidate(true);
    scheduleCandidateEnrichment();
  });

  function mergeResultMetadata(films: MetadataEnrichFilm[]) {
    mergeEnrichedFilms(films, 'results');
  }

  async function enrichPickedResults() {
    if (!metadataEnabled || !resultsConsent || !client.enrichMetadata || !output || !file || !bytes) {
      return;
    }
    const keys = deriveResultKeys(output.results);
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
      if (error instanceof CoreError && error.code === 'CANCELLED' && !resultsConsent) {
        return;
      }
      const message =
        error instanceof CoreError && error.message
          ? error.message
          : 'Film details could not be loaded.';
      resultsMetadataError = `${message} Retry to look them up again.`;
    } finally {
      if (token === resultsMetadataToken) {
        resultsMetadataLoading = false;
      }
    }
  }

  function handleResultsConsent(event: Event) {
    const checked = (event.currentTarget as HTMLInputElement).checked;
    resultsConsent = checked;
    if (checked) {
      void enrichPickedResults();
    } else {
      resultsMetadataToken += 1;
      resultsMetadataController?.abort();
      resultsMetadataController = null;
      resultsMetadata = {};
      resultsMetadataError = null;
      resultsMetadataLoading = false;
    }
  }

  function retryResultsEnrichment() {
    void enrichPickedResults();
  }

  function metadataForResult(result: ResultFilm): FilmMetadata | null {
    if (!metadataEnabled) {
      return null;
    }
    const allow = resultsConsent || (filtersConsent && candidateReady);
    if (!allow) {
      return null;
    }
    const key = deriveDedupeKey(result);
    if (key) {
      if (resultsConsent && resultsMetadata[key]) {
        return resultsMetadata[key];
      }
      if (candidateReady && candidateMetadata[key]) {
        return candidateMetadata[key];
      }
    }
    return result.metadata ?? null;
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

  function parseYearField(raw: string | number | null): number | null | 'invalid' {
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
    if (runtimeControlsEnabled) {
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
    statusMessage = 'Filters cleared.';
  }

  async function pick(moveFocus: boolean, prefix = '') {
    if (picking || !file || !bytes || !stats) {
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
      if (metadataEnabled && resultsConsent) {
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

          {#if metadataEnabled}
            <div class="field-group" id="metadata-filter-optin">
              <label for="metadata-filter-opt-in" class="ps-check">
                <input
                  id="metadata-filter-opt-in"
                  type="checkbox"
                  checked={filtersConsent}
                  onchange={handleFiltersConsent}
                />
                <span>Enrich filters with TMDB metadata (opt-in)</span>
              </label>
              <p class="hint" id="metadata-filter-disclosure">
                Applies your year filters, then sends those candidate film titles and years (up to
                {metadataMaxFilms}) through this site's API to TMDB. Nothing is stored or logged.
              </p>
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
            </div>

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
                    bind:value={runtimeMin}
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
                    bind:value={runtimeMax}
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
                            onchange={(event) => toggleGenre(genre.id, event.currentTarget.checked)}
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
                {candidateLoading
                  ? 'Runtime and genre filters are unavailable while metadata enrichment is in progress.'
                  : candidateStatus === 'partial' || candidateStatus === 'error'
                    ? 'Runtime and genre filters are disabled until metadata enrichment completes for this candidate set.'
                    : filtersConsent && candidateStatus === 'complete' && !hasCandidateMetadata
                      ? 'No candidate films matched metadata; runtime and genre filters are unavailable.'
                      : 'Turn on metadata enrichment to use runtime and genre filters.'}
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
      {#if metadataEnabled}
        <div class="field-group" id="metadata-results-optin">
          <label for="metadata-results-opt-in" class="ps-check">
            <input
              id="metadata-results-opt-in"
              type="checkbox"
              checked={resultsConsent}
              onchange={handleResultsConsent}
            />
            <span>Show TMDB posters and film details for picks (opt-in)</span>
          </label>
          <p class="hint" id="metadata-results-disclosure">
            Sends only the titles and years of your 1–10 picked films through this site's API to TMDB.
            Nothing is stored or logged. Poster images load from the TMDB CDN.
          </p>
          {#if resultsConsent && resultsMetadataLoading}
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
