// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import path from 'path';

import { resolveDataPath } from './fileIO.js';
import { assertSafeId } from '../../../lib/electron-shared/safeId.js';
import { createDebateFiles, writeHeldFile } from './debateFiles.js';
import { ActionableError } from '../../../lib/debate/errors.js';
import { getGlobalRecorder } from '../../../lib/flight-recorder/index.js';
import type { OpEdSet, OpEdSetSummary } from '../../../lib/oped/types.js';

const OPED_DIR = resolveDataPath('oped-sets');
const files = createDebateFiles(OPED_DIR); // t/3217

function finalPath(setId: string): string {
  assertSafeId(setId, 'oped set id');
  return path.join(OPED_DIR, `oped-${setId}.json`);
}

function wipPath(setId: string): string {
  assertSafeId(setId, 'oped set id');
  return path.join(OPED_DIR, `oped-${setId}-wip.json`);
}

export function saveOpEdSetTemp(set: OpEdSet): void {
  writeHeldFile(files, wipPath(set.set_id), JSON.stringify(set, null, 2) + '\n');
}

export function finalizeOpEdSet(set: OpEdSet): void {
  const filePath = finalPath(set.set_id);
  const wip = wipPath(set.set_id);
  try {
    writeHeldFile(files, filePath, JSON.stringify(set, null, 2) + '\n');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'opedIO', level: 'error',
      message: `Op-ed set finalize failed for ${set.set_id}`,
      error: { name: (err as Error).name ?? 'Error', message: String((err as Error).message ?? err), stack: (err as Error).stack },
    });
    throw new ActionableError({
      goal: `Finalize op-ed set ${set.set_id} to ${filePath}`,
      problem: 'Atomic write failed — the target file may be locked by another process.',
      location: 'taxonomy-editor/src/main/opedIO.ts finalizeOpEdSet',
      nextSteps: [
        `The in-progress snapshot is preserved at ${wip}.`,
        'Retry after the file lock clears.',
      ],
      innerError: err,
    });
  }
  if (files.exists(wip)) {
    try { files.remove(wip); } catch { /* telemetry — silent by design; wip cleanup is best-effort */ }
  }
  getGlobalRecorder()?.record({
    type: 'state.save', component: 'opedIO', level: 'info',
    message: 'Op-ed set finalized',
    data: { set_id: set.set_id, member_count: set.opeds.length },
  });
}

export function loadOpEdSet(setId: string): OpEdSet {
  const filePath = finalPath(setId);
  if (!files.exists(filePath)) {
    throw new ActionableError({
      goal: `Load op-ed set ${setId}`,
      problem: `Op-ed set file not found at ${filePath}`,
      location: 'taxonomy-editor/src/main/opedIO.ts loadOpEdSet',
      nextSteps: ['Verify the set was created successfully before loading'],
    });
  }
  const raw = files.read(filePath).toString('utf-8');
  return JSON.parse(raw) as OpEdSet;
}

export function deleteOpEdSet(setId: string): void {
  const filePath = finalPath(setId);
  if (!files.exists(filePath)) {
    throw new ActionableError({
      goal: `Delete op-ed set ${setId}`,
      problem: `Op-ed set file not found at ${filePath}`,
      location: 'taxonomy-editor/src/main/opedIO.ts deleteOpEdSet',
      nextSteps: ['Verify the set exists before attempting deletion'],
    });
  }
  files.remove(filePath);
}

/**
 * t/2544 (t/2494): the AI short-title fields and the first complete member's headline for the list row, each only
 * when present and well-typed (an old set's summary is unchanged). Mirrors chatIO.listChatSessions (t/2537).
 * Spread, not named fields: the optional members land on OpEdSetSummary with Shared Lib's t/2543.
 */
function titleFieldsOf(set: OpEdSet): Record<string, string> {
  const raw = set as unknown as Record<string, unknown>;
  const out: Record<string, string> = {};
  if (typeof raw.short_title === 'string' && raw.short_title !== '') out.short_title = raw.short_title;
  if (raw.title_provenance === 'ai-drafted' || raw.title_provenance === 'human-edited' || raw.title_provenance === 'fallback') out.title_provenance = raw.title_provenance;
  if (typeof raw.title_model === 'string' && raw.title_model !== '') out.title_model = raw.title_model;
  const headline = set.opeds.find(o => o.status === 'complete' && typeof o.headline === 'string' && o.headline !== '')?.headline;
  if (headline) out.headline = headline;
  return out;
}

export function listOpEdSets(): OpEdSetSummary[] {
  const summaries: OpEdSetSummary[] = [];
  for (const entry of files.list(OPED_DIR) ?? []) {
    if (!entry.startsWith('oped-') || !entry.endsWith('.json') || entry.endsWith('-wip.json')) continue;
    try {
      const set = JSON.parse(files.read(path.join(OPED_DIR, entry)).toString('utf-8')) as OpEdSet;
      summaries.push({
        set_id: set.set_id,
        topic: set.topic,
        created_at: set.created_at,
        camps: [...new Set(set.opeds.map(o => o.pov))],
        voice_count: set.opeds.length,
        ...titleFieldsOf(set),
      });
    } catch { /* telemetry — silent by design; skip unreadable/corrupt entries */ }
  }
  return summaries.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

export function saveOpEdSet(set: OpEdSet): void {
  // Atomic whole-set write (rename edits topic in-place) — mirrors saveDebateSession.
  finalizeOpEdSet(set);
}
