// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4439: reload the taxonomy from the (now rebased) session branch WITHOUT losing unsaved edits. Used by the
// save-bar Resync (t/4346): a save that failed on stale untouched nodes (t/4325) should succeed once those are
// refreshed, while the user's own edits stay exactly as they are. Design approved by Quality, t/4439#1-#3.
//
// Per node, against the load/save baseline (staleBranchHint.ts):
//   local untouched + upstream present  -> fresh
//   local untouched + upstream gone     -> dropped (deleted upstream)
//   local edited    + any               -> local kept (conflict if upstream changed it too)
//   new locally                         -> local kept, after its nearest preceding neighbour in the result
//   deleted locally + upstream present  -> stays deleted (conflict if upstream changed it)
//   new upstream                        -> added
// The user's local change always wins; a conflict is reported, never silently resolved.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { baselineNodeFor, isBaselineNode, markFilesAsBaseline } from './staleBranchHint';
import { api } from '@bridge';
import { campPatch, campKeysOf, requireCampFields } from '../campFiles'; // t/1970 S2a
import { documentTopic } from '../../../topic/documentTopic'; // t/1970 S2a: the camps to reload, read at call time
import { mapErrorToUserMessage } from '../../../utils/errorMessages';
import { coerceSituationDivergence } from '../../../bridge/coerceSituationDivergence';
import { buildPovTagBaseline } from '../../../utils/povTagGate';
import { buildSituationBaseline } from '../../../utils/situationBdiGate';
import { buildPolicyIdBaseline } from '../../../utils/policyRecount';
import { allPovNodes, splitForState, type HeldByPov } from '../superseded';
import { normalizeLoadedPovFile } from './loadNormalize';
import { confirmFilesInUse, reloadConflicts, reloadEdges, useDiskReloadStore, type SideState } from './diskReload'; // t/3558
import type { PovTaxonomyFile, CrossCuttingFile as SituationsFile } from '../../../types/taxonomy';

export type ConflictKind = 'edited-also-changed-upstream' | 'edited-deleted-upstream' | 'deleted-also-changed-upstream';
export interface MergeConflict { id: string; kind: ConflictKind }
export interface MergeCounts { refreshed: number; kept: number; added: number; dropped: number; keptDeleted: number }
export interface MergeResult<N> { nodes: N[]; counts: MergeCounts; conflicts: MergeConflict[] }

/** Key-order-independent JSON, so "changed upstream" means a real value change, not a re-serialization. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().map(k => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}
const sameValue = (a: unknown, b: unknown): boolean => stable(a) === stable(b);
/** t/3558: a save adds authorship stamps and testing figures (t/3574) itself, so those alone are not a change someone else made. */
function content({ _edit_meta, _edit_history, graph_attributes, ...rest }: Record<string, unknown>): unknown {
  const { testing_figures, ...attributes } = (graph_attributes ?? {}) as Record<string, unknown>;
  return { ...rest, graph_attributes: attributes };
}
const sameContent = (a: object, b: object): boolean => sameValue(content(a as Record<string, unknown>), content(b as Record<string, unknown>));

