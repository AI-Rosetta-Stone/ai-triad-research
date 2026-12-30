// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3561: writes plain descriptions, one call at a time, and says where each one stands. An edit marks the idea 'waiting';
// the save that keeps the edit queues it; a failed call stays on the idea until someone tries again. The taxonomy store is
// passed in (`get`), never imported, so the store's own slice can call this module without an import cycle.

import { create } from 'zustand';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { campFile, campKeysOf } from '../hooks/useTaxonomyStore/campFiles';
import { isProtectedPlainDescription, writePlainDescription, type PlainDescriptionProvenance, type PlainDescriptionUpdates } from './regeneratePlainDescription';
import { mapErrorToUserMessage } from './errorMessages';
import type { Pov, PovTaxonomyFile, SituationsFile } from '../types/taxonomy';

/** A long fill is saved as it goes, so closing the app part way loses little. */
const SAVE_EVERY = 10;

export interface PlainJob {
  /** waiting: the full text changed and isn't saved yet. queued: being written, or next in line. failed: the call failed. */
  state: 'waiting' | 'queued' | 'failed';
  /** Why the call failed, in the reader's words. */
  reason?: string;
  /** The edit removed a plain description that a person or an agent had fixed by hand. */
  replacedHandWritten?: boolean;
}

export const usePlainDescriptionStore = create<{ jobs: Readonly<Record<string, PlainJob>> }>(() => ({ jobs: {} }));

/** The part of the taxonomy store the queue reads and writes. */
export interface PlainDescriptionTarget {
  readonly campKeys: readonly string[];
  readonly situations: SituationsFile | null;
  readonly dirty: ReadonlySet<string>;
  updatePovNode: (pov: Pov, nodeId: string, updates: PlainDescriptionUpdates) => void;
  updateSituationNode: (nodeId: string, updates: PlainDescriptionUpdates) => void;
  save: () => Promise<void>;
}

type GetTarget = () => PlainDescriptionTarget;

interface PlainNode {
  id: string;
  description: string;
  plain_description?: string | null;
  plain_description_provenance?: PlainDescriptionProvenance;
}

const queue: string[] = [];
let running: Promise<void> | null = null;

function setJob(id: string, job: PlainJob | null): void {
  const jobs = { ...usePlainDescriptionStore.getState().jobs };
  if (job) jobs[id] = job;
  else delete jobs[id];
  usePlainDescriptionStore.setState({ jobs });
}

function patchJob(id: string, patch: Pick<PlainJob, 'state' | 'reason'>): void {
  const replacedHandWritten = usePlainDescriptionStore.getState().jobs[id]?.replacedHandWritten;
  setJob(id, { ...patch, ...(replacedHandWritten ? { replacedHandWritten } : {}) });
}

function findNode(state: PlainDescriptionTarget, id: string): { node: PlainNode; camp: string | null } | null {
  for (const camp of campKeysOf(state)) {
    const file: PovTaxonomyFile | null = campFile(state, camp);
    const node = file?.nodes.find(n => n.id === id);
    if (node) return { node: node as PlainNode, camp };
  }
  const situation = state.situations?.nodes.find(n => n.id === id);
  return situation ? { node: situation as PlainNode, camp: null } : null;
}

/** The ids of the open topic's ideas and situations that have a full text and no plain one. */
export function missingPlainDescriptions(state: Pick<PlainDescriptionTarget, 'campKeys' | 'situations'>): string[] {
  const nodes: PlainNode[] = campKeysOf(state).flatMap(camp => (campFile(state, camp)?.nodes ?? []) as PlainNode[]);
  nodes.push(...((state.situations?.nodes ?? []) as PlainNode[]));
  return nodes.filter(n => !n.plain_description && n.description && !isProtectedPlainDescription(n.plain_description_provenance)).map(n => n.id);
}

