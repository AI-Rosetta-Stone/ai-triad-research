// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2172 PR4b-1: topic-aware readers for the pack files the reading pages load WHOLE (read only): conflicts and their clusters, the aggregated cruxes, the policy registry, the
 * lineage categories and enrichments, and the "is there data" listing. Each is the `...For` form of a fileIO reader (same result shape, same pinning, same degrade-to-null) over
 * a `TopicReadScope` (topicPackReaders.ts): the topic's backend and its loaded context. Every path comes from the context; the one place a layout is assumed is the pack's
 * `conflicts/` folder and `calibration/core/` folder, which are the roots topicRoots.ts names for a pack (rule 1 and rule 3), because the manifest has no field for them.
 * The fileIO readers are unchanged, so the default topic and a one-topic site read as before. No module-level cache here: a caller caches PER TOPIC (the lineage
 * enrichments cache in fileIO is process-wide and is not copied).
 */

import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { BASE_BRANCH_REF } from './baseBranchRef.js';
import type { TopicReadScope } from './topicPackReaders.js';

type Versioned = { data: unknown; version: string };

function warnRecord(scope: TopicReadScope, what: string, err: unknown): { type: 'system.error'; component: string; message: string; data: { error: string } } {
  return { type: 'system.error', component: 'file-io', message: `${what}(${scope.ctx.id}): read/parse failed, returning the empty answer`, data: { error: String(err) } };
}

const taxonomyPath = (scope: TopicReadScope, file: string): string => scope.ctx.resolve(`${scope.ctx.taxonomyDir}/${file}`);
const conflictsPath = (scope: TopicReadScope, file: string): string => scope.ctx.resolve(`conflicts/${file}`);

/** A file read with its version; a backend with no versions answers the empty version (never stale). Null when absent. A read or parse failure propagates to the caller. */
async function readVersioned(scope: TopicReadScope, filePath: string, opts?: { ref?: string }): Promise<{ content: string; version: string } | null> {
  if (scope.backend.readFileWithVersion) return scope.backend.readFileWithVersion(filePath, opts);
  const content = await scope.backend.readFile(filePath, opts);
  return content === null ? null : { content, version: '' };
}

async function readJsonVersioned(scope: TopicReadScope, what: string, filePath: string, opts?: { ref?: string }): Promise<Versioned | null> {
  try {
    const r = await readVersioned(scope, filePath, opts);
    return r === null ? null : { data: JSON.parse(r.content), version: r.version };
  } catch (err: unknown) {
    getGlobalRecorder()?.record({ ...warnRecord(scope, what, err), level: 'warn' });
    return null;
  }
}

async function readJsonPinned(scope: TopicReadScope, filePath: string, opts: { ref?: string; optional?: boolean }): Promise<unknown | null> {
  const raw = await scope.backend.readFile(filePath, opts);
  if (raw === null) return null;
  try { return JSON.parse(raw); } catch (err: unknown) { getGlobalRecorder()?.record({ ...warnRecord(scope, `parse ${filePath.slice(-40)}`, err), level: 'warn' }); return null; } // unparsable: "absent" to its readers, as in fileIO, and now recorded
}

/** `readAllConflictFilesWithVersion` for a topic: the wrapper's `conflicts` array and the file's version; an absent, unreadable or malformed file is an empty list with the empty version. */
export async function readConflictsWithVersionFor(scope: TopicReadScope): Promise<{ conflicts: unknown[]; version: string }> {
  try {
    const r = await readVersioned(scope, conflictsPath(scope, 'conflicts.json'));
    if (r === null) return { conflicts: [], version: '' };
    const parsed = JSON.parse(r.content) as { conflicts?: unknown };
    return { conflicts: Array.isArray(parsed.conflicts) ? parsed.conflicts : [], version: r.version };
  } catch (err: unknown) { // an unreadable conflicts file is an empty list, as in conflictsFileIO, and recorded
    getGlobalRecorder()?.record({ ...warnRecord(scope, 'readConflictsWithVersion', err), level: 'warn' });
    return { conflicts: [], version: '' };
  }
}

/** `readConflictClustersWithVersion`: pipeline-generated, pinned to the base branch. */
export function readConflictClustersWithVersionFor(scope: TopicReadScope): Promise<Versioned | null> {
  return readJsonVersioned(scope, 'readConflictClustersWithVersion', conflictsPath(scope, '_conflict-clusters.json'), { ref: BASE_BRANCH_REF });
}

/** `readAggregatedCruxesWithVersion`. */
export function readAggregatedCruxesWithVersionFor(scope: TopicReadScope): Promise<Versioned | null> {
  return readJsonVersioned(scope, 'readAggregatedCruxesWithVersion', taxonomyPath(scope, 'aggregated-cruxes.json'));
}

/** `readLineageCategories`: pipeline-generated, pinned to the base branch; null when absent or unparsable. */
export function readLineageCategoriesFor(scope: TopicReadScope): Promise<unknown | null> {
  return readJsonPinned(scope, taxonomyPath(scope, 'lineage_categories.json'), { ref: BASE_BRANCH_REF });
}

/** `readPolicyRegistry`: the manifest's policy-actions file; null when the topic has no policy module, the file is absent, or it cannot be read or parsed (recorded). */
export async function readPolicyRegistryFor(scope: TopicReadScope): Promise<unknown | null> {
  const filePath = scope.ctx.policyActionsFile();
  if (filePath === undefined) return null;
  try {
    const raw = await scope.backend.readFile(filePath);
    return raw === null ? null : JSON.parse(raw);
  } catch (err: unknown) {
    getGlobalRecorder()?.record({ ...warnRecord(scope, 'readPolicyRegistry', err), level: 'warn' });
    return null;
  }
}

/** `readLineageEnrichments`, reshaped as fileIO does; `{}` when absent or unparsable. Not pinned: a promote writes this file through the session backend (t/4391). No cache here. */
export async function readLineageEnrichmentsFor(scope: TopicReadScope): Promise<Record<string, unknown>> {
  const raw = await scope.backend.readFile(scope.ctx.resolve('calibration/core/lineage-enrichments.json'), { optional: true });
  if (raw === null) return {};
  try {
    const data = JSON.parse(raw) as Record<string, { category?: string; description?: string; url?: string | null }>;
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(data)) {
      result[key] = {
        label: key,
        summary: entry.description ?? '',
        example: '',
        frequency: entry.category ? `Category: ${entry.category}` : '',
        links: entry.url ? [{ label: 'Reference', url: entry.url }] : [],
      };
    }
    return result;
  } catch (err: unknown) { // an unparsable enrichments file is empty, as in fileIO, and recorded
    getGlobalRecorder()?.record({ ...warnRecord(scope, 'readLineageEnrichments', err), level: 'warn' });
    return {};
  }
}

/** `isDataAvailable`: the topic's taxonomy folder holds a JSON file other than the embeddings and edges files. False (recorded) when it cannot be listed. */
export async function isDataAvailableFor(scope: TopicReadScope): Promise<boolean> {
  const dir = scope.ctx.resolve(scope.ctx.taxonomyDir);
  try {
    const files = await scope.backend.listDirectory?.(dir);
    return (files ?? []).some((f) => f.endsWith('.json') && f !== 'embeddings.json' && f !== 'edges.json');
  } catch (err: unknown) {
    getGlobalRecorder()?.record({ ...warnRecord(scope, 'isDataAvailable', err), level: 'warn' });
    return false;
  }
}
