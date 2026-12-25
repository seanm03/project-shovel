<script lang="ts">
  import FilmMonogram from './FilmMonogram.svelte';
  import FilmPoster from './FilmPoster.svelte';
  import { isSafeLetterboxdUri, type GroupMatch } from '../core';
  import { clampGroupPage, groupPageRange } from '../pagination';
  import { shouldUseMonogram } from '../poster';

  type SortKey = 'overlap' | 'title' | 'year';
  type SortDirection = 'ascending' | 'descending';
  type IndexedMatch = GroupMatch & { originalIndex: number };

  let {
    matches,
    threshold,
    participantCount,
    sortKey,
    sortDir,
    ontoggle,
    onpagechange,
  }: {
    matches: IndexedMatch[];
    threshold: number;
    participantCount: number;
    sortKey: SortKey;
    sortDir: SortDirection;
    ontoggle: (key: SortKey) => void;
    onpagechange?: (message: string) => void;
  } = $props();

  const useMonogram = $derived(shouldUseMonogram(matches.length));

  let page = $state(1);
  let pageMatches = $state.raw<IndexedMatch[] | null>(null);

  const currentPage = $derived(pageMatches === matches ? clampGroupPage(page, matches.length) : 1);
  const pageInfo = $derived(groupPageRange(currentPage, matches.length));
  const visibleMatches = $derived(matches.slice(pageInfo.start, pageInfo.end));
  const atFirstPage = $derived(pageInfo.page <= 1);
  const atLastPage = $derived(pageInfo.page >= pageInfo.pageCount);

  $effect(() => {
    if (pageMatches === matches) {
      return;
    }
    if (page !== 1) {
      page = 1;
      pageMatches = matches;
      const range = groupPageRange(1, matches.length);
      if (range.pageCount > 1) {
        onpagechange?.(
          `Page reset. Showing films ${range.start + 1} to ${range.end} of ${matches.length} (page 1 of ${range.pageCount}).`,
        );
      }
      return;
    }
    pageMatches = matches;
  });

  function goToPage(nextPage: number) {
    const range = groupPageRange(nextPage, matches.length);
    if (range.page === currentPage) {
      return;
    }
    page = range.page;
    pageMatches = matches;
    onpagechange?.(
      `Showing films ${range.start + 1} to ${range.end} of ${matches.length} (page ${range.page} of ${range.pageCount}).`,
    );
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
      {#each visibleMatches as match (`${match.title}|${match.year ?? 'unknown'}|${match.originalIndex}`)}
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

{#if pageInfo.pageCount > 1}
  <nav class="ps-pagination" aria-label="Overlap results pages">
    <button
      type="button"
      id="results-prev-page"
      class="secondary"
      aria-disabled={atFirstPage ? 'true' : undefined}
      onclick={() => goToPage(pageInfo.page - 1)}>Previous page</button
    >
    <p class="ps-pagination__status">
      Page {pageInfo.page} of {pageInfo.pageCount} · films {pageInfo.start + 1}–{pageInfo.end} of {matches.length}
    </p>
    <button
      type="button"
      id="results-next-page"
      class="secondary"
      aria-disabled={atLastPage ? 'true' : undefined}
      onclick={() => goToPage(pageInfo.page + 1)}>Next page</button
    >
  </nav>
{/if}
