<script lang="ts">
  import { posterPaletteIndex } from '../poster';

  let {
    title,
    year = null,
    variant = 'card',
  }: {
    title: string;
    year?: number | null;
    variant?: 'card' | 'thumb';
  } = $props();

  const palette = $derived(posterPaletteIndex(title, year));
  const displayTitle = $derived(title.trim() || '—');
  const displayYear = $derived(
    typeof year === 'number' && Number.isFinite(year) ? String(year) : '—',
  );
</script>

<div
  class="film-poster"
  data-poster-palette={palette}
  data-poster-variant={variant}
  data-poster-placeholder="true"
  aria-hidden="true"
>
  <span class="film-poster__orb"></span>
  <span class="film-poster__rule"></span>
  <span class="film-poster__frame"></span>
  <div class="film-poster__content">
    <span class="film-poster__kicker">Watchlist</span>
    <span class="film-poster__title" dir="auto">{displayTitle}</span>
    <span class="film-poster__year">{displayYear}</span>
  </div>
</div>
