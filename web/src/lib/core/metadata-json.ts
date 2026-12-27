import type { MetadataMap } from './client';

export function serializeMetadataMap(metadata: MetadataMap): string {
  const ordered: Record<string, unknown> = {};
  for (const key of Object.keys(metadata).sort()) {
    const entry = metadata[key];
    ordered[key] = {
      tmdb_id: entry.tmdb_id,
      runtime_minutes: entry.runtime_minutes ?? null,
      genres: (entry.genres ?? []).map((genre) => ({ id: genre.id, name: genre.name })),
      director: entry.director ?? null,
      tagline: entry.tagline ?? null,
      overview: entry.overview ?? null,
      poster_url: entry.poster_url ?? null,
      poster_thumb_url: entry.poster_thumb_url ?? null,
    };
  }
  return JSON.stringify(ordered);
}

const encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return encoder.encode(value).byteLength;
}
