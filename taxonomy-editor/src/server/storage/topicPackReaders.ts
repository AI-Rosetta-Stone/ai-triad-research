// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2172 PR4: topic-aware pack readers (read only).
 *
 * `fileIO.readTaxonomyFile` and `fileIO.readEdgesFileWithVersion` read the DEFAULT topic: the module-level backend and the process-wide data root.
 * These two take a scope instead: the topic's backend (from the registry, t/2173) and the topic's loaded context (lib/topic), whose resolved paths
 * are the only place a pack's layout is decided (PA t/2300#8: take the paths from the context, join nothing here). Their results have the shape of
 * the fileIO readers' results. The fileIO readers are unchanged, so a one-topic site behaves as before; TaxonomyServer's wiring chooses which to call.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import type { TopicContext } from '../../../../lib/topic/context.js';
import type { StorageBackend } from './storageBackend.js';
import { BASE_BRANCH_REF } from './baseBranchRef.js';

export interface TopicReadScope {
  readonly backend: Pick<StorageBackend, 'readFile'> & Partial<Pick<StorageBackend, 'readFileWithVersion' | 'fileExists' | 'listDirectory' | 'readFileStrict' | 'readBinaryFile'>>;
  readonly ctx: TopicContext;
}

function notFound(filePath: string, location: string): ActionableError {
  return new ActionableError({
    goal: 'Read taxonomy file', problem: `Taxonomy file not found: ${filePath}`, location, httpStatus: 404, code: 'TAXONOMY_FILE_NOT_FOUND',
    nextSteps: ['Verify the camp file exists in the topic\'s taxonomy directory'],
  });
}

/** The pack path of the situations file: the manifest's, else its fallback when only that exists. */
async function situationsPath(scope: TopicReadScope): Promise<string> {
  const primary = scope.ctx.situationsFile();
  const fallback = scope.ctx.situationsFallbackFile();
  if (fallback === undefined || !scope.backend.fileExists) return primary;
  if (await scope.backend.fileExists(primary)) return primary;
  return (await scope.backend.fileExists(fallback)) ? fallback : primary;
}

/** `readTaxonomyFile` for a topic. `pov` is one of the topic's camp keys or 'situations'; anything else is refused by the context (`camp_unknown`). */
export async function readTaxonomyFileFor(scope: TopicReadScope, pov: string, opts?: { ref?: string }): Promise<unknown> {
  const filePath = pov === 'situations' ? await situationsPath(scope) : scope.ctx.taxonomyFile(pov);
  const raw = await scope.backend.readFile(filePath, opts);
  if (raw === null) throw notFound(filePath, 'server/storage/topicPackReaders.ts → readTaxonomyFileFor');
  return JSON.parse(raw.replace(/^﻿/, ''));
}

/**
 * `fileIO.readTaxonomyFileRawWithVersion` for a topic (t/2170 B2): the camp file's RAW text (a BOM is KEPT: the route strips it) and its content version, pinned to the base
 * ref like the other topic readers. `pov` is a camp key or 'situations' (the fallback-aware path); anything else is `camp_unknown` from the context. Absent: the 404
 * `TAXONOMY_FILE_NOT_FOUND`. A backend that cannot version returns an empty version (the route then skips its cache).
 */
export async function readTaxonomyFileRawWithVersionFor(scope: TopicReadScope, pov: string): Promise<{ content: string; version: string }> {
  const filePath = pov === 'situations' ? await situationsPath(scope) : scope.ctx.taxonomyFile(pov);
  const opts = { ref: BASE_BRANCH_REF };
  let result: { content: string; version: string } | null;
  if (scope.backend.readFileWithVersion) result = await scope.backend.readFileWithVersion(filePath, opts);
  else { const content = await scope.backend.readFile(filePath, opts); result = content === null ? null : { content, version: '' }; }
  if (result === null) throw notFound(filePath, 'server/storage/topicPackReaders.ts → readTaxonomyFileRawWithVersionFor');
  return result;
}

/** `readEdgesFileWithVersion` for a topic (t/2738, ruling t/2172#18): null ONLY when the file is absent. A read or parse failure is recorded and thrown as `pack_file_unreadable`
 *  (503 when the backend says the failure is transient, else 500), so an outage never reads as "this pack has no edges". Not pinned to the base ref: like the default-topic reader,
 *  the edges file is read through the caller's session overlay and its version is the save's write precondition. */
export async function readEdgesFileWithVersionFor(scope: TopicReadScope): Promise<{ data: unknown; version: string } | null> {
  try {
    const filePath = scope.ctx.resolve(`${scope.ctx.taxonomyDir}/edges.json`);
    if (scope.backend.readFileWithVersion) {
      const r = await scope.backend.readFileWithVersion(filePath);
      return r === null ? null : { data: JSON.parse(r.content), version: r.version };
    }
    const content = await scope.backend.readFile(filePath);
    return content === null ? null : { data: JSON.parse(content), version: '' };
  } catch (err: unknown) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'file-io', level: 'error',
      message: `readEdgesFileWithVersionFor(${scope.ctx.id}): the edges file is present but cannot be read or parsed`,
      error: { name: (err as Error)?.name ?? 'Error', message: String(err), stack: (err as Error)?.stack },
    });
    throw new ActionableError({
      goal: `Read the edges of topic '${scope.ctx.id}'`, problem: `the edges file of topic '${scope.ctx.id}' exists but cannot be read or parsed`, location: 'server/storage/topicPackReaders.ts',
      nextSteps: ['See the system.error record for the cause; fix or restore edges.json in the pack of that topic.'], code: 'pack_file_unreadable',
      httpStatus: (err as { kind?: unknown } | null)?.kind === 'transient' ? 503 : 500,
    });
  }
}
