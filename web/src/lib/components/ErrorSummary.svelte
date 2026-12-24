<script lang="ts">
  import type { SummaryError } from '../core/client';

  let {
    errors = [],
    heading = 'There is a problem',
  }: {
    errors?: SummaryError[];
    heading?: string;
  } = $props();

  let container: HTMLDivElement | undefined = $state();
  let lastErrors: SummaryError[] | undefined;

  $effect(() => {
    if (errors.length > 0 && errors !== lastErrors) {
      lastErrors = errors;
      container?.focus();
    }
    if (errors.length === 0) {
      lastErrors = undefined;
    }
  });

  function focusTarget(event: MouseEvent) {
    const anchor = event.currentTarget as HTMLAnchorElement;
    const targetId = anchor.getAttribute('href')?.replace(/^#/, '');
    const target = targetId ? document.getElementById(targetId) : null;
    if (target) {
      event.preventDefault();
      target.focus();
    }
  }
</script>

{#if errors.length > 0}
  <div class="error-summary" role="alert" tabindex="-1" bind:this={container}>
    <h2>{heading}</h2>
    <ul>
      {#each errors as error (error.id + ':' + error.text)}
        <li><a href={`#${error.id}`} onclick={focusTarget}>{error.text}</a></li>
      {/each}
    </ul>
  </div>
{/if}
