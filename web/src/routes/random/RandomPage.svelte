<script lang="ts">
  import { onDestroy, tick } from 'svelte';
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
    type Filters,
    type RandomPickerOutput,
    type RandomRequestOptions,
    type SummaryError,
    type WatchlistStats,
  } from '../../lib/core';
  import { buildRandomCsv, downloadCsv, RANDOM_EXPORT_FILENAME } from '../../lib/export/csv';

  let { client = createCoreClient() }: { client?: CoreClient } = $props();

  let file = $state<File | null>(null);
  let bytes = $state<Uint8Array | null>(null);
  let status = $state<'idle' | 'reading' | 'ready' | 'error'>('idle');
  let stats = $state<WatchlistStats | null>(null);
  let fileError = $state<string | null>(null);
  let confirmed = $state(false);
  let yearFrom = $state<string | number>('');
  let yearTo = $state<string | number>('');
  let requireKnownYear = $state(false);
  let titleContains = $state('');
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

  onDestroy(() => {
    fileController?.abort();
    filterController?.abort();
    pickController?.abort();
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
    void [status, stats, bytes, file, yearFrom, yearTo, requireKnownYear, titleContains];
    if (!ready) {
      filteredCount = null;
      return;
    }
    const timer = setTimeout(() => {
      void refreshFilterCount();
    }, 120);
    return () => clearTimeout(timer);
  });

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
    statusMessage = 'File removed.';
    void tick().then(() => focusElement('random-watchlist-file'));
  }

  function parseYearField(raw: string | number): number | null | 'invalid' {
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

  function buildFilters(): { filters: Filters; validation: SummaryError[] } {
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
    const trimmedTitle = titleContains.trim();
    if (trimmedTitle !== '') {
      if (Array.from(trimmedTitle).length > 100) {
        validation.push({
          id: 'title-contains',
          text: 'Title text must be 100 characters or fewer.',
        });
      } else {
        filters.title_contains = trimmedTitle;
      }
    }
    return { filters, validation };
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
    titleContains = '';
    errors = errors.filter(
      (error) => !['year-from', 'year-to', 'title-contains'].includes(error.id),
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
            <div class="field-group">
              <label for="title-contains">Title contains</label>
              <input
                id="title-contains"
                type="text"
                maxlength="100"
                bind:value={titleContains}
                aria-invalid={fieldError('title-contains') ? 'true' : undefined}
                aria-describedby={fieldError('title-contains') ? 'title-contains-error' : undefined}
              />
              {#if fieldError('title-contains')}
                <p id="title-contains-error" class="field-error">{fieldError('title-contains')}</p>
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
      {#if output}
        <div
          class={output.results.length > 4 ? 'ps-result-grid ps-result-grid--compact' : 'ps-result-grid'}
          data-result-count={output.results.length}
        >
          {#each output.results as result, index}
            <article class="result-card">
              <div class="result-card__poster">
                <FilmPoster title={result.title} year={result.year} />
              </div>
              <div class="result-card__body">
                <h3 id={`result-heading-${index}`} tabindex="-1">
                  <span dir="auto">{result.title}</span> ({result.year !== null ? result.year : 'Year unknown'})
                </h3>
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
