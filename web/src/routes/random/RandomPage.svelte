<script lang="ts">
  import { tick } from 'svelte';
  import { focusElement, focusFirstResultHeading } from '../../lib/a11y/live';
  import AppShell from '../../lib/components/AppShell.svelte';
  import ErrorSummary from '../../lib/components/ErrorSummary.svelte';
  import ExportGuidance from '../../lib/components/ExportGuidance.svelte';
  import FileCard from '../../lib/components/FileCard.svelte';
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

  const needsConfirmation = $derived(Boolean(stats?.requires_confirmation));
  const confirmedOk = $derived(!needsConfirmation || confirmed);
  const hasFilms = $derived(stats !== null && stats.unique_film_count > 0);
  const canPick = $derived(status === 'ready' && stats !== null && hasFilms && confirmedOk && !picking);
  const displayFilename = $derived(stats?.filename_display || capDisplayName(file?.name ?? ''));

  async function handleFile(selected: File | null) {
    errors = [];
    output = null;
    confirmed = false;
    fileError = null;
    if (!selected) {
      file = null;
      bytes = null;
      stats = null;
      status = 'idle';
      statusMessage = 'File removed.';
      return;
    }
    file = selected;
    stats = null;
    status = 'reading';
    statusMessage = 'Reading file…';
    try {
      const data = await fileToBytes(selected);
      if (data.byteLength > MAX_FILE_BYTES) {
        throw new CoreError('FILE_TOO_LARGE', 'The file exceeds the 2 MiB limit.');
      }
      const summary = await client.parseWatchlist({ filename: selected.name, bytes: data });
      bytes = data;
      stats = summary;
      status = 'ready';
      statusMessage = `Loaded watchlist. Found ${summary.unique_film_count} film(s).`;
      if (summary.requires_confirmation) {
        statusMessage = `Loaded imported file. Confirm it is your watchlist export before picking. Found ${summary.unique_film_count} film(s).`;
      }
    } catch (err) {
      bytes = null;
      stats = null;
      status = 'error';
      const message = err instanceof CoreError ? err.message : 'The file could not be read.';
      fileError = message;
      statusMessage = `Could not read the file: ${message}`;
    }
  }

  function handleFileError(message: string) {
    file = null;
    bytes = null;
    stats = null;
    output = null;
    confirmed = false;
    status = 'error';
    fileError = message;
    statusMessage = `The file was not accepted: ${message}`;
  }

  function handleConfirm(value: boolean) {
    confirmed = value;
    statusMessage = value ? 'Renamed file confirmed.' : 'Renamed file confirmation cleared.';
  }

  function removeFile() {
    file = null;
    bytes = null;
    stats = null;
    output = null;
    confirmed = false;
    fileError = null;
    errors = [];
    status = 'idle';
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

  function buildOptions(): { options: RandomRequestOptions | null; validation: SummaryError[] } {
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

  async function pick(moveFocus: boolean, prefix = '') {
    if (picking || !file || !bytes || !stats) {
      return;
    }
    const { options, validation } = buildOptions();
    if (!options) {
      errors = validation;
      statusMessage = 'Fix the highlighted options and try again.';
      return;
    }
    errors = [];
    picking = true;
    try {
      const result = await client.pickRandom({ filename: file.name, bytes }, options);
      output = result;
      statusMessage = `${prefix}Picked ${result.results.length} film(s) from ${result.eligible_count} matching film(s).`;
      if (moveFocus) {
        await tick();
        focusFirstResultHeading('result-heading-');
      }
    } catch (err) {
      output = null;
      const code = err instanceof CoreError ? err.code : 'INTERNAL_ERROR';
      const message = err instanceof CoreError ? err.message : 'The pick could not be completed.';
      errors = [
        {
          id: code === 'INSUFFICIENT_ELIGIBLE_FILMS' ? 'sample-count' : 'random-watchlist-file',
          text: message,
        },
      ];
      statusMessage = `Pick failed: ${message}`;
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
</script>

<AppShell {client} current="random">
  <h1>Pick a film for me</h1>
  <p>
    Upload one watchlist CSV exported from Letterboxd. The draw happens in your browser and
    nothing is uploaded or stored.
  </p>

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
      <button type="button" class="secondary" id="remove-file-button" onclick={removeFile}>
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

    <details>
      <summary>Filters and options</summary>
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
          />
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
          />
        </div>
        <div class="field-group">
          <label for="title-contains">Title contains</label>
          <input id="title-contains" type="text" maxlength="100" bind:value={titleContains} />
        </div>
      </div>
      <div class="field-group">
        <label for="require-known-year">
          <input id="require-known-year" type="checkbox" bind:checked={requireKnownYear} />
          Only films with a known year
        </label>
      </div>
      <p class="hint">
        Watchlist years run from {stats.year_min ?? 'unknown'} to {stats.year_max ?? 'unknown'} and
        options apply when you pick.
      </p>
    </details>

    <div class="field-group">
      <label for="sample-count">How many films? (1–{MAX_SAMPLE_COUNT})</label>
      <input
        id="sample-count"
        type="number"
        min="1"
        max={MAX_SAMPLE_COUNT}
        step="1"
        bind:value={sampleCount}
        aria-describedby="sample-count-hint"
      />
      <p id="sample-count-hint" class="hint">
        Default is 1. Each roll is an independent random draw, not a rotation through the list.
      </p>
    </div>

    <div class="actions">
      <button type="button" id="pick-button" onclick={handlePick} disabled={!canPick}>
        {picking ? 'Picking…' : 'Pick for me!'}
      </button>
      {#if needsConfirmation && !confirmed}
        <p class="hint">Confirm the renamed file above to enable picking.</p>
      {/if}
    </div>

    {#if output}
      <section class="results" aria-labelledby="results-heading">
        <h2 id="results-heading">
          Your pick{output.results.length > 1 ? 's' : ''}
        </h2>
        <p class="hint">{output.results.length} of {output.eligible_count} matching film(s) · from {displayFilename}</p>
        {#each output.results as result, index}
          <article class="result-card">
            <h2 id={`result-heading-${index}`} tabindex="-1">
              {result.title} ({result.year !== null ? result.year : 'Year unknown'})
            </h2>
            {#if result.letterboxd_uri}
              {#if isSafeLetterboxdUri(result.letterboxd_uri)}
                <p>
                  <a
                    href={result.letterboxd_uri}
                    target="_blank"
                    rel="noopener noreferrer"
                  >View on Letterboxd <span class="visually-hidden">(opens in a new tab)</span></a>
                </p>
              {:else}
                <p>{result.letterboxd_uri}</p>
              {/if}
            {/if}
            <p class="hint">from {displayFilename} · {index + 1} of {output.eligible_count} matching films</p>
          </article>
        {/each}
        <div class="actions">
          <button type="button" id="roll-again-button" onclick={rollAgain}>Roll again</button>
        </div>
      </section>
    {/if}
  {/if}
</AppShell>
