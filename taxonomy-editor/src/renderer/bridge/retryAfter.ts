// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/** The seconds of a `Retry-After` header (delta-seconds form); undefined when absent or not a non-negative number (t/2906). */
export function parseRetryAfterS(value: string | null): number | undefined {
  if (value === null) return undefined;
  const n = Number(value.trim());
  return Number.isFinite(n) && n >= 0 ? Math.ceil(n) : undefined;
}

/** Rethrows a 429 (t/2906): a rate limit is not 'no answer', so a caller that swallows other failures into a fallback lets this one through to wait and ask again. */
export function rethrowIfRateLimited(err: unknown): void {
  if ((err as { httpStatus?: number }).httpStatus === 429) throw err;
}