/** Call when an edit changes a full description (which clears the plain one). */
export function noteDescriptionChanged(id: string, previousProvenance: PlainDescriptionProvenance): void {
  const job = usePlainDescriptionStore.getState().jobs[id];
  const replacedHandWritten = job?.replacedHandWritten || isProtectedPlainDescription(previousProvenance);
  if (job?.state === 'queued') return; // the running call sees the new text and runs again
  if (job?.state === 'waiting' && !!job.replacedHandWritten === replacedHandWritten) return;
  setJob(id, { state: 'waiting', ...(replacedHandWritten ? { replacedHandWritten } : {}) });
}

/** t/3708: the details queue writes this idea's plain text itself, so the save must not queue it. */
export function claimPlainDescription(id: string): void {
  if (usePlainDescriptionStore.getState().jobs[id]?.state === 'waiting') setJob(id, null);
}

/** Queue the ids for writing. An id already in line is not queued twice. */
export function requestPlainDescriptions(get: GetTarget, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    if (queue.includes(id) || usePlainDescriptionStore.getState().jobs[id]?.state === 'queued') continue;
    queue.push(id);
    patchJob(id, { state: 'queued' });
  }
  running ??= drain(get).finally(() => { running = null; });
  return running;
}

/** Drop everything still in line. The call already running finishes and is kept; the rest show as missing again. */
export function stopPlainDescriptions(): void {
  for (const id of queue.splice(0)) setJob(id, null);
}

/** Call after a successful save: the edits it kept get their new plain descriptions. */
export function writePlainDescriptionsAfterSave(get: GetTarget): void {
  const waiting = Object.entries(usePlainDescriptionStore.getState().jobs).filter(([, job]) => job.state === 'waiting').map(([id]) => id);
  if (waiting.length > 0) void requestPlainDescriptions(get, waiting);
}

/**
 * The queue saves only what it wrote itself. `ours` is the unsaved set as our last write left it: every edit replaces that
 * set, so a different non-empty one means someone else has unsaved work, which is theirs to save.
 */
async function drain(get: GetTarget): Promise<void> {
  let ours: ReadonlySet<string> | null = null;
  let unsaved = 0;
  const saveOurs = async () => {
    if (!ours || ours.size === 0 || get().dirty !== ours) return;
    unsaved = 0;
    await get().save();
  };
  do {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
      const apply = await writeOne(get, id);
      if (!apply) continue;
      const safe: boolean = get().dirty.size === 0 || get().dirty === ours;
      apply();
      ours = safe ? get().dirty : null;
      if (++unsaved >= SAVE_EVERY) await saveOurs();
    }
    await saveOurs();
  } while (queue.length > 0); // our own save can queue more
}

/** Make one call. Returns the store write to do, or null when there is nothing to write. */
async function writeOne(get: GetTarget, id: string): Promise<(() => void) | null> {
  const found = findNode(get(), id);
  if (!found?.node.description || isProtectedPlainDescription(found.node.plain_description_provenance)) {
    setJob(id, null);
    return null;
  }
  const { description } = found.node;
  let updates: PlainDescriptionUpdates;
  try {
    updates = await writePlainDescription(description);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'plain-description', level: 'warn',
      message: `Plain description generation failed for ${id}`,
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    patchJob(id, { state: 'failed', reason: mapErrorToUserMessage(err) });
    return null;
  }
  const now = findNode(get(), id);
  if (!now || isProtectedPlainDescription(now.node.plain_description_provenance)) {
    setJob(id, null);
    return null;
  }
  if (now.node.description !== description) {
    // The text changed during the call. Saved already: write again now. Still unsaved: the save will queue it.
    if (get().dirty.size === 0) queue.push(id);
    else patchJob(id, { state: 'waiting' });
    return null;
  }
  return () => {
    if (now.camp) get().updatePovNode(now.camp as Pov, id, updates);
    else get().updateSituationNode(id, updates);
    setJob(id, null);
  };
}

/** Tests only. */
export function resetPlainDescriptionQueue(): void {
  queue.length = 0;
  running = null;
  usePlainDescriptionStore.setState({ jobs: {} });
}
