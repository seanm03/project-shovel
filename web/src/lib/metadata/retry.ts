import { CoreError } from '../core/client';

export function retryAfterSeconds(error: unknown): number | null {
  if (!(error instanceof CoreError)) {
    return null;
  }
  for (const detail of error.details) {
    if (!detail.startsWith('retry_after=')) {
      continue;
    }
    const value = Number(detail.slice('retry_after='.length));
    if (Number.isFinite(value) && value >= 0) {
      return Math.ceil(value);
    }
  }
  return null;
}

export function retryWaitText(seconds: number | null): string {
  return seconds !== null && seconds > 0
    ? ` Try again in ${seconds} second(s).`
    : ' Wait a moment, then retry.';
}

export function retryDeadline(error: unknown): number {
  const seconds = retryAfterSeconds(error);
  return seconds !== null && seconds > 0 ? Date.now() + seconds * 1_000 : 0;
}

export function retryRemaining(notBefore: number): number {
  const remaining = notBefore - Date.now();
  return remaining > 0 ? Math.ceil(remaining / 1_000) : 0;
}
