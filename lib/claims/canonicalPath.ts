// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The one resolver for a run's canonical.txt (t/2037, D-146 B).
 *
 * Layout (Comp-Linguist, t/2019#4 D, TL plan t/2019#11):
 *   new  <sources root>/<docId>/derived/<runId>/canonical.txt
 *   old  <data root>/claims/v2/<docId>/runs/<runId>/canonical.txt
 * During the transition a file missing in the new place is read from the old one with a WARN. The bytes are the same either
 * way (the move is hash-bound), so callers keep verifying manifest.canonical_sha256 on whatever comes back.
 *
 * The PowerShell resolver (t/2039) mirrors this contract; both are pinned by __fixtures__/canonical-path-cases.json.
 */

import fs from 'node:fs';
import path from 'node:path';
import { ActionableError } from '../debate/errors.js';

export type CanonicalOrigin = 'sources' | 'data';
export interface CanonicalText { text: string; origin: CanonicalOrigin }

const SEGMENT = /^[A-Za-z0-9._-]+$/;

function checkSegment(kind: 'docId' | 'runId', value: string): void {
  if (!SEGMENT.test(value) || value === '.' || value === '..') {
    throw new ActionableError({
      goal: `Locate canonical.txt for ${kind} ${JSON.stringify(value)}`,
      problem: `${kind} must be one path segment of letters, digits, dot, dash or underscore`,
      location: 'claims/canonicalPath',
      nextSteps: ['Pass the document id and run id as recorded in current.json', 'Do not pass a path'],
    });
  }
}

/** Relative path of canonical.txt under the sources root. */
export function canonicalSourcesPath(docId: string, runId: string): string {
  checkSegment('docId', docId);
  checkSegment('runId', runId);
  return `${docId}/derived/${runId}/canonical.txt`;
}

/** Relative path of canonical.txt under the data root (the pre-move location). */
export function canonicalDataPath(docId: string, runId: string): string {
  checkSegment('docId', docId);
  checkSegment('runId', runId);
  return `claims/v2/${docId}/runs/${runId}/canonical.txt`;
}

/** The most documents remembered as already warned (t/2111): a long-lived server never grows the set past this. */
export const MAX_WARNED_FALLBACKS = 5000;
const warnedFallback = new Set<string>();

/** Test hook: forget which documents have already warned. */
export function resetCanonicalFallbackWarnings(): void {
  warnedFallback.clear();
}

function warnFallback(docId: string, runId: string, warn: ((line: string) => void) | undefined): void {
  const key = `${docId}/${runId}`;
  if (warnedFallback.has(key)) return;
  if (warnedFallback.size >= MAX_WARNED_FALLBACKS) warnedFallback.delete(warnedFallback.values().next().value as string); // drop the oldest: it may warn once more
  warnedFallback.add(key);
  (warn ?? ((l: string) => console.warn(l)))(
    `WARN canonicalPath: ${docId} run ${runId} has no canonical.txt in the sources layout (${canonicalSourcesPath(docId, runId)}); reading the old data path ${canonicalDataPath(docId, runId)} (transition fallback, t/2037)`,
  );
}

/**
 * Read canonical.txt through two readers, new place first. `readSources` is null when no sources location is configured (the
 * hosted server before t/2038): nothing is configured to be missing from, so the data path is read without a WARN. A configured
 * sources location that lacks the file warns once per run. Returns null when neither place has it.
 */
export async function readCanonicalText(opts: {
  docId: string;
  runId: string;
  readSources: ((relPath: string) => Promise<string | null>) | null;
  readData: (relPath: string) => Promise<string | null>;
  warn?: (line: string) => void;
}): Promise<CanonicalText | null> {
  const fromSources = opts.readSources ? await opts.readSources(canonicalSourcesPath(opts.docId, opts.runId)) : null;
  if (fromSources !== null) return { text: fromSources, origin: 'sources' };
  const fromData = await opts.readData(canonicalDataPath(opts.docId, opts.runId));
  if (fromData === null) return null;
  if (opts.readSources) warnFallback(opts.docId, opts.runId, opts.warn);
  return { text: fromData, origin: 'data' };
}

/** The same lookup on the local file system: sourcesRoot null means no sources checkout is configured (no WARN then). Bytes are returned as is. */
export function readCanonicalFile(opts: {
  docId: string;
  runId: string;
  sourcesRoot: string | null;
  dataRoot: string;
  warn?: (line: string) => void;
}): CanonicalText | null {
  if (opts.sourcesRoot !== null) {
    const file = path.join(opts.sourcesRoot, ...canonicalSourcesPath(opts.docId, opts.runId).split('/'));
    if (fs.existsSync(file)) return { text: fs.readFileSync(file, 'utf8'), origin: 'sources' };
  }
  const old = path.join(opts.dataRoot, ...canonicalDataPath(opts.docId, opts.runId).split('/'));
  if (!fs.existsSync(old)) return null;
  if (opts.sourcesRoot !== null) warnFallback(opts.docId, opts.runId, opts.warn);
  return { text: fs.readFileSync(old, 'utf8'), origin: 'data' };
}
