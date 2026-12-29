// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The admin review queue and counts, cached for 60s (t/646). Its own module so that whatever decides a submission can clear it (t/3686) without
 * importing the registry. The cache is per server process: another copy of the server can be up to the TTL behind.
 */

import type { ReviewItem, ReviewStats } from './types.js';

export interface CacheEntry<T> { value: T; expiresAt: number }
export const CACHE_TTL_MS = 60_000;
export const statsCache = new Map<string, CacheEntry<ReviewStats>>();
export const queueCache = new Map<string, CacheEntry<ReviewItem[]>>();

/** Clear cached review data: after a submission is decided, after handler registration changes, and for test isolation. */
export function clearReviewCache(): void {
  statsCache.clear();
  queueCache.clear();
}
