// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { draftListSummary } from '@lib/debate/draftTest/listSummary';
import { api } from '@bridge';
import type { DebateSession } from '../../../types/debate';
import type { DebateStore } from '../types';
import type { DebateDelta } from '@lib/debate/types';

// t/1590 step 4: the save paths persistDebateToServer (sessionSlice.ts) chooses between, split out so the function is under the
// complexity budget. The path choice stays in persistDebateToServer; the steps below are what each path does. A leaf: the slice
// imports it, never the reverse. Behaviour is the original inline code, moved (t/1637 notes kept where they explain a rule).

type StoreSet = (partial: Partial<DebateStore> | ((state: DebateStore) => Partial<DebateStore>)) => void;
/** What buildDebateDelta (slices/, which a shared module must not import) found: nothing to send, a change only a full PUT can carry, or the delta. */
export type DeltaResult = { kind: 'empty' } | { kind: 'full' } | { kind: 'delta'; delta: DebateDelta };
/** The diagnostics the slice builds for a save (phase, sizes, caller); only `caller` is read here, the rest is passed through to the recorder. */
type SaveDiag = { caller: string } & Record<string, unknown>;

/** What every save path does once the server has the debate: refresh this debate's row in the sessions list and record the save. */
export function recordSaved(set: StoreSet, activeDebate: DebateSession, saveDiag: SaveDiag, mode: string, saveVersion?: number): void {
  // The same function the list index uses; an ordinary debate gets no field at all.
  const draft = draftListSummary(activeDebate as unknown as Record<string, unknown>);
  set((state) => ({
    sessions: state.sessions.map((s) =>
      s.id === activeDebate.id
        // t/4021: a draft test's row is counted again too, or a finished run still reads as it did when the list loaded.
        ? { ...s, title: activeDebate.title, updated_at: activeDebate.updated_at, phase: activeDebate.phase, ...(draft ? { draft } : {}) }
        : s,
    ),
  }));
  getGlobalRecorder()?.record({ type: 'state.save', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'Debate saved', data: { ...saveDiag, save_mode: mode, save_version: saveVersion } });
}

/**
 * Full PUT + baseline seed. `baseVersion` is the version the server currently holds; we stamp baseVersion+1 so a subsequent
 * delta's baseVersion matches the stored value. The snapshot we install is the EXACT state we sent, captured BEFORE the await,
 * never a post-await re-clone (t/1637 load-bearing condition: an edit landing mid-flight must survive into the next delta).
 */
export async function fullPutAndSeed(set: StoreSet, activeDebate: DebateSession, saveDiag: SaveDiag, baseVersion: number): Promise<void> {
  const nextVersion = baseVersion + 1;
  activeDebate._saveVersion = nextVersion;
  const sent = structuredClone(activeDebate);
  await api.saveDebateSession(activeDebate, saveDiag.caller);
  set({ _lastSyncedSnapshot: sent, _lastSyncedVersion: nextVersion });
  recordSaved(set, activeDebate, saveDiag, 'full', nextVersion);
}

/** The server's reported version on a delta version_conflict error, when it is a number. */
function conflictServerVersion(deltaErr: unknown): number | undefined {
  const currentVersion = (deltaErr as Error & { currentVersion?: number }).currentVersion;
  return typeof currentVersion === 'number' ? currentVersion : undefined;
}

/** Web, 2nd+ save with an established baseline: ships the incremental delta, skips an empty one, full-PUTs a change the delta cannot represent. */
export async function saveByDelta(set: StoreSet, activeDebate: DebateSession, saveDiag: SaveDiag, result: DeltaResult, lastSyncedVersion: number): Promise<void> {
  if (result.kind === 'empty') {
    // Nothing changed since the last sync: skip the network round-trip.
    getGlobalRecorder()?.record({ type: 'state.save', component: 'debate-store', level: 'info', debate_id: activeDebate.id, message: 'Debate save skipped — no changes since last sync', data: { ...saveDiag, save_mode: 'noop' } });
    return;
  }
  if (result.kind === 'full') {
    // A change the delta model can't represent (in-place transcript/mutation edit or truncation): full-PUT and re-baseline.
    await fullPutAndSeed(set, activeDebate, saveDiag, lastSyncedVersion);
    return;
  }
  const sent = structuredClone(activeDebate);
  try {
    const { newVersion } = await api.saveDebateDelta(result.delta);
    activeDebate._saveVersion = newVersion;
    sent._saveVersion = newVersion;
    set({ _lastSyncedSnapshot: sent, _lastSyncedVersion: newVersion });
    recordSaved(set, activeDebate, saveDiag, 'delta', newVersion);
  } catch (deltaErr) {
    const code = (deltaErr as Error & { errorCode?: string }).errorCode;
    if (code !== 'version_conflict') throw deltaErr; // save_in_progress / other: the caller's catch handles it
    // Stale baseVersion: another writer advanced the server. Fall back to an UNCONDITIONAL (never version-gated) full PUT,
    // last-writer-wins, so a second concurrent write can't re-conflict us into a retry loop (t/1637). Stamp from the server's
    // reported currentVersion when it is a number.
    const reported = (deltaErr as Error & { currentVersion?: number }).currentVersion;
    getGlobalRecorder()?.record({ type: 'state.save-coalesced', component: 'debate-store', level: 'warn', debate_id: activeDebate.id, message: `Delta save version_conflict (server at ${reported ?? '?'}) — falling back to full PUT` });
    await fullPutAndSeed(set, activeDebate, saveDiag, conflictServerVersion(deltaErr) ?? lastSyncedVersion);
  }
}
