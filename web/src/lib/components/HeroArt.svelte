<script lang="ts">
  let { variant }: { variant: 'decide' | 'compare' } = $props();
  const uid = $props.id();
  const beamId = $derived(`ps-beam-${variant}-${uid}`);
  const sprocketId = $derived(`ps-sprocket-${variant}-${uid}`);
</script>

<div class="ps-hero__art" aria-hidden="true">
  <svg
    class="ps-hero-art__svg"
    viewBox="0 0 1200 420"
    preserveAspectRatio="xMidYMid slice"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient id={beamId} x1="0" y1="1" x2="1" y2="0">
        <stop offset="0%" class="ps-hero-art__stop" stop-opacity="0" />
        <stop offset="55%" class="ps-hero-art__stop" stop-opacity="0.24" />
        <stop offset="100%" class="ps-hero-art__stop" stop-opacity="0.14" />
      </linearGradient>
      <pattern id={sprocketId} width="28" height="22" patternUnits="userSpaceOnUse">
        <rect class="ps-hero-art__sprocket" x="8" y="6" width="12" height="10" rx="3" />
      </pattern>
    </defs>
    <rect width="1200" height="420" fill={`url(#${beamId})`} />
    <rect x="1020" y="0" width="56" height="420" fill={`url(#${sprocketId})`} opacity="0.55" />

    {#if variant === 'decide'}
      <g class="ps-hero-art__line">
        <circle cx="846" cy="132" r="66" />
        <circle cx="846" cy="132" r="14" />
        <path d="M846 66v132M780 132h132M799 85l94 94M893 85l-94 94" />
      </g>
      <g class="ps-hero-art__dice" transform="rotate(12 990 274)">
        <rect x="950" y="234" width="80" height="80" rx="14" />
        <circle class="ps-hero-art__pip" cx="976" cy="260" r="5" />
        <circle class="ps-hero-art__pip" cx="1004" cy="288" r="5" />
        <circle class="ps-hero-art__pip" cx="1004" cy="260" r="5" />
        <circle class="ps-hero-art__pip" cx="976" cy="288" r="5" />
      </g>
      <g class="ps-hero-art__accent">
        <path d="M690 318h230" />
        <circle cx="936" cy="200" r="10" />
      </g>
    {:else}
      <g class="ps-hero-art__frame">
        <rect x="688" y="112" width="214" height="152" rx="14" />
        <rect x="786" y="162" width="214" height="152" rx="14" class="ps-hero-art__frame--accent" />
        <rect x="884" y="212" width="174" height="128" rx="14" />
      </g>
      <g class="ps-hero-art__line">
        <circle cx="806" cy="228" r="72" />
        <circle cx="924" cy="228" r="72" />
      </g>
      <g class="ps-hero-art__accent">
        <path d="M690 96h220" />
        <circle cx="1008" cy="120" r="10" />
      </g>
    {/if}
  </svg>
</div>
