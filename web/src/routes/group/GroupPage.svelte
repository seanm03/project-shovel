<script lang="ts">
  import { tick } from 'svelte';
  import { focusElement } from '../../lib/a11y/live';
  import AppShell from '../../lib/components/AppShell.svelte';
  import ErrorSummary from '../../lib/components/ErrorSummary.svelte';
  import ExportGuidance from '../../lib/components/ExportGuidance.svelte';
  import FileCard from '../../lib/components/FileCard.svelte';
  import StatusRegion from '../../lib/components/StatusRegion.svelte';
  import {
    CoreError,
    DEFAULT_THRESHOLD,
    MAX_FILES_GROUP,
    MAX_FILE_BYTES,
    MAX_LABEL_CHARS,
    MIN_FILES_GROUP,
    createCoreClient,
    fileToBytes,
    isSafeLetterboxdUri,
    unicodeLower,
    type CoreClient,
    type GroupMatch,
    type GroupWatchlistOutput,
    type SummaryError,
    type WatchlistStats,
  } from '../../lib/core';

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

  function updateRow(id: number, patch: Partial<ParticipantRow>) {
    const index = rows.findIndex((row) => row.id === id);
    if (index >= 0) {
      rows[index] = { ...rows[index], ...patch };
    }
  }

  function fieldError(id: string): string | undefined {
    return errors.find((error) => error.id === id)?.text;
  }

  function invalidateResults() {
    if (output) {
      output = null;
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

  async function parseRow(id: number, selected: File) {
    const token = (parseTokens.get(id) ?? 0) + 1;
    parseTokens.set(id, token);
    try {
      const data = await fileToBytes(selected);
      if (token !== parseTokens.get(id) || !rowExists(id)) {
        return;
      }
      if (data.byteLength > MAX_FILE_BYTES) {
        throw new CoreError('FILE_TOO_LARGE', 'The file exceeds the 2 MiB limit.');
      }
      const summary = await client.parseWatchlist({ filename: selected.name, bytes: data });
      if (token !== parseTokens.get(id) || !rowExists(id)) {
        return;
      }
      updateRow(id, { bytes: data, stats: summary, status: 'ready', error: null });
      const rowLabel = rows.find((row) => row.id === id)?.label.trim() || 'watchlist';
      statusMessage = `Loaded ${rowLabel}: ${summary.unique_film_count} film(s).`;
    } catch (err) {
      if (token !== parseTokens.get(id) || !rowExists(id)) {
        return;
      }
      const message = err instanceof CoreError ? err.message : 'The file could not be read.';
      updateRow(id, { bytes: null, stats: null, status: 'error', error: message });
      statusMessage = `Could not read the file: ${message}`;
    }
  }

  async function handleRowFile(id: number, selected: File | null) {
    errors = [];
    invalidateResults();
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
    statusMessage = 'Reading file…';
    await parseRow(id, selected);
  }

  function handleRowFileError(id: number, message: string) {
    invalidateResults();
    invalidateRowParse(id);
    updateRow(id, {
      file: null,
      bytes: null,
      status: 'error',
      stats: null,
      error: message,
      confirmed: false,
    });
    statusMessage = `The file was not accepted: ${message}`;
  }

  function handleRowConfirm(id: number, value: boolean) {
    invalidateResults();
    updateRow(id, { confirmed: value });
    statusMessage = value ? 'Renamed file confirmed.' : 'Renamed file confirmation cleared.';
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
    invalidateResults();
    invalidateRowParse(id);
    parseTokens.delete(id);
    const index = rows.findIndex((row) => row.id === id);
    const neighbour = rows[index + 1] ?? rows[index - 1];
    rows = rows.filter((row) => row.id !== id);
    clampThreshold();
    errors = [];
    statusMessage = 'Participant removed.';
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
    invalidateResults();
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
        statusMessage = `The file was not accepted: ${preError}`;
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
      statusMessage = message;
    }
    if (assignments.length === 0) {
      if (overflow === 0 && errors.length === 0) {
        statusMessage = `At most ${MAX_FILES_GROUP} participants are allowed.`;
      }
      return;
    }
    if (overflow === 0) {
      statusMessage = 'Reading files…';
    }
    for (const assignment of assignments) {
      await parseRow(assignment.id, assignment.file);
    }
  }

  function handleThresholdChange() {
    clampThreshold();
    if (output) {
      void runCompare(false);
    }
  }

  async function runCompare(moveFocus: boolean) {
    if (comparing) {
      return;
    }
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
      statusMessage = 'Fix the highlighted fields and try again.';
      return;
    }
    errors = [];
    comparing = true;
    try {
      const hadOutput = output !== null;
      const participants = rows.map((row) => ({
        filename: row.file!.name,
        label: row.label.trim(),
        bytes: row.bytes!,
      }));
      const result = await client.compareWatchlists(participants, { threshold: thresholdNumber });
      output = result;
      if (moveFocus || !hadOutput) {
        sortKey = 'overlap';
        sortDir = 'descending';
      }
      statusMessage = `${result.match_count} film(s) appear in at least ${result.threshold} of ${result.participant_count} watchlists.`;
      if (moveFocus) {
        await tick();
        focusElement('overlap-results-heading');
      }
    } catch (err) {
      output = null;
      const message = err instanceof CoreError ? err.message : 'The comparison could not be completed.';
      const code = err instanceof CoreError ? err.code : 'INTERNAL_ERROR';
      errors = [
        {
          id: code === 'THRESHOLD_EXCEEDS_PARTICIPANTS' ? 'overlap-threshold' : 'group-controls',
          text: message,
        },
      ];
      statusMessage = `Comparison failed: ${message}`;
    } finally {
      comparing = false;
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

  function ariaSort(key: SortKey): SortDirection | 'none' {
    return sortKey === key ? sortDir : 'none';
  }

  function formatSortHint(key: SortKey): string {
    if (sortKey !== key) {
      return '';
    }
    return sortDir === 'ascending' ? ' (sorted ascending)' : ' (sorted descending)';
  }

  async function startOver() {
    parseTokens.clear();
    rows = [makeRow(), makeRow()];
    threshold = DEFAULT_THRESHOLD;
    output = null;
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
  <h1 id="group-heading" tabindex="-1">Find common films</h1>
  <p>
    Upload two to ten watchlist CSV files exported from Letterboxd.
    {#if client.runsLocally}
      Everything is compared in your browser; nothing is uploaded or stored.
    {:else}
      The files are compared by the application.
    {/if}
  </p>

  <ErrorSummary {errors} />
  <StatusRegion message={statusMessage} />
  <ExportGuidance />
  {#if client.runsLocally}
    <p class="hint">Files stay in your browser and are never uploaded.</p>
  {/if}

  <ol class="participant-list">
  {#each rows as row, index (row.id)}
    <li class="participant-row">
      <div class="field-group">
        <label for={`participant-label-${row.id}`}>Label for participant {index + 1}</label>
        <input
          id={`participant-label-${row.id}`}
          type="text"
          maxlength={MAX_LABEL_CHARS}
          value={row.label}
          oninput={(event) => handleLabelInput(row.id, event.currentTarget.value)}
          aria-invalid={fieldError(`participant-label-${row.id}`) ? 'true' : undefined}
          aria-describedby={fieldError(`participant-label-${row.id}`)
            ? `participant-label-${row.id}-error`
            : undefined}
        />
        {#if fieldError(`participant-label-${row.id}`)}
          <p id={`participant-label-${row.id}-error`} class="field-error">
            {fieldError(`participant-label-${row.id}`)}
          </p>
        {/if}
      </div>

      <FileCard
        inputId={`participant-file-${row.id}`}
        label={`Watchlist CSV for ${row.label.trim() || `participant ${index + 1}`}`}
        file={row.file}
        status={row.status}
        stats={row.stats}
        error={row.error}
        confirmed={row.confirmed}
        onfile={(selected) => {
          void handleRowFile(row.id, selected);
        }}
        onerror={(message) => handleRowFileError(row.id, message)}
        onconfirm={(value) => handleRowConfirm(row.id, value)}
      />

      <div class="row-actions">
        <button
          type="button"
          id={`remove-participant-${row.id}`}
          class="secondary"
          disabled={rows.length <= MIN_FILES_GROUP}
          onclick={() => {
            void removeParticipant(row.id);
          }}
        >Remove participant {index + 1}</button>
      </div>
    </li>
  {/each}
  </ol>

  <div class="actions">
    <button
      type="button"
      id="add-participant-button"
      onclick={() => {
        void addParticipant();
      }}
      disabled={rows.length >= MAX_FILES_GROUP}>Add participant</button>
    <label for="group-multi-files">Add CSV files…</label>
    <input
      id="group-multi-files"
      type="file"
      accept=".csv,text/csv"
      multiple
      onchange={handleMultiFiles}
    />
  </div>
  {#if rows.length >= MAX_FILES_GROUP}
    <p class="hint">Maximum of {MAX_FILES_GROUP} participants reached.</p>
  {/if}
  {#if rows.length <= MIN_FILES_GROUP}
    <p class="hint">At least {MIN_FILES_GROUP} participants are required.</p>
  {/if}

  <div class="field-group">
    <label for="overlap-threshold">
      Show films in at least how many watchlists? (2–{Math.max(MIN_FILES_GROUP, rows.length)})
    </label>
    <input
      id="overlap-threshold"
      type="number"
      min="2"
      max={Math.max(MIN_FILES_GROUP, rows.length)}
      step="1"
      bind:value={threshold}
      onchange={handleThresholdChange}
      aria-describedby={fieldError('overlap-threshold') ? 'threshold-preview overlap-threshold-error' : 'threshold-preview'}
      aria-invalid={fieldError('overlap-threshold') ? 'true' : undefined}
    />
    <p id="threshold-preview" class="hint">
      Films that show up in at least {thresholdPreview} of the {rows.length} watchlists
    </p>
    {#if fieldError('overlap-threshold')}
      <p id="overlap-threshold-error" class="field-error">{fieldError('overlap-threshold')}</p>
    {/if}
  </div>

  <div class="actions" id="group-controls">
    <button
      type="button"
      id="compare-button"
      onclick={() => {
        void runCompare(true);
      }}
      disabled={!canCompare}>{comparing ? 'Comparing…' : 'Find common films'}</button>
    {#if unconfirmedRenamed}
      <p class="hint">Confirm every renamed file above to enable the comparison.</p>
    {/if}
    <button
      type="button"
      id="start-over-button"
      class="secondary"
      onclick={() => {
        void startOver();
      }}>Start over</button>
  </div>

  {#if output}
    <section class="results" aria-labelledby="overlap-results-heading">
      <h2 id="overlap-results-heading" tabindex="-1">
        Films that show up in at least {output.threshold} of the {output.participant_count} watchlists
      </h2>
      <p class="hint">
        {output.match_count} film(s) found from {output.unique_film_count} unique film(s).
        Participants: {output.participants
          .map((participant) => `${participant.label} (${participant.unique_film_count})`)
          .join(', ')}
      </p>

      {#if output.match_count === 0}
        <div class="empty-state">
          {#if output.unique_film_count === 0}
            <p>These watchlists contain no films to compare.</p>
          {:else}
            <p>No film appears in at least {output.threshold} of the {output.participant_count} watchlists.</p>
            <p>Try lowering the threshold or adding watchlists that share more films.</p>
          {/if}
        </div>
      {:else}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <div class="table-scroll" role="region" aria-label="Overlap results table" tabindex="0">
          <table>
            <caption>Films that appear in at least {output.threshold} of {output.participant_count} watchlists</caption>
            <thead>
              <tr>
                <th scope="col" aria-sort={ariaSort('title')}>
                  <button type="button" onclick={() => toggleSort('title')}>
                    Film{formatSortHint('title')}
                  </button>
                </th>
                <th scope="col" aria-sort={ariaSort('year')}>
                  <button type="button" onclick={() => toggleSort('year')}>
                    Year{formatSortHint('year')}
                  </button>
                </th>
                <th scope="col" aria-sort={ariaSort('overlap')}>
                  <button type="button" onclick={() => toggleSort('overlap')}>
                    In #{formatSortHint('overlap')}
                  </button>
                </th>
                <th scope="col">Who</th>
              </tr>
            </thead>
            <tbody>
              {#each sortedMatches as match (`${match.title}|${match.year ?? 'unknown'}|${match.originalIndex}`)}
                <tr>
                  <td>
                    {#if isSafeLetterboxdUri(match.letterboxd_uri)}
                      <a href={match.letterboxd_uri} target="_blank" rel="noopener noreferrer">
                        {match.title}
                        <span class="visually-hidden">(opens in a new tab)</span>
                      </a>
                    {:else}
                      {match.title}
                    {/if}
                  </td>
                  <td>{match.year !== null ? match.year : 'Year unknown'}</td>
                  <td>{match.overlap_count}</td>
                  <td>{match.participants.join(', ')}</td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>
      {/if}
    </section>
  {/if}
</AppShell>
