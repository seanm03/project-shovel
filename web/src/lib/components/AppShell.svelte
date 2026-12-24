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
  <div class="ps-shell ps-header__inner">
    <a class="brand" href={homeHref}>
      <svg class="brand-mark" viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" focusable="false">
        <rect class="brand-mark__frame" x="3" y="5" width="26" height="22" rx="5" />
        <path class="brand-mark__blade" d="M9 21.5 17.5 9.5l4.5 3.2-8.5 12z" />
        <path class="brand-mark__handle" d="M19 22 26.5 26" />
        <rect class="brand-mark__notch" x="6.5" y="8" width="3" height="2.4" rx="0.8" />
        <rect class="brand-mark__notch" x="22.5" y="8" width="3" height="2.4" rx="0.8" />
      </svg>
      <span class="brand-wordmark">Project Shovel</span>
      <span class="badge">Unofficial</span>
    </a>
    <nav class="site-nav" aria-label="Tools">
      <a href={randomHref} aria-current={current === 'random' ? 'page' : undefined}>Random Movie Picker</a>
      <a href={groupHref} aria-current={current === 'group' ? 'page' : undefined}>Group Watchlist Picker</a>
    </nav>
  </div>
</header>

<main id="main-content" class="page-content" tabindex="-1">
  <div class="privacy-strip">
    <div class="ps-shell">
      {#if client.runsLocally}
        <p>Runs entirely in your browser. Files never leave this tab.</p>
      {:else}
        <p>Files are processed by the application.</p>
      {/if}
    </div>
  </div>
  {@render children()}
</main>

<footer class="site-footer">
  <div class="ps-shell ps-footer__inner">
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
    <p class="ps-footer__links">
      <a href={`${base}licenses/FONTS.txt`}>Licenses</a>
    </p>
  </div>
</footer>
