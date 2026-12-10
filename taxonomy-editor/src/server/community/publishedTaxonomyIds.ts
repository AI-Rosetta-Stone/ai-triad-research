// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1837 (t/1832, Security t/1832#8): the node ids of the currently PUBLISHED taxonomy, the filter every taxonomy reference in a public
 * debate's additions passes (injection_manifest id arrays, the extraction trace's primary_ref). "Published" is what the public taxonomy
 * GET serves: the live files of the three POVs and the situations file, read through the same readTaxonomyFile.
 *
 * Fails CLOSED: if any of the four reads throws, or one yields no nodes, the answer is null (never a partial set that would drop or keep
 * ids by accident). Each null is reported (a counter and a WARN at most once a minute, notePublicProjectionDegraded) and cached briefly so
 * a down store is not hammered. A good set is cached for a minute.
 */

import { log } from '../logger.js';
import { readTaxonomyFile } from '../storage/fileIO.js';
import { notePublicProjectionDegraded } from './debatePublicAdditions.js';

const POVS = ['accelerationist', 'safetyist', 'skeptic', 'situations'] as const;
const GOOD_TTL_MS = 60_000;
const FAILED_TTL_MS = 10_000;

type Reader = (pov: string) => Promise<unknown>;
interface Cached { at: number; value: ReadonlySet<string> | null; reason?: string }

let cache: Cached | null = null;
let inFlight: Promise<Cached> | null = null;

function idsOf(file: unknown): string[] {
  const nodes = (file as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.map(n => (n as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string' && id !== '');
}

async function build(read: Reader | undefined, now: () => number): Promise<Cached> {
  try {
    const rd: Reader = read ?? readTaxonomyFile; // resolved inside the try: a missing or failing reader is a fail-closed null
    const set = new Set<string>();
    for (const pov of POVS) {
      const ids = idsOf(await rd(pov));
      if (ids.length === 0) return { at: now(), value: null, reason: `taxonomy file ${pov} has no nodes` };
      for (const id of ids) set.add(id);
    }
    return { at: now(), value: set };
  } catch (err) {
    const name = (err as Error)?.name ?? 'Error'; // class only: a path or message is not logged
    log.server.warn({ err: name }, 'Published-taxonomy id lookup failed; public debate projection fails closed (t/1832)');
    return { at: now(), value: null, reason: `taxonomy read failed: ${name}` };
  }
}

/** The published node ids, or null when they cannot be read. Every null answer counts as a degraded projection. */
export async function loadPublishedTaxonomyIds(read?: Reader, now: () => number = Date.now): Promise<ReadonlySet<string> | null> {
  const t = now();
  if (!cache || t - cache.at >= (cache.value ? GOOD_TTL_MS : FAILED_TTL_MS)) {
    inFlight ??= build(read, now).finally(() => { inFlight = null; });
    cache = await inFlight;
  }
  if (cache.value === null) notePublicProjectionDegraded(cache.reason ?? 'unknown');
  return cache.value;
}

/** Test seam. */
export function resetPublishedTaxonomyIdsForTest(): void { cache = null; inFlight = null; }
