// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3558 (t/3566): the page's half of "a save over a file changed on disk is refused". Remembers edges and conflicts as
// read or last saved, merges a re-read over unsaved edits, and holds what the save bar says about a refused save.

import { create } from 'zustand';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { api } from '@bridge';
import { mapErrorToUserMessage } from '../../../utils/errorMessages';
import type { ConflictFile, Edge, EdgesFile } from '../../../types/taxonomy';

export interface DiskNotice {
  /** Why the reload failed, or null when it worked. */
  error: string | null;
  /** Items changed both here and on disk: saving replaces the disk version. */
  names: readonly string[];
}

export const useDiskReloadStore = create<{ refusedText: string | null; notice: DiskNotice | null }>(() => ({ refusedText: null, notice: null }));

/** Call for a failed save: the bar offers the reload only for the refusal it can answer. */
export function noteSaveFailure(err: unknown, saveErrorText: string): void {
  if ((err as { code?: string }).code === 'FILE_CHANGED_ON_DISK') useDiskReloadStore.setState({ refusedText: saveErrorText, notice: null });
}

/**
 * A successful save, or a load that discards the edits, ends what the bar said about the refused one. Called by the store,
 * not by the bar: in Simple view a saved bar is not on screen, so it could not clear its own notice.
 */
export function clearDiskNotice(): void {
  useDiskReloadStore.setState({ refusedText: null, notice: null });
}

/** t/3558: tell the desktop main process the page now holds these files. Without it a later save is refused (safe). */
export async function confirmFilesInUse(keys: readonly string[]): Promise<void> {
  try {
    await api.taxonomyFilesInUse(keys);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'taxonomyFilesInUse failed; the next save may be refused (WARN: reload again)',
      data: { keys: [...keys] }, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

// ── Edges and conflicts: as read or last saved ──

let edgesBase: readonly Edge[] = [];
let conflictBase = new Map<string, ConflictFile>();

export function rememberEdges(file: EdgesFile | null): void {
  edgesBase = file?.edges ?? [];
}

export function rememberConflicts(conflicts: readonly ConflictFile[]): void {
  conflictBase = new Map(conflicts.map(c => [c.claim_id, c]));
}

export function saveEdgesRemembering(file: EdgesFile): Promise<void> {
  return api.saveEdges(file).then(() => rememberEdges(file));
}

export function saveConflictRemembering(key: string, conflict: ConflictFile): Promise<void> {
  return api.saveConflictFile(key, conflict).then(() => { conflictBase.set(conflict.claim_id, conflict); });
}

/** Key-order-independent JSON, so "changed" means a real value change. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

function group<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const item of items) out.set(keyOf(item), [...(out.get(keyOf(item)) ?? []), item]);
  return out;
}

const groupText = (items: readonly unknown[] | undefined): string => (items ?? []).map(stable).sort().join('\n');

/**
 * Merge per key: a key unchanged here takes the disk version; a key changed here keeps ours, and is reported when disk
 * changed it to something else too.
 */
export function mergeByKey<T>(base: readonly T[], local: readonly T[], fresh: readonly T[], keyOf: (item: T) => string): { items: T[]; changedBoth: string[] } {
  const [b, l, f] = [group(base, keyOf), group(local, keyOf), group(fresh, keyOf)];
  const items: T[] = [];
  const changedBoth: string[] = [];
  for (const key of new Set([...f.keys(), ...l.keys(), ...b.keys()])) {
    const [was, mine, disk] = [groupText(b.get(key)), groupText(l.get(key)), groupText(f.get(key))];
    if (mine === was) { items.push(...(f.get(key) ?? [])); continue; }
    items.push(...(l.get(key) ?? []));
    if (disk !== was && disk !== mine) changedBoth.push(key);
  }
  return { items, changedBoth };
}

const edgeKey = (e: Edge): string => `${e.source}\u0000${e.type}\u0000${e.target}`;

export interface SideState {
  readonly edgesFile: EdgesFile | null;
  readonly conflicts: ConflictFile[];
  readonly dirty: ReadonlySet<string>;
}

type SideSet = (patch: { edgesFile?: EdgesFile | null; conflicts?: ConflictFile[] }) => void;

export interface SideReload {
  error: string | null;
  /** Names of links and conflicts changed both here and on disk. */
  names: string[];
}

function readFailure(what: string, err: unknown) {
  return {
    type: 'system.error' as const, component: 'taxonomy-store', level: 'error' as const, message: `disk reload: reading ${what} failed; kept what was loaded`,
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  };
}

/** Re-read edges if they are loaded. Unsaved edits to them are kept. */
export async function reloadEdges(get: () => SideState, set: SideSet, nameOf: (id: string) => string = id => id): Promise<SideReload> {
  if (!get().edgesFile) return { error: null, names: [] };
  try {
    const fresh = await api.loadEdgesForEdit() as EdgesFile | null;
    const local = get().edgesFile;
    if (!fresh || !Array.isArray(fresh.edges) || !local) return { error: null, names: [] };
    const edited = get().dirty.has('edges');
    const merged = edited ? mergeByKey(edgesBase, local.edges, fresh.edges, edgeKey) : { items: fresh.edges, changedBoth: [] };
    rememberEdges(fresh);
    set({ edgesFile: { ...fresh, edges: merged.items } });
    return { error: null, names: merged.changedBoth.map(key => { const [source, , target] = key.split('\u0000'); return `the link ${nameOf(source)} → ${nameOf(target)}`; }) };
  } catch (err) {
    getGlobalRecorder()?.record(readFailure('edges', err));
    return { error: mapErrorToUserMessage(err), names: [] };
  }
}

/** Re-read conflicts if they are loaded. A conflict with unsaved edits is kept. */
export async function reloadConflicts(get: () => SideState, set: SideSet): Promise<SideReload> {
  if (get().conflicts.length === 0) return { error: null, names: [] };
  try {
    const fresh = await api.loadConflictFilesForEdit() as ConflictFile[];
    const { conflicts: local, dirty } = get();
    const base = [...conflictBase.values()];
    // Only a dirty conflict has local edits; every other one takes the disk version.
    const mine = [...base.filter(c => !dirty.has(c.claim_id)), ...local.filter(c => dirty.has(c.claim_id))];
    const merged = mergeByKey(base, mine, fresh, c => c.claim_id);
    rememberConflicts(fresh);
    set({ conflicts: merged.items });
    return { error: null, names: merged.changedBoth.map(id => local.find(c => c.claim_id === id)?.claim_label || id) };
  } catch (err) {
    getGlobalRecorder()?.record(readFailure('conflicts', err));
    return { error: mapErrorToUserMessage(err), names: [] };
  }
}