/** Merge one file's nodes per the table above. Pure apart from reading the baseline registry. */
export function mergeNodes<N extends { id: string }>(local: readonly N[], fresh: readonly N[]): MergeResult<N> {
  const counts: MergeCounts = { refreshed: 0, kept: 0, added: 0, dropped: 0, keptDeleted: 0 };
  const conflicts: MergeConflict[] = [];
  const localById = new Map(local.map(n => [n.id, n]));
  const freshIds = new Set(fresh.map(n => n.id));
  const result: N[] = [];

  for (const f of fresh) {
    const l = localById.get(f.id);
    const base = baselineNodeFor(f.id);
    const changedUpstream = base !== undefined && !sameContent(f, base);
    if (l) {
      if (isBaselineNode(l)) { result.push(f); counts.refreshed++; continue; }
      result.push(l); counts.kept++;
      if (changedUpstream && !sameContent(f, l)) conflicts.push({ id: f.id, kind: 'edited-also-changed-upstream' });
    } else if (base !== undefined) {
      counts.keptDeleted++; // the user deleted it: stays deleted
      if (changedUpstream) conflicts.push({ id: f.id, kind: 'deleted-also-changed-upstream' });
    } else {
      result.push(f); counts.added++;
    }
  }

  // Local nodes upstream doesn't have: drop the untouched ones (deleted upstream), keep the rest in place.
  const inResult = new Set(result.map(n => n.id));
  let prevId: string | null = null;
  for (const l of local) {
    if (!freshIds.has(l.id)) {
      if (isBaselineNode(l)) { counts.dropped++; continue; }
      if (baselineNodeFor(l.id) !== undefined) conflicts.push({ id: l.id, kind: 'edited-deleted-upstream' });
      const at = prevId === null ? 0 : result.findIndex(n => n.id === prevId) + 1;
      result.splice(at, 0, l);
      inResult.add(l.id);
      counts.kept++;
    }
    if (inResult.has(l.id)) prevId = l.id;
  }
  return { nodes: result, counts, conflicts };
}

const CONFLICT_TEXT: Record<ConflictKind, string> = {
  'edited-also-changed-upstream': 'you edited it and it also changed upstream; your edit was kept',
  'edited-deleted-upstream': 'you edited it and it was deleted upstream; your edit was kept',
  'deleted-also-changed-upstream': 'you deleted it and it also changed upstream; your delete was kept',
};

/** The user-visible note for conflicts, or null when there are none. */
export function conflictNote(conflicts: readonly MergeConflict[]): string | null {
  if (conflicts.length === 0) return null;
  const lines = conflicts.slice(0, 5).map(c => `${c.id}: ${CONFLICT_TEXT[c.kind]}`);
  const more = conflicts.length > 5 ? `\n…and ${conflicts.length - 5} more.` : '';
  return `Reloaded from the updated branch. ${conflicts.length} node${conflicts.length === 1 ? '' : 's'} changed on both sides:\n${lines.join('\n')}${more}`;
}

export interface ReloadReport {
  ok: boolean;
  /** For the caller to show: the conflict note, a read-failure message, or null when there's nothing to say. */
  message: string | null;
  counts: MergeCounts;
  conflicts: MergeConflict[];
  /** t/3558: why a read failed, without the sentence around it. */
  error?: string;
  /** t/3558: labels of what changed both here and on disk. */
  names: string[];
}

/** The person's own label for each conflicting item, else the one on disk, else its id. */
function namesOf(conflicts: readonly MergeConflict[], lists: readonly (readonly { id: string }[])[]): string[] {
  const labels = new Map<string, string>();
  for (const node of lists.flat() as { id: string; label?: string }[]) if (node.label) labels.set(node.id, node.label);
  return conflicts.map(c => labels.get(c.id) ?? c.id);
}

const addCounts = (a: MergeCounts, b: MergeCounts): MergeCounts => ({
  refreshed: a.refreshed + b.refreshed, kept: a.kept + b.kept, added: a.added + b.added,
  dropped: a.dropped + b.dropped, keptDeleted: a.keptDeleted + b.keptDeleted,
});
export const ZERO_COUNTS: MergeCounts = Object.freeze({ refreshed: 0, kept: 0, added: 0, dropped: 0, keptDeleted: 0 }) as MergeCounts;

