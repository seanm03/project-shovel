<script lang="ts">
  import FilmMonogram from './FilmMonogram.svelte';
  import FilmPoster from './FilmPoster.svelte';
  import { isSafeLetterboxdUri, type GroupMatch } from '../core';
  import { shouldUseMonogram } from '../poster';

  type SortKey = 'overlap' | 'title' | 'year';
  type SortDirection = 'ascending' | 'descending';

  let {
    matches,
    threshold,
    participantCount,
    sortKey,
    sortDir,
    ontoggle,
  }: {
    matches: Array<GroupMatch & { originalIndex: number }>;
    threshold: number;
    participantCount: number;
    sortKey: SortKey;
    sortDir: SortDirection;
    ontoggle: (key: SortKey) => void;
  } = $props();

  const useMonogram = $derived(shouldUseMonogram(matches.length));

  function ariaSort(key: SortKey): SortDirection | 'none' {
    return sortKey === key ? sortDir : 'none';
  }

  function formatSortHint(key: SortKey): string {
    if (sortKey !== key) {
      return '';
    }
    return sortDir === 'ascending' ? ' (sorted ascending)' : ' (sorted descending)';
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="table-scroll" role="region" aria-label="Overlap results table" tabindex="0">
  <table>
    <caption>Films that appear in at least {threshold} of {participantCount} watchlists</caption>
    <thead>
      <tr>
        <th scope="col" aria-sort={ariaSort('title')}>
          <button type="button" onclick={() => ontoggle('title')}>
            Film{formatSortHint('title')}
          </button>
        </th>
        <th scope="col" aria-sort={ariaSort('year')}>
          <button type="button" onclick={() => ontoggle('year')}>
            Year{formatSortHint('year')}
          </button>
        </th>
        <th scope="col" aria-sort={ariaSort('overlap')}>
          <button type="button" onclick={() => ontoggle('overlap')}>
            In #{formatSortHint('overlap')}
          </button>
        </th>
        <th scope="col">Who</th>
      </tr>
    </thead>
    <tbody>
      {#each matches as match (`${match.title}|${match.year ?? 'unknown'}|${match.originalIndex}`)}
        <tr>
          <td>
            <div class="ps-film-cell">
              {#if useMonogram}
                <FilmMonogram title={match.title} year={match.year} />
              {:else}
                <FilmPoster title={match.title} year={match.year} variant="thumb" />
              {/if}
              <span class="ps-film-cell__title">
                {#if isSafeLetterboxdUri(match.letterboxd_uri)}
                  <a href={match.letterboxd_uri} target="_blank" rel="noopener noreferrer">
                    <span dir="auto">{match.title}</span>
                    <span class="visually-hidden">(opens in a new tab)</span>
                  </a>
                {:else}
                  <strong dir="auto">{match.title}</strong>
                {/if}
              </span>
            </div>
          </td>
          <td class="ps-year">{match.year !== null ? match.year : 'Year unknown'}</td>
          <td><span class="ps-overlap__badge">{match.overlap_count} of {participantCount}</span></td>
          <td>
            <ul class="ps-who" aria-label="Participants">
              {#each match.participants as participant, participantIndex (participantIndex)}
                <li class="ps-chip">{participant}</li>
              {/each}
            </ul>
          </td>
        </tr>
      {/each}
    </tbody>
  </table>
</div>
