<script lang="ts">
  let { variant }: { variant: 'decide' | 'compare' } = $props();
  const uid = $props.id();
  const sprocketId = $derived(`ps-sprocket-${variant}-${uid}`);
</script>

<div class="ps-hero__art" aria-hidden="true">
  <div class="ps-hero__dots"></div>
  <svg
    class="ps-hero-art__svg"
    viewBox="0 0 1200 420"
    preserveAspectRatio="xMidYMid slice"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <pattern id={sprocketId} width="46" height="26" patternUnits="userSpaceOnUse">
        <rect class="ps-hero-art__sprocket" x="10" y="9" width="15" height="8" rx="3" />
      </pattern>
    </defs>
    <g class="ps-hero-art__ribbon" transform="rotate(-16 826 240)">
      <rect x="596" y="214" width="460" height="52" rx="10" fill={`url(#${sprocketId})`} />
      <rect class="ps-hero-art__line" x="596" y="214" width="460" height="52" rx="10" />
    </g>
    <g class="ps-hero-art__reel ps-hero-art__line">
      <circle cx="770" cy="164" r="70" />
      <circle cx="770" cy="164" r="12" />
      <path d="M770 94v140M700 164h140M720 114l100 100M820 114 720 214" />
    </g>
    {#if variant === 'decide'}
      <g class="ps-hero-art__dice" transform="rotate(12 880 288)">
        <rect x="838" y="246" width="84" height="84" rx="14" />
        <circle class="ps-hero-art__pip" cx="860" cy="268" r="5" />
        <circle class="ps-hero-art__pip" cx="900" cy="308" r="5" />
        <circle class="ps-hero-art__pip" cx="900" cy="268" r="5" />
        <circle class="ps-hero-art__pip" cx="860" cy="308" r="5" />
      </g>
    {:else}
      <g class="ps-hero-art__reel ps-hero-art__accent">
        <circle cx="850" cy="248" r="70" />
        <circle cx="850" cy="248" r="12" />
        <path d="M850 178v140M780 248h140M800 198l100 100M900 198 800 298" />
      </g>
    {/if}
  </svg>
</div>
