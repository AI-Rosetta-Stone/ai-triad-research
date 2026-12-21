// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1837 (t/1832, Security t/1832#8): the node ids of the currently PUBLISHED taxonomy, the filter every taxonomy reference in a public
 * debate's additions passes (injection_manifest id arrays, the extraction trace's primary_ref). "Published" is what the public taxonomy
 * GET serves: the live file of each camp the TOPIC declares (t/1969 S5: its `fileStem`s) and the situations file, read through the same readTaxonomyFile.
 * The caller passes the request's topic; the cache is kept per topic id, so one topic's ids are never served for another.
 *
 * Fails CLOSED: if any of the four reads throws, or one yields no nodes, the answer is null (never a partial set that would drop or keep
 * ids by accident). Each null is reported (a counter and a WARN at most once a minute, notePublicProjectionDegraded) and cached briefly so
 * a down store is not hammered. A good set is cached for a minute.
 */

import type { TopicContext } from '../../../../lib/topic/context.js';
import { log } from '../logger.js';
import { readTaxonomyFile } from '../storage/fileIO.js';
import { notePublicProjectionDegraded } from './debatePublicAdditions.js';

const GOOD_TTL_MS = 60_000;
const FAILED_TTL_MS = 10_000;

type Reader = (pov: string) => Promise<unknown>;
interface Cached { at: number; value: ReadonlySet<string> | null; reason?: string }

const caches = new Map<string, Cached>();
const inFlights = new Map<string, Promise<Cached>>();

function idsOf(file: unknown): string[] {
  const nodes = (file as { nodes?: unknown } | null)?.nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes.map(n => (n as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string' && id !== '');
}

async function build(topic: TopicContext, read: Reader | undefined, now: () => number): Promise<Cached> {
  try {
    const rd: Reader = read ?? readTaxonomyFile; // resolved inside the try: a missing or failing reader is a fail-closed null
    const set = new Set<string>();
    for (const pov of [...topic.camps.map((c) => c.fileStem), 'situations']) {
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
export async function loadPublishedTaxonomyIds(topic: TopicContext, read?: Reader, now: () => number = Date.now): Promise<ReadonlySet<string> | null> {
  const t = now();
  let cache = caches.get(topic.id);
  if (!cache || t - cache.at >= (cache.value ? GOOD_TTL_MS : FAILED_TTL_MS)) {
    let flight = inFlights.get(topic.id);
    if (!flight) { flight = build(topic, read, now).finally(() => { inFlights.delete(topic.id); }); inFlights.set(topic.id, flight); }
    cache = await flight;
    caches.set(topic.id, cache);
  }
  if (cache.value === null) notePublicProjectionDegraded(cache.reason ?? 'unknown');
  return cache.value;
}

/** Test seam. */
export function resetPublishedTaxonomyIdsForTest(): void { caches.clear(); inFlights.clear(); }
