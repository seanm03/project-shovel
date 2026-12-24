<script lang="ts">
  import HeroArt from './HeroArt.svelte';

  let {
    kicker,
    title,
    subtitle = '',
    variant,
    headingId = undefined,
    headingTabindex = undefined,
  }: {
    kicker: string;
    title: string;
    subtitle?: string;
    variant: 'decide' | 'compare';
    headingId?: string;
    headingTabindex?: -1;
  } = $props();
</script>

<section class="ps-hero ps-hero--{variant}">
  <HeroArt {variant} />
  <div class="ps-hero__content">
    <p class="ps-kicker">{kicker}</p>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <h1 class="ps-hero__title" id={headingId} tabindex={headingTabindex}>{title}</h1>
    {#if subtitle}
      <p class="ps-hero__subtitle">{subtitle}</p>
    {/if}
  </div>
</section>