/** Merge every given (local, fresh) file pair; re-mark the fresh files as the new baseline; record one event. */
export function mergeFiles<F extends { nodes: { id: string }[] }>(
  pairs: readonly { key: string; local: readonly { id: string }[]; fresh: F }[],
): { merged: Map<string, F>; report: ReloadReport } {
  const merged = new Map<string, F>();
  let counts = ZERO_COUNTS;
  const conflicts: MergeConflict[] = [];
  for (const { key, local, fresh } of pairs) {
    const r = mergeNodes(local, fresh.nodes);
    merged.set(key, { ...fresh, nodes: r.nodes });
    counts = addCounts(counts, r.counts);
    conflicts.push(...r.conflicts);
  }
  // The fresh files are what the server now holds: they're the baseline for the next stale check and merge.
  // Kept local edits are different objects, so they stay "edited".
  markFilesAsBaseline(pairs.map(p => p.fresh));
  for (const c of conflicts) {
    getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'warn', message: `reloadKeepingEdits: ${c.kind}`, data: { nodeId: c.id, kind: c.kind } });
  }
  getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'info', message: 'reloadKeepingEdits.done', data: { ...counts, conflicts: conflicts.length, files: pairs.map(p => p.key) } });
  const names = namesOf(conflicts, [...pairs.map(p => p.fresh.nodes), ...pairs.map(p => p.local)]); // later lists win: local
  return { merged, report: { ok: true, message: conflictNote(conflicts), counts, conflicts, names } };
}

// ── The store action (wired in taxonomyDataSlice as `reloadKeepingEdits`) ──

/** The slice of store state this action reads and writes. */
export interface ReloadState extends SideState {
  readonly campKeys: readonly string[];
  situations: SituationsFile | null;
  supersededNodes: HeldByPov;
}

/** The files a reload reads, in order: the document topic's camps (by camp key), then situations. Read at call time (t/1970 S2a). */
function reloadFiles(state: ReloadState): { camps: readonly { key: string }[]; files: string[] } {
  const camps = requireCampFields(state, documentTopic()); // before the bridge call: a camp outside the initialized store throws before anything is read
  return { camps, files: [...camps.map(c => c.key), 'situations'] }; // the bridge's argument is the camp KEY: the desktop resolves it through its key-to-file map (main/fileIO.ts readTaxonomyFileFor); the server today reads <taxonomy dir>/<pov>.json, i.e. treats it as the file stem (server/storage/fileIO.ts resolveTaxonomyFilePath), so the two agree only while key equals stem (ServerStorage's side: t/2172#10).
}

/**
 * Re-read the taxonomy files and merge them into the store, keeping every unsaved edit; `dirty` is left as it is.
 * The camp and situations files are all read before any of them changes state, and the save's version cells move only
 * if every one succeeded (loadTaxonomyFilesForEdit). Loaded edges and conflicts are re-read too (t/3558), each on its
 * own: what was read is applied, and any failure makes the report not ok.
 */
export async function runReloadKeepingEdits<S extends ReloadState>(
  get: () => S, set: (patch: Partial<S>) => void,
): Promise<ReloadReport> {
  const setSide = set as unknown as Parameters<typeof reloadEdges>[1];
  const sides = [await reloadEdges(get, setSide, id => nodeLabel(get(), id)), await reloadConflicts(get, setSide)];
  const report = await reloadNodeFiles(get, set);
  const error = [report.error, ...sides.map(s => s.error)].filter(Boolean).join(' ');
  return { ...report, ok: report.ok && !error, ...(error ? { error } : {}), names: [...report.names, ...sides.flatMap(s => s.names)] };
}

/**
 * t/3707 (Design): a reload the person didn't ask to lose work by. Merge instead of replacing, and say in the save bar what
 * changed on both sides or could not be read, or that the edits are still unsaved. The policy registry is re-read too: a
 * data update can change it. `reload` runs in the caller's turn.
 */
