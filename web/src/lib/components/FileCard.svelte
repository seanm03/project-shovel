<script lang="ts">
  import { capDisplayName, MAX_FILE_BYTES, type WatchlistStats } from '../core/client';

  let {
    inputId,
    label,
    file = null,
    status = 'idle',
    stats = null,
    error = null,
    confirmed = false,
    onfile,
    onerror,
    onconfirm,
  }: {
    inputId: string;
    label: string;
    file?: File | null;
    status?: 'empty' | 'idle' | 'reading' | 'ready' | 'error';
    stats?: WatchlistStats | null;
    error?: string | null;
    confirmed?: boolean;
    onfile: (file: File | null) => void;
    onerror: (message: string) => void;
    onconfirm: (confirmed: boolean) => void;
  } = $props();

  let inputEl: HTMLInputElement | undefined = $state();

  const displayName = $derived(stats?.filename_display || capDisplayName(file?.name ?? ''));
  const yearRangeText = $derived(
    stats && stats.year_min !== null && stats.year_max !== null
      ? ` (${stats.year_min}–${stats.year_max})`
      : '',
  );

  $effect(() => {
    if (!file && inputEl) {
      inputEl.value = '';
    }
  });

  function handleChange(event: Event) {
    const target = event.currentTarget as HTMLInputElement;
    const selected = target.files?.[0] ?? null;
    onconfirm(false);
    if (!selected) {
      onfile(null);
      return;
    }
    if (!/\.csv$/i.test(selected.name)) {
      target.value = '';
      onerror('Choose a .csv file exported from Letterboxd.');
      return;
    }
    if (selected.size > MAX_FILE_BYTES) {
      target.value = '';
      onerror('The file exceeds the 2 MiB limit.');
      return;
    }
    onfile(selected);
  }

  function handleConfirm(event: Event) {
    onconfirm((event.currentTarget as HTMLInputElement).checked);
  }
</script>

<div class={error ? 'upload-card upload-card--error' : 'upload-card'}>
  <label for={inputId}>{label}</label>
  <input
    id={inputId}
    bind:this={inputEl}
    type="file"
    accept=".csv,text/csv"
    aria-invalid={error ? 'true' : undefined}
    aria-describedby={error ? `${inputId}-error` : undefined}
    onchange={handleChange}
  />

  {#if file}
    <p class="filename" dir="auto">{displayName}</p>
  {/if}

  {#if status === 'ready'}
    <span class="ps-file-status">Ready</span>
  {/if}

  {#if status === 'reading'}
    <p class="hint">Reading file…</p>
  {/if}

  {#if error}
    <p id={`${inputId}-error`} class="field-error">{error}</p>
  {/if}

  {#if status === 'ready' && stats}
    <p class="stats-summary">Found {stats.unique_film_count} film(s){yearRangeText}.</p>
    {#if stats.skipped_rows > 0 || stats.missing_year_rows > 0 || stats.duplicates_removed > 0 || stats.invalid_uri_rows > 0}
      <ul class="stats-list">
        {#if stats.skipped_rows > 0}
          <li>{stats.skipped_rows} row(s) skipped</li>
        {/if}
        {#if stats.missing_year_rows > 0}
          <li>{stats.missing_year_rows} row(s) without a known year</li>
        {/if}
        {#if stats.duplicates_removed > 0}
          <li>{stats.duplicates_removed} duplicate row(s) removed</li>
        {/if}
        {#if stats.invalid_uri_rows > 0}
          <li>{stats.invalid_uri_rows} row(s) without a valid Letterboxd link</li>
        {/if}
      </ul>
    {/if}
  {/if}

  {#if status === 'ready' && stats?.requires_confirmation}
    <fieldset class="confirm">
      <legend>This file is named <span class="confirm__legend-name" dir="auto">{displayName}</span>, not watchlist.csv.</legend>
      <p id={`${inputId}-confirm-help`}>
        Letterboxd exports also include watched.csv and likes/films.csv, which use the same columns.
        Confirm this is the watchlist file from your Letterboxd export ZIP.
      </p>
      <label for={`${inputId}-confirm`} class="ps-check">
        <input
          id={`${inputId}-confirm`}
          type="checkbox"
          checked={confirmed}
          aria-describedby={`${inputId}-confirm-help`}
          onchange={handleConfirm}
        />
        <span>I confirm this is my watchlist export (not watched or liked films).</span>
      </label>
    </fieldset>
  {/if}
</div>
