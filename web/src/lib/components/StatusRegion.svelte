<script lang="ts">
  let { message = '' }: { message?: string } = $props();
</script>

<div class="status-region" role="status" aria-live="polite" aria-atomic="true">{message}</div>
