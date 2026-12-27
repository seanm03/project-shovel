export const METADATA_DISABLED_NOTICE = 'TMDB metadata is currently unavailable.';

const DISABLED_VALUES = new Set(['false', '0', 'off', 'no']);

export function isMetadataFeatureEnabled(): boolean {
  const raw = (import.meta.env.VITE_METADATA_ENABLED ?? '').trim().toLowerCase();
  return !DISABLED_VALUES.has(raw);
}
