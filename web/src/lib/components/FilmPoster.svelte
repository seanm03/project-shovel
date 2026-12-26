<script lang="ts">
  import { isAllowedPosterUrl, posterPaletteIndex } from '../poster';

  let {
    title,
    year = null,
    variant = 'card',
    posterUrl = null,
    eager = false,
  }: {
    title: string;
    year?: number | null;
    variant?: 'card' | 'thumb';
    posterUrl?: string | null;
    eager?: boolean;
  } = $props();

  const palette = $derived(posterPaletteIndex(title, year));
  const displayTitle = $derived(title.trim() || '—');
  const displayYear = $derived(
    typeof year === 'number' && Number.isFinite(year) ? String(year) : '—',
  );
  const allowedPosterUrl = $derived(isAllowedPosterUrl(posterUrl) ? posterUrl : null);
  let failedUrl = $state<string | null>(null);
  const showImage = $derived(allowedPosterUrl !== null && failedUrl !== allowedPosterUrl);
</script>

{#if showImage && allowedPosterUrl}
  <div
    class="film-poster film-poster--image"
    data-poster-palette={palette}
    data-poster-variant={variant}
    data-poster-image="true"
    aria-hidden="true"
  >
    <img
      class="film-poster__image"
      src={allowedPosterUrl}
      alt=""
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      referrerpolicy="no-referrer"
      onerror={() => {
        failedUrl = allowedPosterUrl;
      }}
    />
  </div>
{:else}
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
{/if}
