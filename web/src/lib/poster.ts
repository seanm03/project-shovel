export const POSTER_PALETTE_COUNT = 8;

export function posterPaletteIndex(title: string, year: number | null): number {
  const normalizedTitle = title.normalize('NFC').trim().toLowerCase();
  const yearPart = year === null ? 'unknown' : String(year);
  const input = `${normalizedTitle}\u0000${yearPart}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % POSTER_PALETTE_COUNT;
}
