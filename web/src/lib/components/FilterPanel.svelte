<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { MetadataEnrichSummary, SummaryError } from '../core/client';
  import { GENRE_OPTIONS } from '../metadata/genres';
  import { genreSummary } from '../metadata/filters';

  interface FilterPanelProps {
    sectionId?: string;
    yearFrom?: string | number | null;
    yearTo?: string | number | null;
    requireKnownYear?: boolean;
    runtimeMin?: string | number | null;
    runtimeMax?: string | number | null;
    selectedGenres?: number[];
    genresOpen?: boolean;
    yearMin?: number | null;
    yearMax?: number | null;
    yearHint: string;
    runtimeEnabled: boolean;
    runtimeHint?: string;
    genresHint?: string;
    metadataControls: boolean;
    metadataDisclosureText?: string | null;
    metadataLoading?: boolean;
    metadataLoadingText?: string;
    onmetadataCancel?: () => void;
    metadataNotice?: string | null;
    onmetadataRetry?: () => void;
    metadataUnavailableMessage?: string | null;
    onclearMetadataSelection?: () => void;
    metadataComplete?: boolean;
    metadataMatchSummary?: MetadataEnrichSummary | null;
    metadataMatchLabel?: 'candidate' | 'matched' | 'checked candidate';
    metadataMatchTotal?: number;
    fallbackUnavailableNotice?: string | null;
    filterErrors?: SummaryError[];
    hasActiveFilters: boolean;
    filteredCount?: number | null;
    totalCount?: number | null;
    countLabel?: string;
    onchange?: (source: 'year' | 'runtime' | 'genre') => void;
    onclear: () => void;
    extraFilters?: Snippet;
  }

  let {
    sectionId = 'filters-section',
    yearFrom = $bindable(''),
    yearTo = $bindable(''),
    requireKnownYear = $bindable(false),
    runtimeMin = $bindable(''),
    runtimeMax = $bindable(''),
    selectedGenres = $bindable<number[]>([]),
    genresOpen = $bindable(false),
    yearMin = null,
    yearMax = null,
    yearHint,
    runtimeEnabled,
    runtimeHint = 'Blank = no limit; films missing runtime are excluded while active.',
    genresHint = 'All genres when none are selected. Selected genres match films in any chosen genre, combined with year and runtime; films missing genre data are excluded while active.',
    metadataControls,
    metadataDisclosureText = null,
    metadataLoading = false,
    metadataLoadingText = '',
    onmetadataCancel,
    metadataNotice = null,
    onmetadataRetry,
    metadataUnavailableMessage = null,
    onclearMetadataSelection,
    metadataComplete = false,
    metadataMatchSummary = null,
    metadataMatchLabel = 'candidate',
    metadataMatchTotal = 0,
    fallbackUnavailableNotice = null,
    filterErrors = [],
    hasActiveFilters,
    filteredCount = null,
    totalCount = null,
    countLabel = 'film(s)',
    onchange,
    onclear,
    extraFilters,
  }: FilterPanelProps = $props();

  let genresTrigger: HTMLButtonElement | undefined = $state();

  const hasRuntimeGenreSelection = $derived(
    String(runtimeMin ?? '').trim() !== '' ||
      String(runtimeMax ?? '').trim() !== '' ||
      selectedGenres.length > 0,
  );

  function fieldError(id: string): string | undefined {
    return filterErrors.find((error) => error.id === id)?.text;
  }

  function handleYearInput(field: 'from' | 'to', event: Event) {
    const raw = (event.currentTarget as HTMLInputElement).value;
    const value = raw === '' ? null : Number(raw);
    if (field === 'from') {
      yearFrom = value;
    } else {
      yearTo = value;
    }
    onchange?.('year');
  }

  function handleKnownYearChange(event: Event) {
    requireKnownYear = (event.currentTarget as HTMLInputElement).checked;
    onchange?.('year');
  }

  function handleRuntimeInput(field: 'min' | 'max', event: Event) {
    const value = (event.currentTarget as HTMLInputElement).value;
    if (field === 'min') {
      runtimeMin = value;
    } else {
      runtimeMax = value;
    }
    onchange?.('runtime');
  }

  function toggleGenres() {
    if (!runtimeEnabled) {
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
    onchange?.('genre');
  }

  function clearGenres() {
    if (selectedGenres.length === 0) {
      return;
    }
    selectedGenres = [];
    onchange?.('genre');
  }

  function handleGenresEscape(event: KeyboardEvent) {
    if (event.key === 'Escape' && genresOpen) {
      event.preventDefault();
      genresOpen = false;
      genresTrigger?.focus();
    }
  }
</script>

<details id={sectionId}>
  <summary>Filters</summary>
  <fieldset class="field-group">
    <legend>Release Year</legend>
    <div class="ps-range">
      <div class="field-group">
        <label class="visually-hidden" for="year-from">Release year from</label>
        <input
          id="year-from"
          type="number"
          inputmode="numeric"
          min="0"
          max="9999"
          placeholder={yearMin !== null ? String(yearMin) : 'any'}
          value={yearFrom ?? ''}
          oninput={(event) => handleYearInput('from', event)}
          aria-invalid={fieldError('year-from') ? 'true' : undefined}
          aria-describedby={fieldError('year-from') ? 'year-from-error' : undefined}
        />
        {#if fieldError('year-from')}
          <p id="year-from-error" class="field-error">{fieldError('year-from')}</p>
        {/if}
      </div>
      <span class="ps-range__sep" aria-hidden="true">–</span>
      <div class="field-group">
        <label class="visually-hidden" for="year-to">Release year to</label>
        <input
          id="year-to"
          type="number"
          inputmode="numeric"
          min="0"
          max="9999"
          placeholder={yearMax !== null ? String(yearMax) : 'any'}
          value={yearTo ?? ''}
          oninput={(event) => handleYearInput('to', event)}
          aria-invalid={fieldError('year-to') ? 'true' : undefined}
          aria-describedby={fieldError('year-to') ? 'year-to-error' : undefined}
        />
        {#if fieldError('year-to')}
          <p id="year-to-error" class="field-error">{fieldError('year-to')}</p>
        {/if}
      </div>
    </div>
  </fieldset>
  <div class="field-group">
    <label for="require-known-year" class="ps-check">
      <input
        id="require-known-year"
        type="checkbox"
        checked={requireKnownYear}
        onchange={handleKnownYearChange}
      />
      <span>Only films with a known year</span>
    </label>
  </div>
  <p class="hint">{yearHint}</p>

  {#if metadataControls}
    {#if metadataDisclosureText}
      <p class="hint" id="metadata-filter-disclosure">{metadataDisclosureText}</p>
    {/if}
    {#if metadataLoading}
      <p class="hint" id="metadata-enrich-progress">{metadataLoadingText}</p>
      <div class="actions">
        <button
          type="button"
          class="secondary"
          id="metadata-enrich-cancel"
          onclick={onmetadataCancel}>Cancel</button
        >
      </div>
    {/if}
    {#if metadataNotice}
      <div class="empty-state" id="metadata-enrich-notice">
        <p>{metadataNotice}</p>
        <button
          type="button"
          class="secondary"
          id="metadata-enrich-retry"
          onclick={onmetadataRetry}>Retry</button
        >
      </div>
    {/if}

    <fieldset class="field-group" disabled={!runtimeEnabled}>
      <legend>Runtime (minutes)</legend>
      <div class="ps-range">
        <div class="field-group">
          <label class="visually-hidden" for="runtime-min">Minimum runtime</label>
          <input
            id="runtime-min"
            type="number"
            inputmode="numeric"
            min="1"
            max="1440"
            placeholder="Any"
            value={runtimeMin ?? ''}
            oninput={(event) => handleRuntimeInput('min', event)}
            disabled={!runtimeEnabled}
            aria-invalid={fieldError('runtime-min') ? 'true' : undefined}
            aria-describedby={fieldError('runtime-min') ? 'runtime-hint runtime-min-error' : 'runtime-hint'}
          />
          {#if fieldError('runtime-min')}
            <p id="runtime-min-error" class="field-error">{fieldError('runtime-min')}</p>
          {/if}
        </div>
        <span class="ps-range__sep" aria-hidden="true">–</span>
        <div class="field-group">
          <label class="visually-hidden" for="runtime-max">Maximum runtime</label>
          <input
            id="runtime-max"
            type="number"
            inputmode="numeric"
            min="1"
            max="1440"
            placeholder="Any"
            value={runtimeMax ?? ''}
            oninput={(event) => handleRuntimeInput('max', event)}
            disabled={!runtimeEnabled}
            aria-invalid={fieldError('runtime-max') ? 'true' : undefined}
            aria-describedby={fieldError('runtime-max') ? 'runtime-hint runtime-max-error' : 'runtime-hint'}
          />
          {#if fieldError('runtime-max')}
            <p id="runtime-max-error" class="field-error">{fieldError('runtime-max')}</p>
          {/if}
        </div>
      </div>
      <p class="hint" id="runtime-hint">{runtimeHint}</p>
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
        disabled={!runtimeEnabled}
        bind:this={genresTrigger}
        onclick={toggleGenres}
        onkeydown={handleGenresEscape}
      >Genres: {genreSummary(selectedGenres)}</button>
      <div id="genres-panel" class="genre-panel" hidden={!genresOpen}>
        <fieldset disabled={!runtimeEnabled}>
          <legend class="visually-hidden">Filter by genres</legend>
          <ul class="genre-list">
            {#each GENRE_OPTIONS as genre (genre.id)}
              <li>
                <label class="ps-check">
                  <input
                    type="checkbox"
                    id={`genre-${genre.id}`}
                    checked={selectedGenres.includes(genre.id)}
                    disabled={!runtimeEnabled}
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
            disabled={!runtimeEnabled}
            aria-disabled={selectedGenres.length === 0 ? 'true' : undefined}
            onclick={clearGenres}>Clear genres</button
          >
        </fieldset>
      </div>
      <p class="hint" id="genres-hint">{genresHint}</p>
    </div>

    {#if extraFilters}
      {@render extraFilters()}
    {/if}

    {#if !runtimeEnabled && metadataUnavailableMessage}
      <p class="hint" id="metadata-filter-unavailable">{metadataUnavailableMessage}</p>
    {/if}
    {#if !runtimeEnabled && hasRuntimeGenreSelection && onclearMetadataSelection}
      <div class="actions">
        <button
          type="button"
          class="secondary"
          id="clear-metadata-filters-button"
          onclick={onclearMetadataSelection}>Clear runtime and genre filters</button
        >
      </div>
    {/if}
    {#if metadataComplete && metadataMatchSummary}
      <p class="hint" id="metadata-match-summary">
        Matched {metadataMatchSummary.matched} of {metadataMatchTotal} {metadataMatchLabel} films; ambiguous
        {metadataMatchSummary.ambiguous}, year mismatch {metadataMatchSummary.year_mismatch}, unmatched
        {metadataMatchSummary.unmatched}, errors {metadataMatchSummary.error}.
      </p>
      <p class="hint" id="metadata-match-hint">
        Films missing runtime or genre metadata are excluded only while that constraint is active.
      </p>
    {/if}
  {:else if fallbackUnavailableNotice}
    <p class="hint" id="metadata-unavailable-notice">{fallbackUnavailableNotice}</p>
  {/if}

  <div class="actions">
    <button
      type="button"
      class="secondary"
      id="reset-filters-button"
      disabled={!hasActiveFilters}
      onclick={onclear}>Reset filters</button
    >
  </div>

  <p class="hint" id="filter-match-count" hidden={filteredCount === null}>
    {filteredCount !== null ? `${filteredCount} of ${totalCount ?? 0} ${countLabel} match your filters.` : ''}
  </p>
</details>
