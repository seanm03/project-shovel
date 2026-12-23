<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { CoreClient } from '../core/client';

  let {
    client,
    children,
    current = '',
  }: {
    client: CoreClient;
    children: Snippet;
    current?: '' | 'home' | 'random' | 'group';
  } = $props();

  const base = import.meta.env.BASE_URL;
  const homeHref = base;
  const randomHref = `${base}random/`;
  const groupHref = `${base}group/`;
</script>

<a class="skip-link" href="#main-content">Skip to main content</a>

<header class="site-header">
  <a class="brand" href={homeHref}>Project Shovel <span class="badge">Unofficial</span></a>
  <nav class="site-nav" aria-label="Tools">
    <a href={randomHref} aria-current={current === 'random' ? 'page' : undefined}>Pick for me</a>
    <a href={groupHref} aria-current={current === 'group' ? 'page' : undefined}>Find common films</a>
  </nav>
</header>

<main id="main-content" class="page-content" tabindex="-1">
  {@render children()}
</main>

<footer class="site-footer">
  <p>
    Project Shovel is an independent, unofficial project. It is not affiliated with, endorsed by,
    or sponsored by Toolboxd or Letterboxd Limited. Letterboxd is a trademark of Letterboxd
    Limited.
  </p>
  <p>
    {#if client.runsLocally}
      Files are processed in your browser and never uploaded. Nothing is stored or sent to any
      third party.
    {:else}
      Files are processed by the application.
    {/if}
  </p>
</footer>
