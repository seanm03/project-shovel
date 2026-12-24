<script lang="ts">
  import FileCard from './FileCard.svelte';
  import { MAX_LABEL_CHARS, type WatchlistStats } from '../core';

  interface ParticipantRowView {
    id: number;
    label: string;
    file: File | null;
    bytes: Uint8Array | null;
    status: 'empty' | 'reading' | 'ready' | 'error';
    stats: WatchlistStats | null;
    error: string | null;
    confirmed: boolean;
  }

  let {
    row,
    index,
    canRemove,
    labelError = undefined,
    onlabel,
    onfile,
    onerror,
    onconfirm,
    onremove,
  }: {
    row: ParticipantRowView;
    index: number;
    canRemove: boolean;
    labelError?: string | undefined;
    onlabel: (value: string) => void;
    onfile: (selected: File | null) => void;
    onerror: (message: string) => void;
    onconfirm: (value: boolean) => void;
    onremove: () => void;
  } = $props();
</script>

<li class="participant-row">
  <p class="participant-row__kicker">Participant {index + 1}</p>
  <div class="field-group">
    <label for={`participant-label-${row.id}`}>Label for participant {index + 1}</label>
    <input
      id={`participant-label-${row.id}`}
      type="text"
      maxlength={MAX_LABEL_CHARS}
      value={row.label}
      dir="auto"
      oninput={(event) => onlabel(event.currentTarget.value)}
      aria-invalid={labelError ? 'true' : undefined}
      aria-describedby={labelError ? `participant-label-${row.id}-error` : undefined}
    />
    {#if labelError}
      <p id={`participant-label-${row.id}-error`} class="field-error">{labelError}</p>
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
    {onfile}
    {onerror}
    {onconfirm}
  />

  <div class="row-actions">
    <button
      type="button"
      id={`remove-participant-${row.id}`}
      class="secondary ps-btn--danger"
      disabled={!canRemove}
      onclick={onremove}>Remove participant {index + 1}</button
    >
  </div>
</li>
