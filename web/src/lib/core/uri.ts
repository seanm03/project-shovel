const SAFE_LETTERBOXD_URI =
  /^https?:\/\/(?:boxd\.it\/[A-Za-z0-9]+\/?|(?:www\.)?letterboxd\.com\/film\/[^/\s?#]+\/?)$/;

export function isSafeLetterboxdUri(uri: string | null | undefined): uri is string {
  if (!uri) {
    return false;
  }
  if (!SAFE_LETTERBOXD_URI.test(uri.trim())) {
    return false;
  }
  try {
    const parsed = new URL(uri.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
