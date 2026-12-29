<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { CoreClient } from '../core/client';
  import { isMetadataFeatureEnabled, METADATA_DISABLED_NOTICE } from '../metadata/availability';

  let {
    client,
    children,
    current = '',
  }: {
    client: CoreClient;
    children: Snippet;
    current?: '' | 'home' | 'random' | 'group';
  } = $props();

  const metadataFeatureEnabled = isMetadataFeatureEnabled();
  const base = import.meta.env.BASE_URL;
  const homeHref = base;
  const randomHref = `${base}random/`;
  const groupHref = `${base}group/`;
</script>

<a class="skip-link" href="#main-content">Skip to main content</a>

<header class="site-header">
  <div class="ps-shell ps-header__inner">
    <a class="brand" href={homeHref}>
      <svg class="brand-mark" viewBox="0 0 32 32" width="32" height="32" aria-hidden="true" focusable="false"><path class="brand-mark__grip" fill-rule="evenodd" d="M12.7 2.2h6.6a3.2 3.2 0 0 1 3.2 3.2v1.2a3.2 3.2 0 0 1-3.2 3.2h-6.6A3.2 3.2 0 0 1 9.5 6.6V5.4a3.2 3.2 0 0 1 3.2-3.2Zm.3 2.1a1.4 1.4 0 0 0-1.4 1.4v.2a1.4 1.4 0 0 0 1.4 1.4h6a1.4 1.4 0 0 0 1.4-1.4V5.7a1.4 1.4 0 0 0-1.4-1.4Z"/><rect class="brand-mark__shaft" x="14.6" y="8.8" width="2.8" height="11.2" rx="1.4"/><path class="brand-mark__head" d="M8.4 19.5h15.2c1.0 0 1.7.9 1.5 1.9l-.9 3.6c-.2.9-.8 1.7-1.6 2.1l-5.6 2.6c-.6.3-1.4.3-2 0l-5.6-2.6c-.8-.4-1.4-1.2-1.6-2.1l-.9-3.6c-.2-1 .5-1.9 1.5-1.9Z"/><path class="brand-mark__ridge" d="M16 22.1v3.8"/><path class="brand-mark__soil" d="M4.2 29.1c1.8-1.4 3.5-1.6 5.2-.7M22.6 28.4c1.7-.9 3.4-.7 5.2.7"/></svg>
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
        {#if metadataFeatureEnabled}
          <p>
            Runs entirely in your browser. Files stay in your browser and are never uploaded. On the
            Random Movie Picker, your latest watchlist is saved in this browser; Remove file deletes it.
            Optional TMDB metadata uses your own token, which can be remembered on this device for up
            to 6 months; selected titles and years (plus Runtime/Genres candidates checked as needed,
            up to 250, or matched group films) are sent directly to TMDB, and poster images load from
            the TMDB CDN.
          </p>
        {:else}
          <p>
            Runs entirely in your browser. Files stay in your browser and are never uploaded. On the
            Random Movie Picker, your latest watchlist is saved in this browser; Remove file deletes
            it. {METADATA_DISABLED_NOTICE}
          </p>
        {/if}
      {:else}
        {#if metadataFeatureEnabled}
          <p>
            Files are sent to the configured API for processing. TMDB metadata on the Random Movie
            Picker and Group Watchlist Picker uses this server's metadata service and sends selected
            film titles and years to TMDB.
          </p>
        {:else}
          <p>
            Files are sent to the configured API for processing. {METADATA_DISABLED_NOTICE}
          </p>
        {/if}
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
    {#if client.runsLocally}
      {#if metadataFeatureEnabled}
        <p>
          Your watchlist CSV files stay in your browser and are never uploaded. On the Random Movie
          Picker, your latest watchlist is saved locally in this browser; Remove file deletes it. TMDB
          metadata is optional: when you enter your own API Read Access Token (optionally remembered
          on this device for up to 6 months), selected film titles and years (Runtime/Genres
          candidates checked as needed, up to 250, or matched group films) are sent directly to TMDB
          and posters load from the TMDB CDN. Project Shovel holds no TMDB credential and does not log
          these requests or store their contents.
        </p>
      {:else}
        <p>
          Your watchlist CSV files stay in your browser and are never uploaded. On the Random Movie
          Picker, your latest watchlist is saved locally in this browser; Remove file deletes it.
          {METADATA_DISABLED_NOTICE}
        </p>
      {/if}
    {:else}
      {#if metadataFeatureEnabled}
        <p>
          Files are processed by the application. If metadata enrichment is enabled on this server and
          you use the Random Movie Picker or Group Watchlist Picker, selected film titles and years are
          sent to TMDB through this API and poster images load from the TMDB CDN.
        </p>
      {:else}
        <p>Files are processed by the application. {METADATA_DISABLED_NOTICE}</p>
      {/if}
    {/if}
    <p class="ps-attribution">
      <img class="ps-attribution__logo" src={`${base}assets/tmdb-logo.svg`} alt="TMDB" />
      <span>This website uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.</span>
      <a href={`${base}licenses/TMDB.txt`}>TMDB notice</a>
    </p>
    <p class="ps-footer__links">
      <a href={`${base}licenses/FONTS.txt`}>Licenses</a>
    </p>
  </div>
</footer>
