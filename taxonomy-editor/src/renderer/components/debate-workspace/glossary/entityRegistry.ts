// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The entity registry as the Terms section and the inline entity marks (t/1697) read it: fetched once, kept 10 minutes. Moved out of
// TermsRowsContext so the two readers share one copy and one fetch.

import type { EntityRegistryRow } from '@lib/debate/entityMentions';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { glossaryBridge } from './glossaryBridge';

const REGISTRY_TTL_MS = 10 * 60 * 1000;
let registryCache: { rows: EntityRegistryRow[]; at: number } | null = null;
let warnedNoBridge = false;
let inflight: Promise<EntityRegistryRow[] | null> | null = null;

/** The registry rows, or null when this build has no registry bridge. Rejects when the registry cannot be read. */
export function loadRegistry(): Promise<EntityRegistryRow[] | null> {
  const bridge = glossaryBridge();
  if (!bridge || typeof bridge.listEntityRegistry !== 'function') {
    // Not an error (a build may have no registry), but the Terms section and the entity marks are then absent: say so once (WARN: fallback).
    if (!warnedNoBridge) {
      warnedNoBridge = true;
      getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-glossary', level: 'warn', message: 'No entity registry bridge in this build; organizations and people are not listed or marked (WARN: fallback)', error: { name: 'Warning', message: 'listEntityRegistry is not available', stack: '' } });
    }
    return Promise.resolve(null);
  }
  if (registryCache && Date.now() - registryCache.at < REGISTRY_TTL_MS) return Promise.resolve(registryCache.rows);
  // Two readers asking at once (the Terms rows and the marks) share one request.
  if (!inflight) {
    inflight = Promise.resolve(bridge.listEntityRegistry()).then(rows => { registryCache = { rows, at: Date.now() }; return rows; }).finally(() => { inflight = null; });
  }
  return inflight;
}

/** When the cached registry was read (0 when none): part of the Terms scan's cache key. */
export function registryStamp(): number { return registryCache?.at ?? 0; }

/** Forget the cached registry (a Try again, or a test). */
export function forgetRegistry(): void { registryCache = null; inflight = null; warnedNoBridge = false; }
