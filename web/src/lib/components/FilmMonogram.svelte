<script lang="ts">
  import { monogramInitials, posterPaletteIndex } from '../poster';

  let { title, year = null }: { title: string; year?: number | null } = $props();

  const palette = $derived(posterPaletteIndex(title, year));
  const initials = $derived(monogramInitials(title));
</script>

<span
  class="film-monogram"
  data-poster-palette={palette}
  data-poster-monogram="true"
  aria-hidden="true">{initials}</span
>