export async function reloadWithNotice<S>(reload: () => Promise<ReloadReport>, set: (patch: Partial<S>) => void): Promise<void> {
  const report = await reload();
  try {
    const registry = await api.loadPolicyRegistry() as { policies: unknown[] } | null;
    set({ embeddingCache: new Map(), loadError: null, ...(registry ? { policyRegistry: registry.policies } : {}) } as unknown as Partial<S>);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'reload: the policy registry could not be re-read (WARN: keeping the loaded one)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
  useDiskReloadStore.setState({ notice: { error: report.ok ? null : report.error ?? '', names: report.names } }); // Design: always, or the button looks dead
}

/**
 * t/3707: a file typed into while it was still loading in the background. `dirty` was reset when the load began, so a
 * dirty key here means an edit made since: merge it over what was read, so the load doesn't replace it.
 */
export function keepEditsMadeWhileLoading<F extends { nodes: { id: string }[] }>(
  state: ReloadState & { readonly dirty: ReadonlySet<string> }, key: string, fresh: F,
): F {
  if (!state.dirty.has(key)) return fresh;
  const local = key === 'situations' ? state.situations?.nodes ?? [] : allPovNodes(state, key);
  if (local.length === 0) return fresh;
  const { nodes, conflicts } = mergeNodes(local as readonly { id: string }[], fresh.nodes);
  if (conflicts.length > 0) {
    const names = namesOf(conflicts, [fresh.nodes, local as readonly { id: string }[]]);
    useDiskReloadStore.setState(s => ({ notice: { error: s.notice?.error ?? null, names: [...s.notice?.names ?? [], ...names] } }));
  }
  return { ...fresh, nodes };
}

function nodeLabel(state: ReloadState, id: string): string {
  const nodes = [...state.campKeys.flatMap(key => allPovNodes(state, key)), ...(state.situations?.nodes ?? [])] as { id: string; label?: string }[];
  return nodes.find(n => n.id === id)?.label ?? id;
}

/** The camp files and situations: all or nothing. */
async function reloadNodeFiles<S extends ReloadState>(
  get: () => S, set: (patch: Partial<S>) => void,
): Promise<ReloadReport> {
  const { camps, files: FILES } = reloadFiles(get());
  let raw: unknown[];
  try {
    raw = await api.loadTaxonomyFilesForEdit(FILES);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'reloadKeepingEdits: reading the branch failed; nothing changed',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return { ok: false, message: `Couldn't reload from the updated branch: ${mapErrorToUserMessage(err)}`, error: mapErrorToUserMessage(err), counts: ZERO_COUNTS, conflicts: [], names: [] };
  }
  const missing = FILES.filter((_, i) => !Array.isArray((raw[i] as { nodes?: unknown } | null)?.nodes));
  if (missing.length > 0) {
    // A file with no nodes array would read as "everything deleted upstream". Refuse rather than drop the user's view.
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'reloadKeepingEdits: a file came back without nodes; nothing changed', data: { missing } });
    return { ok: false, message: `Couldn't reload from the updated branch: ${missing.join(', ')} came back empty.`, error: `${missing.join(', ')} came back empty.`, counts: ZERO_COUNTS, conflicts: [], names: [] };
  }

  const freshCamps = camps.map((camp, i) => ({ key: camp.key, file: normalizeLoadedPovFile(raw[i] as PovTaxonomyFile, camp.key) as PovTaxonomyFile }));
  const fresh = {
    situations: coerceSituationDivergence(raw[camps.length]) as SituationsFile, // t/3002, as in loadAll
  };
  const state = get();
  const { merged, report } = mergeFiles([
    // POV files merge over the full set (superseded included, t/4355), then split again below.
    ...freshCamps.map(c => ({ key: c.key, local: allPovNodes(state, c.key), fresh: c.file as { nodes: { id: string }[] } })),
    { key: 'situations', local: state.situations?.nodes ?? [], fresh: fresh.situations as unknown as { nodes: { id: string }[] } },
  ]);
  const povNodes = freshCamps.flatMap(c => c.file.nodes);
  set({
    ...splitForState(state, Object.assign({}, ...freshCamps.map(c => campPatch(c.key, merged.get(c.key) as unknown as PovTaxonomyFile)))),
    situations: merged.get('situations') as unknown as SituationsFile,
    // The save gates compare against what the server now holds.
    situationsBaseline: buildSituationBaseline(fresh.situations.nodes),
    povTagsBaseline: buildPovTagBaseline(povNodes),
    policyIdsBaseline: buildPolicyIdBaseline([...povNodes, ...fresh.situations.nodes]),
    embeddingDirty: true,
  } as unknown as Partial<S>);
  await confirmFilesInUse(FILES); // t/3558: only now does the page hold what was read
  return report;
}
