// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { tagRegistryFor } from '../../../utils/topicTagRegistry';
import type { StateCreator } from 'zustand';
import type { TaxonomyStore, ToolbarPanel } from '../types';
import type {
  PovTaxonomyFile,
  CrossCuttingFile as SituationsFile,
  ConflictFile,
  PovNode,
  CrossCuttingNode as SituationNode,
  Edge,
  EdgesFile,
  TabId,
  Pov,
  Category,
  ConflictInstance,
  ConflictNote,
  TextHistoryEntry,
  TextEditSource,
  Interpretation,
} from '../../../types/taxonomy';
import { interpretationText } from '../../../types/taxonomy';
import { buildPovTagBaseline, povTagMembership } from '../../../utils/povTagGate';
import { buildSituationBaseline, checkSituationBdi, type SituationBdiRefusal } from '../../../utils/situationBdiGate';
import { coerceSituationDivergence } from '../../../bridge/coerceSituationDivergence';
import { baselineAfterSave, savedPolicyNodes, allPolicyNodes } from './saveBaselines';
import { EMPTY_HELD, allNodesById, allPovNodeIds, povOfNode, refuseSupersededEdit, splitForState, withSupersededForSave, type HeldByPov } from '../superseded'; // t/4355
import { cascadeRename } from './renameCascade';
import { normalizeLoadedPovFile } from './loadNormalize'; // t/4439
import { runReloadKeepingEdits, runQuietRefresh, keepEditsMadeWhileLoading, type ReloadReport } from './reloadKeepingEdits'; import { inTurn } from './fileTurns'; // t/4439, t/3706
import { campFile, campKeysOf, campPatch, requireCampFields, storeCamps } from '../campFiles'; // t/1970 S2a: the camp accessors
import { documentTopic } from '../../../topic/documentTopic'; // t/1970 S2a: the document's topic, read at call time inside the action
import { assessValidationFailure, branchEventData, errorKeyNodeId, integrityFailureMessage, markFilesAsBaseline, readBranchContext, schemaFailureMessage, type StaleBranchHint } from './staleBranchHint'; // t/4325
import { buildPolicyIdBaseline, affectedPolicyIds, runPolicyRecount, mergePolicyCounts, type PolicyRecountNotice } from '../../../utils/policyRecount';
import {
  povTaxonomyFileSchemaFor,
  situationsFileSchemaFor,
  conflictFileSchema,
  extractPovErrors,
  extractConflictErrors,
  ValidationErrors,
} from '../../../utils/validation';
import {
  nextIdeaId,
  IDEA_NOT_ADDED,
  IDEA_NOT_MOVED,
  IDEA_NOT_CHANGED,
  generateCrossCuttingId as generateSituationId,
  generateConflictId,
  todayISO,
} from '../../../utils/idGenerator';
import { mapErrorToUserMessage } from '../../../utils/errorMessages';
import { nodeTypeFromId, nodePovFromIdIn } from '@lib/debate/nodeIdUtils';
import { validateTaxonomy } from '@lib/debate/validators';
import type { ValidationResult, ValidationIssue } from '@lib/debate/validators';
import { validatePovNodeIdIn } from '@lib/debate/validateNodeId';
import { assertCampKeys } from '../campKeySetup';
import type { AggregatedCrux as LibAggregatedCrux, CruxSource } from '@lib/debate/types/synthesis';
import { api } from '@bridge';
import { noteDescriptionChanged, writePlainDescriptionsAfterSave } from '../../../utils/plainDescriptionQueue'; // t/3561
import { saveFailureRecord, saveErrorText } from './saveFailure';
import { compareEditedScopes, followTestingFigures, type FiguresSet } from './testingFiguresAfterEdit'; import { clearDiskNotice, confirmFilesInUse, noteSaveFailure, rememberConflicts, rememberEdges, reloadEdges, saveConflictRemembering, saveEdgesRemembering } from './diskReload'; // t/3558
import { loadLineageCategoriesData } from '../../../data/lineageCategories';
import { loadLineageInfoData } from '../../../data/lineageLookup';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { trackNodeMutation } from '../../../lib/analyticsEmitter';
import { keptPolicy, policyIdResolver } from '../../../utils/policyRegistry';

/**
 * t/3376: re-read the on-disk POV file immediately before a whole-file save and reattach any
 * `logical_form` that's present on disk but missing in memory — the fix for the t/3375 root bug
 * (a load-time strip via `stripInvalidLogicalForm`, t/3250, mutates the SAME object living in
 * store state; a later whole-file save then persists that in-memory deletion back to disk).
 *
 * LOAD-BEARING ASSUMPTION: nothing in the renderer edits `logical_form` today (t/3378 confirmed
 * the field is unconsumed by any UI) — reattaching an on-disk value is therefore always correct,
 * never a silent revert of a real user edit. If an edit path is ever added, this reattach-on-save
 * must be replaced by an explicit tombstone (e.g. a `logical_form: null` meaning "intentionally
 * cleared") so a genuine deletion isn't reverted by this safety net.
 *
 * GENERALIZATION SEAM: this is the one choke point all whole-file POV saves pass through — any
 * future strip-at-load field should reattach HERE, not by loosening the strip itself.
 *
 * TOCTOU RESIDUAL: protection is only as strong as this re-read. It reads on-disk state
 * immediately before write but does not lock against a concurrent writer landing between the
 * read and the write — whole-file save semantics (last-writer-wins) are otherwise unchanged.
 */
async function reattachStrippedLogicalForms(
  pov: string,
  file: PovTaxonomyFile,
): Promise<PovTaxonomyFile> {
  let onDisk: PovTaxonomyFile | null;
  try {
    onDisk = await api.loadTaxonomyFile(pov, { fresh: true }) as PovTaxonomyFile | null; // t/2020: the pre-save re-read must see the file now, never a cached copy
  } catch (err) {
    // Fail-open-but-loud: a re-read failure must not abort the user's save (the whole-file
    // write itself is unaffected — only the reattach safety net is skipped for this save).
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'taxonomy-store', level: 'warn',
      message: `logical_form reattach-on-save: re-read of ${pov} failed — skipping reattach for this save (t/3376)`,
      data: { pov },
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return file;
  }
  if (!onDisk?.nodes?.length) {
    // Fallback-path logging (docs/error-handling.md): a null/empty re-read is also silent
    // fail-open without this — e.g. the web build's ADR-001 graceful-empty on a fetch miss.
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'taxonomy-store', level: 'warn',
      message: `logical_form reattach-on-save: re-read of ${pov} returned null/empty — skipping reattach for this save (t/3376)`,
      data: { pov },
    });
    return file;
  }
  const onDiskById = new Map(onDisk.nodes.map((n) => [(n as unknown as Record<string, unknown>).id, n]));
  let reattachedCount = 0;
  const nodes = file.nodes.map((node) => {
    const rec = node as unknown as Record<string, unknown>;
    if (rec.logical_form !== undefined) return node;
    const diskRec = onDiskById.get(rec.id) as unknown as Record<string, unknown> | undefined;
    if (diskRec?.logical_form === undefined) return node;
    reattachedCount++;
    return { ...node, logical_form: diskRec.logical_form } as PovNode;
  });
  if (reattachedCount === 0) return file;
  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'taxonomy-store',
    level: 'warn',
    message: `Reattached ${reattachedCount} logical_form frame(s) stripped in memory before save (t/3376)`,
    data: { pov, reattachedCount },
  });
  return { ...file, nodes };
}

/** A POV node referencing a policy via its own graph_attributes.policy_actions[] entry (t/3401) —
 *  "framing" is a per-node field (how THAT node frames the policy), not on the registry entry. */
export interface PolicyReferencingNode {
  id: string;
  label: string;
  pov: Pov;
  action?: string;
  framing?: string;
}

export type PinnedData =
  | { type: 'pov'; pov: Pov; node: PovNode }
  | { type: 'situations'; node: SituationNode }
  | { type: 'conflict'; conflict: ConflictFile }
  | { type: 'policy'; policy: PolicyRegistryEntry; referencingNodes: PolicyReferencingNode[] };

export interface PolicyRegistryEntry {
  id: string;
  action: string;
  description?: string;
  source_povs: string[];
  member_count: number;
  /** 'merged' | 'superseded' | 'archived' are not listed (t/3255). Absent = active. */
  status?: string;
  /** The policy a merged one now means. */
  merged_into?: string;
}

// `CruxSource` and the shared `AggregatedCrux` shape are owned by lib/debate
// (types/synthesis.ts). Re-export CruxSource and EXTEND the lib AggregatedCrux with the
// TE-UI-only fields rather than dual-maintaining a full copy — so shared fields like the
// t/1676 `resolution_summary.undecided?` don't require parity patches here (t/1817).
export type { CruxSource };

export interface CruxExternalEvidence {
  url: string;
  note?: string;
  added_by: string;
  added_at: string;
}

/**
 * Aggregated crux as consumed by the TE renderer: the shared lib shape
 * (id/statement/type/sources/linked_node_ids/frequency/resolution_summary — including the
 * t/1676 `undecided?` field) plus TE-UI-only additions that are not part of debate synthesis.
 */
export interface AggregatedCrux extends LibAggregatedCrux {
  /** TE-UI only: human-readable question phrasing shown in NodeDetail (renderer concern). */
  question_form?: string;
  /** TE-UI only: user-curated external evidence links shown in CruxesTab (renderer concern). */
  external_evidence?: CruxExternalEvidence[];
}

// ── Slice interface ──

/** Write-API patch for a situation (t/3888). The store holds `RawInterpretation` (flat legacy
 *  nodes exist on disk), but the editor may only WRITE the strict BDI shape, so a string
 *  interpretation is a compile error here. Interpretations merge per POV. */
export type SituationNodeUpdate = Omit<Partial<SituationNode>, 'interpretations'> & {
  interpretations?: Partial<Record<keyof SituationNode['interpretations'], Interpretation>>;
};

/** A blank per-POV interpretation in the required BDI shape (t/3888). */
const emptyBdi = (): Interpretation => ({ belief: '', desire: '', intention: '', summary: '' });

// t/3888 save-gate helpers. Kept at module scope so save() doesn't grow past its
// complexity-budget baseline; the rule itself lives in lib (findSituationBdiViolations).
const NO_BDI_REFUSAL: SituationBdiRefusal = { errors: {}, message: '' };

function situationBdiOutcome(nodes: SituationNode[], baseline: Record<string, string>, campKeys: readonly string[]): SituationBdiRefusal {
  return checkSituationBdi(nodes, baseline, campKeys) ?? NO_BDI_REFUSAL;
}

/** What a cross-POV move did to the node's POV tags (t/3972), shown on the moved node. */
export interface PovMoveReport {
  fromId: string;
  toId: string;
  sourcePov: Pov;
  targetPov: Pov;
  strippedTags: string[];
}

/**
 * POV tags are POV-scoped (t/3955 spec §2.1), so a tag carried into another POV is always invalid.
 * Strip them on a cross-POV move and say so (t/3972; CL decision 3, TL t/3955#4 condition 3): the
 * WARN is the Fallback-Path Logging record, and the returned list feeds the visible move report.
 * A bare string is the PowerShell one-element unroll; it is reported as one tag, not dropped silently.
 */
function stripPovTagsForMove(node: PovNode, toId: string, sourcePov: Pov, targetPov: Pov): { node: PovNode; strippedTags: string[] } {
  const { pov_tags: carried, ...rest } = node;
  const strippedTags = Array.isArray(carried) ? carried.map(String) : carried == null ? [] : [String(carried)];
  if (strippedTags.length > 0) {
    getGlobalRecorder()?.record({
      type: 'state.change', component: 'taxonomy-store', level: 'warn',
      message: 'Cross-POV move stripped POV tags (they do not apply in the target POV)',
      data: { from_id: node.id, to_id: toId, source_pov: sourcePov, target_pov: targetPov, stripped_tags: strippedTags },
    });
  }
  return { node: rest as PovNode, strippedTags };
}

export interface TaxonomyDataSlice {
  /** The bound topic's camp keys, set once by the entry point after topic binding (t/2674). */
  readonly campKeys: readonly string[]; setCampKeys: (campKeys: readonly string[]) => void;
  situations: SituationsFile | null;
  /** t/3888: interpretations as last loaded/saved (id → key), so the save gate checks only
   *  situations whose interpretations changed. See utils/situationBdiGate.ts. */
  situationsBaseline: Record<string, string>;
  /** t/3973: pov_tags as last loaded/saved (node id → fingerprint); gates registry membership per node. */
  povTagsBaseline: Record<string, string>;
  /** t/4355: superseded POV nodes held out of `<pov>.nodes` (with their file positions); see ../superseded.ts. */
  supersededNodes: HeldByPov;
  /** t/4034: each node's policy ids as last loaded/saved; decides which registry counts a save recounts. */
  policyIdsBaseline: Record<string, string>;
  policyRegistry: PolicyRegistryEntry[] | null;
  conflicts: ConflictFile[];
  aggregatedCruxes: AggregatedCrux[] | null;

  activeTab: TabId;
  selectedNodeId: string | null;
  dirty: Set<string>;
  validationErrors: ValidationErrors;
  saveError: string | null;
  /** t/4325: set when the last save failed on untouched nodes while the session branch is behind main. */
  staleBranchHint: StaleBranchHint | null;
  loadError: string | null;
  // t/2064: the post-save embedding refresh degraded (non-empty staleNodeIds, or the call
  // rejected). Surfaced as a coarse non-blocking banner — NOT a saveError, since the durable
  // file-save itself succeeded; only similarity/related-node results may be temporarily stale.
  embeddingsStale: boolean;
  staleEmbeddingNodeIds: string[];
  /** t/3984: untouched nodes the last successful save carried with POV tags no longer in the registry. */
  orphanedTagNodeIds: string[];
  /** t/4034: the post-save registry recount could not update these policies' counts. */
  policyRecountNotice: PolicyRecountNotice | null;
  integrityIssues: ValidationIssue[];
  fixIntegrityErrors: () => void;
  loading: boolean;
  backgroundLoading: boolean;
  loadingProgress: { completed: string[]; total: number };

  pinnedStack: PinnedData[];
  pinAtDepth: (depth: number, data: PinnedData) => void;
  closePinnedFromDepth: (depth: number) => void;

  setActiveTab: (tab: TabId) => void;
  setSelectedNodeId: (id: string | null) => void;
  navigateToNode: (tab: TabId, id: string) => void;
  /** Reverse of navigateToNode: switch to the Conflicts view and select a conflict by its claim_id. */
  navigateToConflict: (claimId: string) => void;

  /** `quiet` (t/1374): a forced re-read while data is already shown does not raise `loading`, so App does not swap the whole
   *  tree for the loading screen (which unmounted the Reflections panel after every Accept). */
  loadAll: (force?: boolean, options?: { quiet?: boolean }) => Promise<void>;
  save: () => Promise<void>;
  dismissSaveError: () => void;
  /** t/4439: re-read the branch and merge, keeping every unsaved edit (for the save-bar Resync). Never throws. */
  reloadKeepingEdits: () => Promise<ReloadReport>;
  dismissEmbeddingsStale: () => void;
  dismissOrphanedTagNotice: () => void;
  dismissPolicyRecountNotice: () => void;

  updatePovNode: (pov: Pov, nodeId: string, updates: Partial<PovNode>, editSource?: NodeEditSource) => void;
  createPovNode: (pov: Pov, category: Category) => string;
  deletePovNode: (pov: Pov, nodeId: string) => void;
  movePovNodeCategory: (pov: Pov, nodeId: string, newCategory: Category) => string | null;
  movePovNode: (sourcePov: Pov, nodeId: string, targetPov: Pov, targetCategory: Category) => void;
  /** t/3972: the last cross-POV move's tag report; NodeDetail shows it on the moved node. */
  lastPovMoveReport: PovMoveReport | null;
  clearPovMoveReport: () => void;

  updateSituationNode: (nodeId: string, updates: SituationNodeUpdate) => void;
  createSituationNode: () => string;
  deleteSituationNode: (nodeId: string) => void;

  updateConflict: (claimId: string, updates: Partial<ConflictFile>) => void;
  createConflict: (claimLabel: string) => string;
  deleteConflict: (claimId: string) => void;
  addConflictInstance: (claimId: string, instance: ConflictInstance) => void;
  removeConflictInstance: (claimId: string, index: number) => void;
  updateConflictInstance: (claimId: string, index: number, updates: Partial<ConflictInstance>) => void;
  addConflictNote: (claimId: string, note: ConflictNote) => void;
  removeConflictNote: (claimId: string, index: number) => void;
  updateConflictNote: (claimId: string, index: number, updates: Partial<ConflictNote>) => void;

  getAllNodeIds: () => string[];
  getAllConflictIds: () => string[];
  getLabelForId: (id: string) => string;
  getDescriptionForId: (id: string) => string;
  lookupPinnedData: (id: string) => PinnedData | null;

  edgesFile: EdgesFile | null;
  edgesLoading: boolean;
  relatedNodeId: string | null;
  selectedEdge: Edge | null;
  loadEdges: () => Promise<void>;
  showRelatedEdges: (nodeId: string | null) => void;
  selectEdge: (edge: Edge | null) => void;

  toolbarPanel: ToolbarPanel;
  setToolbarPanel: (panel: ToolbarPanel) => void;
  pendingLineageValue: string | null;
  navigateToLineage: (value: string) => void;
  pendingSearchRelatedId: string | null;
  navigateToSearchRelated: (nodeId: string) => void;
  previousView: { panel: ToolbarPanel; nodeId: string | null } | null;
  navigateBack: () => void;

  cruxDetailId: string | null;
  showCruxDetail: (id: string | null) => void;
}

// ── Module-level helpers (extracted to keep slice methods below CC 10) ──

// --- fixIntegrityErrors helpers ---

function isEdgeDanglingIssue(issue: ValidationIssue): boolean {
  return issue.code === 'EDGE_DANGLING_SOURCE' || issue.code === 'EDGE_DANGLING_TARGET';
}

function handleDanglingChild(
  node: PovNode, issue: ValidationIssue, entityPov: string | null,
  validNodeIds: Set<string>, dirtyPovs: Set<string>,
): void {
  const match = issue.message.match(/Child '([^']+)'/);
  if (match) {
    node.children = node.children.filter(id => validNodeIds.has(id));
    if (entityPov) dirtyPovs.add(entityPov);
  }
}

function handleDanglingParent(node: PovNode, entityPov: string | null, dirtyPovs: Set<string>): void {
  node.parent_id = null;
  if (entityPov) dirtyPovs.add(entityPov);
}

function handleDanglingSituationRef(
  node: PovNode, entityPov: string | null, sitIds: Set<string>, dirtyPovs: Set<string>,
): void {
  node.situation_refs = node.situation_refs.filter(id => sitIds.has(id));
  if (entityPov) dirtyPovs.add(entityPov);
}

type NodeFixHandler = (node: PovNode, issue: ValidationIssue, entityPov: string | null, validNodeIds: Set<string>, sitIds: Set<string>, dirtyPovs: Set<string>) => void;
const NODE_FIX_HANDLERS: Record<string, NodeFixHandler> = {
  DANGLING_CHILD: (node, issue, entityPov, validNodeIds, _sitIds, dirtyPovs) => handleDanglingChild(node, issue, entityPov, validNodeIds, dirtyPovs),
  DANGLING_PARENT: (node, _issue, entityPov, _validNodeIds, _sitIds, dirtyPovs) => handleDanglingParent(node, entityPov, dirtyPovs),
  DANGLING_SITUATION_REF: (node, _issue, entityPov, _validNodeIds, sitIds, dirtyPovs) => handleDanglingSituationRef(node, entityPov, sitIds, dirtyPovs),
};

function applyNodeFixes(
  issues: ValidationIssue[],
  povFiles: Record<string, PovTaxonomyFile | null>,
  validNodeIds: Set<string>,
  sitIds: Set<string>,
): Set<string> {
  const dirtyPovs = new Set<string>();
  for (const issue of issues) {
    if (isEdgeDanglingIssue(issue)) continue;
    const entityPov = nodePovFromIdIn(documentTopic(), issue.entityId); // t/3508: the open topic's camps
    const file = entityPov ? povFiles[entityPov] : null;
    if (!file) continue;
    const node = file.nodes.find(n => n.id === issue.entityId);
    if (!node) continue;
    NODE_FIX_HANDLERS[issue.code]?.(node, issue, entityPov, validNodeIds, sitIds, dirtyPovs);
  }
  return dirtyPovs;
}

function repairDanglingEdges(
  edgesFile: EdgesFile,
  validNodeIds: Set<string>,
): { repairedEdgesFile: EdgesFile; removedEdges: number } {
  const kept = edgesFile.edges.filter(e => validNodeIds.has(e.source) && validNodeIds.has(e.target));
  const removedEdges = edgesFile.edges.length - kept.length;
  const repairedEdgesFile = removedEdges > 0 ? { ...edgesFile, edges: kept } : edgesFile;
  return { repairedEdgesFile, removedEdges };
}

/** The ids fixIntegrityErrors treats as valid: every POV node (superseded included) plus every situation node, and the situation ids alone. */
function collectValidNodeIds(state: TaxonomyDataSlice): { validNodeIds: Set<string>; sitIds: Set<string> } {
  const validNodeIds = allPovNodeIds(state);
  const sitIds = new Set(state.situations?.nodes.map(n => n.id) ?? []);
  for (const id of sitIds) validNodeIds.add(id);
  return { validNodeIds, sitIds };
}

// --- save helpers ---
type SaveState = TaxonomyDataSlice;

function validatePovKey(
  key: string, state: SaveState, errors: ValidationErrors, orphanedTagNodeIds: string[],
): void {
  const file = campFile(state, key);
  if (!file) return;
  const result = povTaxonomyFileSchemaFor(documentTopic()).safeParse(file);
  if (!result.success) Object.assign(errors, extractPovErrors(result.error, file.nodes));
  const membership = povTagMembership(file.nodes, state.povTagsBaseline, tagRegistryFor(documentTopic())); // t/3509
  Object.assign(errors, membership.errors);
  orphanedTagNodeIds.push(...membership.orphanedNodeIds);
}

function validateSituationsKey(state: SaveState, errors: ValidationErrors): SituationBdiRefusal {
  const file = state.situations;
  if (!file) return NO_BDI_REFUSAL;
  const result = situationsFileSchemaFor(documentTopic()).safeParse(file);
  if (!result.success) Object.assign(errors, extractPovErrors(result.error, file.nodes));
  const bdi = situationBdiOutcome(file.nodes, state.situationsBaseline, campKeysOf(state));
  Object.assign(errors, bdi.errors);
  return bdi;
}

function validateConflictKey(key: string, state: SaveState, errors: ValidationErrors): void {
  const conflict = state.conflicts.find(c => c.claim_id === key);
  if (!conflict) return;
  const result = conflictFileSchema.safeParse(conflict);
  if (!result.success) Object.assign(errors, extractConflictErrors(result.error, key));
}

function validateDirtyFiles(
  dirtyKeys: Set<string>,
  state: SaveState,
): { errors: ValidationErrors; bdi: SituationBdiRefusal; orphanedTagNodeIds: string[] } {
  const errors: ValidationErrors = {};
  const orphanedTagNodeIds: string[] = [];
  let bdi = NO_BDI_REFUSAL;
  for (const key of dirtyKeys) {
    if (campKeysOf(state).includes(key)) {
      validatePovKey(key, state, errors, orphanedTagNodeIds);
    } else if (key === 'situations') {
      bdi = validateSituationsKey(state, errors);
    } else if (key.startsWith('conflict-')) {
      validateConflictKey(key, state, errors);
    }
  }
  return { errors, bdi, orphanedTagNodeIds };
}

function getRequiredTaxonomyFiles(state: SaveState) {
  const povFiles = campKeysOf(state).map(k => campFile(state, k));
  const { situations } = state;
  if (povFiles.some(f => !f) || !situations) return null;
  return { povFiles: povFiles as PovTaxonomyFile[], situations };
}

function buildIntegrityErrorSummary(integrityErrors: ValidationIssue[]): string {
  const byCode = new Map<string, Map<string, number>>();
  for (const i of integrityErrors) {
    let entities = byCode.get(i.code);
    if (!entities) { entities = new Map(); byCode.set(i.code, entities); }
    entities.set(i.entityId, (entities.get(i.entityId) ?? 0) + 1);
  }
  const lines: string[] = [];
  for (const [code, entities] of byCode) {
    const ids = [...entities.entries()];
    if (ids.length <= 3) {
      lines.push(`${code}: ${ids.map(([id, n]) => n > 1 ? `${id} (×${n})` : id).join(', ')}`);
    } else {
      const shown = ids.slice(0, 2).map(([id, n]) => n > 1 ? `${id} (×${n})` : id).join(', ');
      lines.push(`${code}: ${shown} + ${ids.length - 2} more (${integrityErrors.filter(e => e.code === code).length} total)`);
    }
  }
  return lines.join('\n');
}

function appendPovSavePromise(key: string, state: SaveState, promises: Promise<void>[]): void {
  const file = campFile(state, key);
  if (!file) return;
  const povKey = key;
  promises.push(reattachStrippedLogicalForms(povKey, file).then((f) => api.saveTaxonomyFile(povKey, f)));
}

function appendSituationsSavePromise(state: SaveState, promises: Promise<void>[]): void {
  if (state.situations) promises.push(api.saveTaxonomyFile('situations', state.situations));
}

function appendConflictSavePromise(key: string, state: SaveState, promises: Promise<void>[]): void {
  const conflict = state.conflicts.find(c => c.claim_id === key);
  if (conflict) promises.push(saveConflictRemembering(key, conflict));
}

function appendEdgesSavePromise(state: SaveState, promises: Promise<void>[]): void {
  if (state.edgesFile) promises.push(saveEdgesRemembering(state.edgesFile));
}

function buildSavePromises(dirtyKeys: Set<string>, state: SaveState): Promise<void>[] {
  const promises: Promise<void>[] = [];
  for (const key of dirtyKeys) {
    if (campKeysOf(state).includes(key)) {
      appendPovSavePromise(key, state, promises);
    } else if (key === 'situations') {
      appendSituationsSavePromise(state, promises);
    } else if (key.startsWith('conflict-')) {
      appendConflictSavePromise(key, state, promises);
    } else if (key === 'edges') {
      appendEdgesSavePromise(state, promises);
    }
  }
  return promises;
}

function buildEmbeddingBatch(
  dirtyKeys: Set<string>,
  state: SaveState,
): { id: string; text: string; pov: string; exclusionText?: string }[] {
  const extractExcludesText = (text: string | undefined): string | undefined => {
    const match = (text ?? '').match(/\bExcludes:\s*([\s\S]*?)\.?\s*$/);
    return match?.[1]?.trim() || undefined;
  };
  const nodesToEmbed: { id: string; text: string; pov: string; exclusionText?: string }[] = [];
  for (const key of dirtyKeys) {
    if (campKeysOf(state).includes(key)) {
      const file = campFile(state, key);
      if (file) {
        for (const node of file.nodes) {
          nodesToEmbed.push({ id: node.id, text: node.description, pov: key, exclusionText: extractExcludesText(node.description) });
        }
      }
    } else if (key === 'situations') {
      const file = state.situations;
      if (file) {
        for (const node of file.nodes) {
          nodesToEmbed.push({
            id: node.id,
            text: node.description, // as the published vectors are built (t/3599)
            pov: 'situations',
            exclusionText: extractExcludesText(node.description),
          });
        }
      }
    }
  }
  return nodesToEmbed;
}

// --- lookupPinnedData helper ---

function findPolicyPinData(id: string, state: SaveState): PinnedData | null {
  const policy = keptPolicy(state.policyRegistry, id);
  if (!policy) return null;
  const resolve = policyIdResolver(state.policyRegistry);
  const referencingNodes: PolicyReferencingNode[] = [];
  for (const pov of campKeysOf(state)) {
    const file = campFile(state, pov);
    if (!file?.nodes) continue;
    for (const n of file.nodes) {
      const match = n.graph_attributes?.policy_actions?.find(p => !!p.policy_id && resolve(p.policy_id) === policy.id);
      if (match) referencingNodes.push({ id: n.id, label: n.label, pov: pov as Pov, action: match.action, framing: match.framing });
    }
  }
  return { type: 'policy', policy: structuredClone(policy), referencingNodes: structuredClone(referencingNodes) };
}

// ── Slice creator ──

function situationLabelForId(state: TaxonomyDataSlice, id: string): string {
  const node = state.situations?.nodes.find(n => n.id === id);
  return node?.label || '';
}

function conflictLabelForId(state: TaxonomyDataSlice, id: string): string {
  const conflict = state.conflicts.find(c => c.claim_id === id);
  return conflict?.claim_label || '';
}

function situationDescriptionForId(state: TaxonomyDataSlice, id: string): string {
  const node = state.situations?.nodes.find(n => n.id === id);
  return node?.description || '';
}

export const createTaxonomyDataSlice: StateCreator<TaxonomyStore, [], [], TaxonomyDataSlice> = (set, get) => ({
  campKeys: [],
  setCampKeys: (campKeys) => {
    const state = get(); if (state.campKeys.length === campKeys.length && state.campKeys.every((key, i) => key === campKeys[i])) return; // idempotent setup
    assertCampKeys(campKeys, documentTopic().campKeys, state); set({ campKeys: [...campKeys] });
  },
  situations: null,
  situationsBaseline: {},
  povTagsBaseline: {},
  supersededNodes: EMPTY_HELD,
  policyIdsBaseline: {},
  policyRegistry: null,
  conflicts: [],
  aggregatedCruxes: null,

  // t/4543: every launch opens on the Rosetta Stone tool, returning users too (PI decision, t/4541#1). No "last used
  // tab" persistence exists for this field, so this literal default IS the launch behavior; don't add restore logic here.
  activeTab: 'rosetta-stone',
  selectedNodeId: null,
  lastPovMoveReport: null,
  dirty: new Set(),
  validationErrors: {},
  saveError: null,
  staleBranchHint: null,
  loadError: null,
  embeddingsStale: false,
  staleEmbeddingNodeIds: [],
  orphanedTagNodeIds: [],
  policyRecountNotice: null,
  integrityIssues: [],
  loading: false,
  backgroundLoading: false,
  loadingProgress: { completed: [], total: 0 },

  pinnedStack: [],
  pinAtDepth: (depth, data) => set((state) => ({
    pinnedStack: [...state.pinnedStack.slice(0, depth), data],
  })),
  closePinnedFromDepth: (depth) => set((state) => ({
    pinnedStack: state.pinnedStack.slice(0, depth),
  })),

  setActiveTab: (tab) => {
    const prev = get().activeTab;
    set({ activeTab: tab, selectedNodeId: null, validationErrors: {} });
    getGlobalRecorder()?.record({ type: 'ui.navigate', component: 'tab-bar', level: 'info', message: 'tab.switch', data: { from: prev, to: tab } });
    api.trackEvent('view_change', tab, { from: prev });
  },
  setSelectedNodeId: (id) => {
    set({ selectedNodeId: id, validationErrors: {} });
    getGlobalRecorder()?.record({ type: 'ui.select', component: 'node-list', level: 'debug', message: 'node.select', data: { nodeId: id } });
  },
  navigateToNode: (tab, id) => {
    const prev = get().activeTab;
    set({ activeTab: tab, selectedNodeId: id, validationErrors: {} });
    getGlobalRecorder()?.record({ type: 'ui.navigate', component: 'tab-bar', level: 'info', message: 'node.navigate', data: { from: prev, to: tab, nodeId: id } });
  },
  navigateToConflict: (claimId) => {
    const prev = get().activeTab;
    // The Conflicts view selects by claim_id via the shared selectedNodeId field;
    // ConflictsTab/ConflictListItem handle showing + scrolling the selected conflict.
    set({ activeTab: 'conflicts', selectedNodeId: claimId, validationErrors: {} });
    getGlobalRecorder()?.record({ type: 'ui.navigate', component: 'tab-bar', level: 'info', message: 'conflict.navigate', data: { from: prev, to: 'conflicts', claimId } });
  },

  loadAll: async (force = false, options) => {
    const state = get();
    if (state.loading) return;
    const camps = requireCampFields(state, documentTopic()); // t/2674: the initialized store's camps, checked before any bridge call
    const first = camps[0], firstLoaded = campFile(state, first.key);
    if (!force && firstLoaded) return;
    if (options?.quiet && firstLoaded) return inTurn(() => runQuietRefresh(get, set)); // t/3706: merges, so unsaved edits stay
    await inTurn(async () => {
    const steps = [...camps.map(c => c.label), 'Situations', 'Policy Registry'];
    set({ loading: true, backgroundLoading: false, loadError: null, loadingProgress: { completed: [], total: steps.length } });

    const track = makeLoadTracker(set);

    try {
      // t/4187: an editor load sets the bridge's version cell so save() can carry If-Match. The pre-save re-read in
      // reattachStrippedLogicalForms must stay on plain loadTaxonomyFile (never touch the cell) or it would always pass.
      const firstRaw = await track(steps[0], api.loadTaxonomyFileForEdit(first.key));
      const firstFile = normalizeLoadedPovFile(firstRaw as PovTaxonomyFile, first.key) as PovTaxonomyFile;
      applyFirstFileLoaded(set, get, first.key, firstFile); void confirmFilesInUse([first.key]); // t/3558

      const rest = camps.slice(1);
      const loaded = await Promise.all([
        ...rest.map((camp, i) => track(steps[i + 1], api.loadTaxonomyFileForEdit(camp.key))),
        track(steps[camps.length], api.loadTaxonomyFileForEdit('situations')),
        track(steps[camps.length + 1], api.loadPolicyRegistry()),
      ]);
      startDeferredLoads(set);
      applyRemainingLoaded(set, get, rest.map((camp, i) => ({ key: camp.key, file: loaded[i] as PovTaxonomyFile })), loaded[rest.length], loaded[rest.length + 1]); void confirmFilesInUse([...rest.map(c => c.key), 'situations']); void inTurn(() => reloadEdges(get, set)); // t/3558, t/3706
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'Failed to load taxonomy data', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      const msg = mapErrorToUserMessage(err);
      set({ loading: false, backgroundLoading: false, saveError: msg, loadError: msg });
    }
    });
  },

  dismissSaveError: () => set({ saveError: null, staleBranchHint: null, integrityIssues: [] }),
  reloadKeepingEdits: () => inTurn(() => runReloadKeepingEdits(get, set)),
  dismissEmbeddingsStale: () => set({ embeddingsStale: false, staleEmbeddingNodeIds: [] }),
  dismissOrphanedTagNotice: () => set({ orphanedTagNodeIds: [] }),
  dismissPolicyRecountNotice: () => set({ policyRecountNotice: null }),

  fixIntegrityErrors: () => {
    const state = get();
    const issues = state.integrityIssues.filter(i => i.severity === 'error');
    if (issues.length === 0) return;

    // Valid edge endpoints / reference targets = all POV nodes + all situation nodes
    // (mirrors checkReferentialIntegrity's allIds set in validators.ts). t/4355: superseded nodes still
    // exist, so an edge or reference to one is not dangling and must not be removed.
    const { validNodeIds, sitIds } = collectValidNodeIds(state);

    const povFiles = Object.fromEntries(campKeysOf(state).map(k => [k, campFile(state, k)]));
    const dirtyPovs = applyNodeFixes(issues, povFiles, validNodeIds, sitIds);

    const hasEdgeIssues = issues.some(i => isEdgeDanglingIssue(i));
    let removedEdges = 0;
    let repairedEdgesFile = state.edgesFile;
    if (hasEdgeIssues && state.edgesFile) {
      const r = repairDanglingEdges(state.edgesFile, validNodeIds);
      removedEdges = r.removedEdges;
      repairedEdgesFile = r.repairedEdgesFile;
    }

    if (dirtyPovs.size > 0 || removedEdges > 0) {
      const dirty = new Set(state.dirty);
      for (const p of dirtyPovs) dirty.add(p);
      if (removedEdges > 0) dirty.add('edges');
      getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'info', message: 'integrity.auto-fix', data: { fixed: issues.length, removed_edges: removedEdges, dirty: [...dirty] } });
      set({ dirty, edgesFile: repairedEdgesFile, saveError: null, integrityIssues: [], embeddingDirty: true });
    }
  },

  save: () => inTurn(async () => { // t/3706
    const comparing = compareEditedScopes(get(), set as unknown as FiguresSet); if (comparing) await comparing; /* t/3573: before the snapshot */ const state = withSupersededForSave(get()) as TaxonomyDataSlice; // t/4355: validate and write each POV file whole, superseded nodes in place
    const dirtyKeys = state.dirty;
    const saveStart = performance.now();

    getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'info', message: 'save.called', data: { dirty: [...dirtyKeys] } });
    if (dirtyKeys.size === 0) return;

    // t/3984, t/3888: validate all dirty files; collect orphaned tag node ids and BDI refusal
    const { errors, bdi, orphanedTagNodeIds } = validateDirtyFiles(dirtyKeys, state);

    if (Object.keys(errors).length > 0) {
      await failSchemaValidation(set, state, errors, bdi, saveStart);
      return;
    }

    if (await failIntegrityValidation(set, state, errors, saveStart)) return;

    set({ saveError: null, staleBranchHint: null, validationErrors: {} });

    try {
      await persistSave(set, get, state, dirtyKeys, orphanedTagNodeIds, saveStart);
    } catch (err) {
      getGlobalRecorder()?.record(saveFailureRecord(err, saveStart));
      set({ saveError: saveErrorText(err) }); noteSaveFailure(err, saveErrorText(err));
    }
  }),

  updatePovNode: (pov, nodeId, updates, editSource) => {
    if (refuseSupersededEdit(get(), nodeId, 'updatePovNode')) return; // t/4355: superseded nodes are read-only
    getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'debug', message: 'updatePovNode.called', data: { pov, nodeId, fields: Object.keys(updates), editSource: editSource?.source ?? 'manual' } });
    trackNodeMutation('edit', pov, nodeId);
    if (updates.category) {
      const validation = validatePovNodeIdIn(documentTopic(), nodeId, updates.category);
      if (!validation.valid) {
        console.error(`[taxonomy-store] updatePovNode rejected: ${validation.error}`);
        set({ saveError: IDEA_NOT_CHANGED });
        return;
      }
    }
    set((state) => {
      const file = campFile(state, pov);
      if (!file) return state;
      const date = todayISO();
      const source = editSource?.source ?? 'interactive';
      const newNodes = file.nodes.map(n => {
        if (n.id !== nodeId) return n;
        const patched = { ...n, ...updates };
        applyLabelHistory(patched, n, updates, date, source, editSource);
        applyDescriptionHistory(patched, n, updates, date, source, editSource); followTestingFigures(patched, n.description); // t/3573
        return patched;
      });
      const newFile: PovTaxonomyFile = {
        ...file,
        last_modified: date,
        nodes: newNodes,
      };
      const newDirty = new Set(state.dirty);
      newDirty.add(pov);
      return { ...campPatch(pov, newFile), dirty: newDirty, embeddingDirty: true };
    });
  },

  createPovNode: (pov, category) => {
    const state = get();
    const file = campFile(state, pov);
    if (!file) {
      getGlobalRecorder()?.record({ type: 'state.error', component: 'taxonomy-store', level: 'warn', message: 'createPovNode: POV file not loaded', data: { pov, category } });
      return '';
    }
    const { id: newId, validation } = nextIdeaId(documentTopic(), pov, category, [...allPovNodeIds(state)]);
    if (!validation.valid) {
      console.error(`[taxonomy-store] createPovNode rejected: ${validation.error}`);
      getGlobalRecorder()?.record({ type: 'state.error', component: 'taxonomy-store', level: 'warn', message: 'createPovNode: validation failed', data: { pov, category, error: validation.error } });
      set({ saveError: IDEA_NOT_ADDED });
      return '';
    }
    const newNode: PovNode = {
      id: newId,
      category,
      label: '',
      description: '',
      parent_id: null,
      children: [],
      situation_refs: [],
    };
    const newFile: PovTaxonomyFile = {
      ...file,
      last_modified: todayISO(),
      nodes: [...file.nodes, newNode],
    };
    const newDirty = new Set(state.dirty);
    newDirty.add(pov);
    set({ ...campPatch(pov, newFile), dirty: newDirty, selectedNodeId: newId, embeddingDirty: true });
    trackNodeMutation('create', pov, newId);
    return newId;
  },

  deletePovNode: (pov, nodeId) => {
    if (refuseSupersededEdit(get(), nodeId, 'deletePovNode')) return; // t/4355: superseded nodes are read-only
    trackNodeMutation('delete', pov, nodeId);
    set((state) => {
      const file = campFile(state, pov);
      if (!file) return state;
      const newNodes = file.nodes.filter(n => n.id !== nodeId);
      const newFile: PovTaxonomyFile = {
        ...file,
        last_modified: todayISO(),
        nodes: newNodes,
      };
      const newDirty = new Set(state.dirty);
      newDirty.add(pov);
      return {
        ...campPatch(pov, newFile),
        dirty: newDirty,
        embeddingDirty: true,
        selectedNodeId: state.selectedNodeId === nodeId ? null : state.selectedNodeId,
      };
    });
  },

  movePovNodeCategory: (pov, nodeId, newCategory) => {
    let resultId: string | null = null;
    if (refuseSupersededEdit(get(), nodeId, 'movePovNodeCategory')) return null; // t/4355: cited ids never rename
    set((state) => {
      const file = campFile(state, pov);
      if (!file) return state;
      const oldNode = file.nodes.find(n => n.id === nodeId);
      if (!oldNode) return state;

      const oldId = oldNode.id;
      const { id: newId, validation } = nextIdeaId(documentTopic(), pov, newCategory, [...allPovNodeIds(state)]);
      if (!validation.valid) {
        console.error(`[taxonomy-store] movePovNodeCategory rejected: ${validation.error}`);
        return { saveError: IDEA_NOT_MOVED };
      }
      resultId = newId;

      const newNode: PovNode = {
        ...oldNode,
        id: newId,
        category: newCategory,
      };

      const replaceId = (id: string) => (id === oldId ? newId : id);
      const newNodes = file.nodes.map(n => {
        if (n.id === oldId) return newNode;
        let changed = false;
        let updatedParent = n.parent_id;
        let updatedChildren = n.children;
        if (n.parent_id === oldId) {
          updatedParent = newId;
          changed = true;
        }
        if ((n.children ?? []).includes(oldId)) {
          updatedChildren = (n.children ?? []).map(replaceId);
          changed = true;
        }
        return changed ? { ...n, parent_id: updatedParent, children: updatedChildren } : n;
      });
      const newFile: PovTaxonomyFile = {
        ...file,
        last_modified: todayISO(),
        nodes: newNodes,
      };

      const newDirty = new Set(state.dirty);
      newDirty.add(pov);
      // t/4355: situations, conflicts, edges and held superseded nodes (renameCascade.ts).
      return { ...campPatch(pov, newFile), ...cascadeRename(state, oldId, newId, newDirty), dirty: newDirty, selectedNodeId: newId, embeddingDirty: true };
    });
    return resultId;
  },

  clearPovMoveReport: () => set({ lastPovMoveReport: null }),

  movePovNode: (sourcePov, nodeId, targetPov, targetCategory) => {
    if (sourcePov === targetPov) {
      get().movePovNodeCategory(sourcePov, nodeId, targetCategory);
      return;
    }
    if (refuseSupersededEdit(get(), nodeId, 'movePovNode')) return; // t/4355: cited ids never move

    set((state) => {
      const sourceFile = campFile(state, sourcePov);
      const targetFile = campFile(state, targetPov);
      if (!sourceFile || !targetFile) return state;

      const oldNode = sourceFile.nodes.find(n => n.id === nodeId);
      if (!oldNode) return state;

      const oldId = oldNode.id;
      const { id: newId, validation } = nextIdeaId(documentTopic(), targetPov, targetCategory, [...allPovNodeIds(state)]);
      if (!validation.valid) {
        console.error(`[taxonomy-store] movePovNode rejected: ${validation.error}`);
        return { saveError: IDEA_NOT_MOVED };
      }

      const { node: untagged, strippedTags } = stripPovTagsForMove(oldNode, newId, sourcePov, targetPov);
      const newNode: PovNode = {
        ...untagged,
        id: newId,
        category: targetCategory,
        parent_id: null,
        children: [],
      };
      const lastPovMoveReport: PovMoveReport = { fromId: oldId, toId: newId, sourcePov, targetPov, strippedTags };

      const newSourceNodes = sourceFile.nodes
        .filter(n => n.id !== oldId)
        .map(n => {
          if (n.parent_id === oldId) return { ...n, parent_id: null };
          if ((n.children ?? []).includes(oldId)) return { ...n, children: (n.children ?? []).filter(c => c !== oldId) };
          return n;
        });

      const newTargetNodes = [...targetFile.nodes, newNode];

      const newDirty = new Set(state.dirty);
      newDirty.add(sourcePov);
      newDirty.add(targetPov);

      return {
        lastPovMoveReport,
        ...campPatch(sourcePov, { ...sourceFile, last_modified: todayISO(), nodes: newSourceNodes }),
        ...campPatch(targetPov, { ...targetFile, last_modified: todayISO(), nodes: newTargetNodes }),
        ...cascadeRename(state, oldId, newId, newDirty), // t/4355: situations, conflicts, edges, held superseded nodes
        dirty: newDirty,
        selectedNodeId: newId,
        embeddingDirty: true,
      };
    });
  },

  updateSituationNode: (nodeId, updates) => {
    set((state) => {
      const file = state.situations;
      if (!file) return state;
      const { interpretations: interpPatch, ...rest } = updates;
      const newNodes = file.nodes.map(n => {
        if (n.id !== nodeId) return n;
        // t/3888: interpretations merge per POV; untouched POVs keep their stored (Raw) value.
        const patched: SituationNode = {
          ...n, ...rest,
          ...(interpPatch ? { interpretations: { ...n.interpretations, ...interpPatch } } : {}),
        };
        if ('description' in updates && updates.description !== n.description) {
          patched.plain_description = null; patched.plain_description_provenance = null; noteDescriptionChanged(n.id, n.plain_description_provenance); // t/1898, t/3561
        }
        return patched;
      });
      const newFile: SituationsFile = {
        ...file,
        last_modified: todayISO(),
        nodes: newNodes,
      };
      const newDirty = new Set(state.dirty);
      newDirty.add('situations');
      return { situations: newFile, dirty: newDirty, embeddingDirty: true };
    });
  },

  createSituationNode: () => {
    const state = get();
    const file = state.situations;
    if (!file) return '';
    const existingIds = file.nodes.map(n => n.id);
    const newId = generateSituationId(existingIds);
    const newNode: SituationNode = {
      id: newId,
      label: '',
      description: '',
      // t/3888: mint the BDI shape so the editor opens its four-field BDI editor. Typed strict:
      // a string here is a compile error. The save gate refuses it until B/D/I are filled.
      interpretations: Object.fromEntries(storeCamps().map(c => [c.key, emptyBdi()])) as SituationNode['interpretations'],
      linked_nodes: [],
      conflict_ids: [],
    };
    const newFile: SituationsFile = {
      ...file,
      last_modified: todayISO(),
      nodes: [...file.nodes, newNode],
    };
    const newDirty = new Set(state.dirty);
    newDirty.add('situations');
    set({ situations: newFile, dirty: newDirty, selectedNodeId: newId, embeddingDirty: true });
    trackNodeMutation('create', 'situations', newId);
    return newId;
  },

  deleteSituationNode: (nodeId) => {
    trackNodeMutation('delete', 'situations', nodeId);
    set((state) => {
      const file = state.situations;
      if (!file) return state;
      const newNodes = file.nodes.filter(n => n.id !== nodeId);
      const newFile: SituationsFile = {
        ...file,
        last_modified: todayISO(),
        nodes: newNodes,
      };
      const newDirty = new Set(state.dirty);
      newDirty.add('situations');
      return {
        situations: newFile,
        dirty: newDirty,
        embeddingDirty: true,
        selectedNodeId: state.selectedNodeId === nodeId ? null : state.selectedNodeId,
      };
    });
  },

  updateConflict: (claimId, updates) => {
    set((state) => {
      const newConflicts = state.conflicts.map(c =>
        c.claim_id === claimId ? { ...c, ...updates } : c,
      );
      const newDirty = new Set(state.dirty);
      newDirty.add(claimId);
      return { conflicts: newConflicts, dirty: newDirty, embeddingDirty: true };
    });
  },

  createConflict: (claimLabel) => {
    const state = get();
    const existingIds = state.conflicts.map(c => c.claim_id);
    const newId = generateConflictId(claimLabel, existingIds);
    const newConflict: ConflictFile = {
      claim_id: newId,
      claim_label: claimLabel,
      description: '',
      status: 'open',
      linked_taxonomy_nodes: [],
      instances: [],
      human_notes: [],
    };
    const newDirty = new Set(state.dirty);
    newDirty.add(newId);
    set({
      conflicts: [...state.conflicts, newConflict],
      dirty: newDirty,
      selectedNodeId: newId,
      embeddingDirty: true,
    });
    return newId;
  },

  deleteConflict: (claimId) => {
    set((state) => {
      const newConflicts = state.conflicts.filter(c => c.claim_id !== claimId);
      const newDirty = new Set(state.dirty);
      newDirty.add(claimId);
      return {
        conflicts: newConflicts,
        dirty: newDirty,
        embeddingDirty: true,
        selectedNodeId: state.selectedNodeId === claimId ? null : state.selectedNodeId,
      };
    });
  },

  addConflictInstance: (claimId, instance) => {
    set((state) => {
      const newConflicts = state.conflicts.map(c =>
        c.claim_id === claimId
          ? { ...c, instances: [...c.instances, instance] }
          : c,
      );
      const newDirty = new Set(state.dirty);
      newDirty.add(claimId);
      return { conflicts: newConflicts, dirty: newDirty, embeddingDirty: true };
    });
  },

  removeConflictInstance: (claimId, index) => {
    set((state) => {
      const newConflicts = state.conflicts.map(c =>
        c.claim_id === claimId
          ? { ...c, instances: c.instances.filter((_, i) => i !== index) }
          : c,
      );
      const newDirty = new Set(state.dirty);
      newDirty.add(claimId);
      return { conflicts: newConflicts, dirty: newDirty, embeddingDirty: true };
    });
  },

  updateConflictInstance: (claimId, index, updates) => {
    set((state) => {
      const newConflicts = state.conflicts.map(c =>
        c.claim_id === claimId
          ? {
              ...c,
              instances: c.instances.map((inst, i) =>
                i === index ? { ...inst, ...updates } : inst,
              ),
            }
          : c,
      );
      const newDirty = new Set(state.dirty);
      newDirty.add(claimId);
      return { conflicts: newConflicts, dirty: newDirty, embeddingDirty: true };
    });
  },

  addConflictNote: (claimId, note) => {
    set((state) => {
      const newConflicts = state.conflicts.map(c =>
        c.claim_id === claimId
          ? { ...c, human_notes: [...c.human_notes, note] }
          : c,
      );
      const newDirty = new Set(state.dirty);
      newDirty.add(claimId);
      return { conflicts: newConflicts, dirty: newDirty, embeddingDirty: true };
    });
  },

  removeConflictNote: (claimId, index) => {
    set((state) => {
      const newConflicts = state.conflicts.map(c =>
        c.claim_id === claimId
          ? { ...c, human_notes: c.human_notes.filter((_, i) => i !== index) }
          : c,
      );
      const newDirty = new Set(state.dirty);
      newDirty.add(claimId);
      return { conflicts: newConflicts, dirty: newDirty, embeddingDirty: true };
    });
  },

  updateConflictNote: (claimId, index, updates) => {
    set((state) => {
      const newConflicts = state.conflicts.map(c =>
        c.claim_id === claimId
          ? {
              ...c,
              human_notes: c.human_notes.map((note, i) =>
                i === index ? { ...note, ...updates } : note,
              ),
            }
          : c,
      );
      const newDirty = new Set(state.dirty);
      newDirty.add(claimId);
      return { conflicts: newConflicts, dirty: newDirty, embeddingDirty: true };
    });
  },

  getAllNodeIds: () => {
    const state = get();
    const ids: string[] = [];
    for (const pov of campKeysOf(state)) {
      const file = campFile(state, pov);
      if (file) ids.push(...file.nodes.map(n => n.id));
    }
    if (state.situations) {
      ids.push(...state.situations.nodes.map(n => n.id));
    }
    return ids;
  },

  getAllConflictIds: () => {
    return get().conflicts.map(c => c.claim_id);
  },

  getLabelForId: (id: string) => {
    const state = get();
    if (id.startsWith('pol-')) return keptPolicy(state.policyRegistry, id)?.action || '';
    if (nodeTypeFromId(id) === 'situation') return situationLabelForId(state, id);
    if (id.startsWith('conflict-')) return conflictLabelForId(state, id);
    return allNodesById(state).get(id)?.label ?? ''; // t/4355: the exact node, superseded included (cited ids)
  },

  getDescriptionForId: (id: string) => {
    const state = get();
    if (id.startsWith('pol-')) return keptPolicy(state.policyRegistry, id)?.description || '';
    if (nodeTypeFromId(id) === 'situation') return situationDescriptionForId(state, id);
    return allNodesById(state).get(id)?.description ?? ''; // t/4355: exact node, superseded included
  },

  lookupPinnedData: (id: string): PinnedData | null => {
    const state = get();
    if (nodeTypeFromId(id) === 'situation') {
      const node = state.situations?.nodes.find(n => n.id === id);
      if (node) return { type: 'situations', node: structuredClone(node) };
      return null;
    }
    if (id.startsWith('conflict-')) {
      const conflict = state.conflicts.find(c => c.claim_id === id);
      if (conflict) return { type: 'conflict', conflict: structuredClone(conflict) };
      return null;
    }
    // t/3401: pol-* ids live in policy_actions.json (policyRegistry), not the Perspective files —
    // the popup previously fell through every branch to "Node not found." Reuses the already-loaded
    // registry (same source getLabelForId/getDescriptionForId already dispatch on, above).
    if (id.startsWith('pol-')) return findPolicyPinData(id, state as TaxonomyDataSlice);
    // t/4355: a pinned id may be cited history, so look it up over the exact-node index (superseded included).
    const node = allNodesById(state).get(id);
    const pov = povOfNode(state, id);
    return node && pov ? { type: 'pov', pov: pov as Pov, node: structuredClone(node) } : null;
  },

  edgesFile: null,
  edgesLoading: false,
  relatedNodeId: null,
  selectedEdge: null,

  loadEdges: async () => {
    if (get().edgesFile) return;
    set({ edgesLoading: true });
    try {
      const raw = await api.loadEdgesForEdit();
      set({ edgesFile: raw as EdgesFile | null, edgesLoading: false }); rememberEdges(raw as EdgesFile | null);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'error', message: 'Failed to load edges file', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      set({ edgesLoading: false });
    }
  },

  showRelatedEdges: (nodeId) => {
    set({ relatedNodeId: nodeId, selectedEdge: nodeId ? get().selectedEdge : null, ...(nodeId ? { toolbarPanel: 'related' as const } : { toolbarPanel: null }) });
    if (nodeId && !get().edgesFile) {
      void get().loadEdges();
    }
  },

  selectEdge: (edge) => set({ selectedEdge: edge }),

  toolbarPanel: null,
  setToolbarPanel: (panel) => {
    const state = get();
    set({ toolbarPanel: panel, previousView: { panel: state.toolbarPanel, nodeId: state.selectedNodeId } });
    getGlobalRecorder()?.record({ type: 'ui.toggle', component: 'toolbar', level: 'info', message: 'toolbar.panel', data: { panel, prev: state.toolbarPanel } });
  },
  pendingLineageValue: null,
  navigateToLineage: (value) => {
    const state = get();
    set({
      toolbarPanel: 'lineage',
      pendingLineageValue: value,
      previousView: { panel: state.toolbarPanel, nodeId: state.selectedNodeId },
    });
  },
  pendingSearchRelatedId: null,
  navigateToSearchRelated: (nodeId) => {
    const state = get();
    set({
      toolbarPanel: 'search',
      pendingSearchRelatedId: nodeId,
      previousView: { panel: state.toolbarPanel, nodeId: state.selectedNodeId },
    });
  },
  previousView: null,
  navigateBack: () => {
    const prev = get().previousView;
    if (!prev) {
      set({ toolbarPanel: null, previousView: null });
      return;
    }
    set({
      toolbarPanel: prev.panel,
      previousView: null,
      ...(prev.nodeId ? { selectedNodeId: prev.nodeId } : {}),
    });
  },

  cruxDetailId: null,
  showCruxDetail: (id) => set({ cruxDetailId: id }),
});

type NodeEditSource = { source: TextEditSource; debateId?: string; reason?: string; leftOut?: string[]; fromNodeId?: string }; // leftOut: t/3604; fromNodeId: t/3623

function applyLabelHistory(patched: PovNode, n: PovNode, updates: Partial<PovNode>, date: string, source: TextEditSource, editSource?: NodeEditSource): void {
  if ('label' in updates && updates.label !== n.label) {
    const entry: TextHistoryEntry = { date, previous: n.label, value: updates.label!, source, ...(editSource?.debateId ? { debate_id: editSource.debateId } : {}), ...(editSource?.reason ? { reason: editSource.reason } : {}) };
    patched.label_history = [...(n.label_history ?? []), entry];
  }
}

function applyDescriptionHistory(patched: PovNode, n: PovNode, updates: Partial<PovNode>, date: string, source: TextEditSource, editSource?: NodeEditSource): void {
  if ('description' in updates && updates.description !== n.description) {
    const entry: TextHistoryEntry = { date, previous: n.description, value: updates.description!, source, ...(editSource?.debateId ? { debate_id: editSource.debateId } : {}), ...(editSource?.reason ? { reason: editSource.reason } : {}), ...(editSource?.leftOut?.length ? { left_out: editSource.leftOut } : {}), ...(editSource?.fromNodeId ? { from_node_id: editSource.fromNodeId } : {}) };
    patched.description_history = [...(n.description_history ?? []), entry];
    patched.plain_description = null; patched.plain_description_provenance = null; noteDescriptionChanged(n.id, n.plain_description_provenance); // t/1898, t/3561
  }
}

type SliceSet = Parameters<typeof createTaxonomyDataSlice>[0];
type SliceGet = Parameters<typeof createTaxonomyDataSlice>[1];

function makeLoadTracker(set: SliceSet) {
  return <T,>(label: string, promise: Promise<T>): Promise<T> =>
    promise.then((result) => {
      set((s) => ({
        loadingProgress: {
          ...s.loadingProgress,
          completed: [...s.loadingProgress.completed, label],
        },
      }));
      return result;
    });
}

function applyFirstFileLoaded(set: SliceSet, get: SliceGet, key: string, firstFile: PovTaxonomyFile): void {
  set({
    ...splitForState(get(), campPatch(key, firstFile)), // t/4355: superseded nodes held out of selection
    povTagsBaseline: buildPovTagBaseline((firstFile as PovTaxonomyFile | null)?.nodes ?? []),
    policyIdsBaseline: buildPolicyIdBaseline((firstFile as PovTaxonomyFile | null)?.nodes ?? []),
    loading: false,
    backgroundLoading: true,
    dirty: new Set(),
    embeddingCache: new Map(),
    embeddingDirty: true,
  });
  markFilesAsBaseline([firstFile]); clearDiskNotice(); // t/3558: a load discards the edits
}

function startDeferredLoads(set: SliceSet): void {
  // Defer conflict file load — on cold starts this triggers 1,242 individual
  // API reads (5s). Let critical taxonomy data render first; the server-side
  // cache warm will likely complete before this fires.
  setTimeout(() => {
    void api.loadConflictFilesForEdit().then((c) => { rememberConflicts(c as ConflictFile[]); set({ conflicts: c as ConflictFile[] }); }).catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'Failed to load conflict files (deferred)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); });
  }, 3000);
  void api.loadConflictClusters().then((d) => {
    const clusters = d && typeof d === 'object' && Array.isArray((d as { clusters: unknown }).clusters)
      ? (d as { clusters: { label: string; nodeIds: string[] }[] }).clusters : null;
    set({ conflictClusters: clusters });
  }).catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'Failed to load conflict clusters (deferred)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); });
  void api.loadAggregatedCruxes().then((d) => {
    const cruxes = d && typeof d === 'object' && Array.isArray((d as { cruxes: unknown }).cruxes)
      ? (d as { cruxes: AggregatedCrux[] }).cruxes : null;
    set({ aggregatedCruxes: cruxes });
  }).catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'Failed to load aggregated cruxes (deferred)', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); });
  void loadLineageCategoriesData();
  void loadLineageInfoData();
}

function applyRemainingLoaded(set: SliceSet, get: SliceGet, rest: Array<{ key: string; file: PovTaxonomyFile }>, cc: unknown, polReg: unknown): void {
  const restFiles = rest.map(r => { normalizeLoadedPovFile(r.file, r.file?.pov); return r.file; });
  const situationsFile = coerceSituationDivergence(cc) as SituationsFile; // t/3002: guard interpretation_divergence type at load
  set({
    ...splitForState(get(), Object.assign({}, ...rest.map(r => campPatch(r.key, keepEditsMadeWhileLoading(get(), r.key, r.file))))),
    situations: keepEditsMadeWhileLoading(get(), 'situations', situationsFile), // t/3707
    situationsBaseline: buildSituationBaseline(situationsFile?.nodes ?? []),
    povTagsBaseline: remainingPovTags(get, restFiles), policyIdsBaseline: remainingPolicyIds(get, restFiles, situationsFile),
    policyRegistry: (polReg as { policies: PolicyRegistryEntry[] } | null)?.policies ?? null,
    backgroundLoading: false,
    embeddingDirty: true,
  });
  markFilesAsBaseline([...restFiles, situationsFile]);
}

function remainingPovTags(get: SliceGet, files: PovTaxonomyFile[]) {
  return { ...get().povTagsBaseline, ...buildPovTagBaseline(files.flatMap(f => (f as PovTaxonomyFile | null)?.nodes ?? [])) };
}

function remainingPolicyIds(get: SliceGet, files: PovTaxonomyFile[], situationsFile: SituationsFile) {
  return { ...get().policyIdsBaseline, ...buildPolicyIdBaseline([...files.flatMap(f => (f as PovTaxonomyFile | null)?.nodes ?? []), ...(situationsFile?.nodes ?? [])]) };
}

async function failSchemaValidation(set: SliceSet, state: SaveState, errors: ValidationErrors, bdi: SituationBdiRefusal, saveStart: number): Promise<void> {
  const v = await assessValidationFailure(Object.keys(errors).map(errorKeyNodeId), [...campKeysOf(state).map(k => campFile(state, k)), state.situations]);
  getGlobalRecorder()?.record({ type: 'state.error', component: 'taxonomy-store', level: 'error', message: 'save.validation', data: { stage: 'schema', error_count: Object.keys(errors).length, situation_bdi_error_count: Object.keys(bdi.errors).length, errors, ...branchEventData(v), duration_ms: Math.round(performance.now() - saveStart) } });
  set({ validationErrors: errors, staleBranchHint: v.hint, saveError: schemaFailureMessage(v, bdi, Object.keys(errors).length) });
}

async function failIntegrityValidation(set: SliceSet, state: SaveState, errors: ValidationErrors, saveStart: number): Promise<boolean> {
  const allFiles = getRequiredTaxonomyFiles(state);
  if (allFiles) {
    const taxData = {
      ...(Object.fromEntries(campKeysOf(state).map((k, i) => [k, { nodes: allFiles.povFiles[i].nodes }])) as Record<string, { nodes: PovTaxonomyFile['nodes'] }>),
      situations: { nodes: allFiles.situations.nodes },
      edges: state.edgesFile?.edges ?? [],
    };
    const integrity: ValidationResult = validateTaxonomy(taxData as Parameters<typeof validateTaxonomy>[0], documentTopic()); // t/2778: the camps and prefixes of the document topic
    const integrityErrors = integrity.issues.filter(i => i.severity === 'error');
    if (integrityErrors.length > 0) {
      const errorSummary = buildIntegrityErrorSummary(integrityErrors);
      const v = await assessValidationFailure(integrityErrors.map(i => i.entityId), [...allFiles.povFiles, allFiles.situations]);
      getGlobalRecorder()?.record({ type: 'state.error', component: 'taxonomy-store', level: 'error', message: 'save.validation', data: { stage: 'integrity', error_count: integrityErrors.length, entities: integrityErrors.slice(0, 10).map(i => `${i.code}: ${i.entityId}`), ...branchEventData(v), duration_ms: Math.round(performance.now() - saveStart) } });
      set({ validationErrors: errors, integrityIssues: integrityErrors, staleBranchHint: v.hint,
        saveError: integrityFailureMessage(v, `Integrity check failed (${integrityErrors.length} error${integrityErrors.length > 1 ? 's' : ''}):\n${errorSummary}`) });
      return true;
    }
    const integrityWarnings = integrity.issues.filter(i => i.severity === 'warning');
    if (integrityWarnings.length > 0) {
      // t/4325: the save proceeds, so the branch context is attached when it arrives rather than awaited.
      void readBranchContext().then(ctx => getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'warn', message: 'save.validation', data: { stage: 'integrity', warning_count: integrityWarnings.length, entities: integrityWarnings.slice(0, 10).map(i => `${i.code}: ${i.entityId}`), ...ctx } }));
    }
  }
  return false;
}

async function persistSave(set: SliceSet, get: SliceGet, state: SaveState, dirtyKeys: Set<string>, orphanedTagNodeIds: string[], saveStart: number): Promise<void> {
  // New-edge persistence (t/1816): edges branch in buildSavePromises writes the whole file.
  const promises = buildSavePromises(dirtyKeys, state);
  await Promise.all(promises);
  // t/4034: recount the registry for policy ids this save changed, BEFORE the commit so it lands with the edit.
  const policyRecount = await runPolicyRecount(affectedPolicyIds(savedPolicyNodes(dirtyKeys, state), allPolicyNodes(state), state.policyIdsBaseline), api.recountPolicyMembers, { leavesRegistryUncommitted: import.meta.env.VITE_TARGET !== 'web' });

  const commitResult = await api.syncCommit();
  // save.completed = file write + git commit done — the durable save point (`dirty` is
  // cleared next). The post-save embedding refresh below is a SEPARATE, non-fatal phase
  // that emits its own save.embedding-refresh-{dispatched,failed} events, never
  // save.failed. So save.failed can ONLY be a file-write/commit failure and fires
  // BEFORE this event — never after it. (t/1710; the non-fatal boundary is t/1707.)
  getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'info', message: 'save.completed', data: { files_written: promises.length, duration_ms: Math.round(performance.now() - saveStart), commitSha: commitResult.commitSha, filesCommitted: commitResult.filesCommitted } });
  api.trackEvent('taxonomy_save', 'taxonomy', { files: promises.length });
  // t/3888: the saved snapshot is now what's on disk, so it becomes the gate's baseline.
  markFilesAsBaseline([...campKeysOf(state).map(k => campFile(state, k)), state.situations]); // t/4325: the saved nodes are the new baseline
  set({ dirty: get().dirty === dirtyKeys ? new Set() : get().dirty, orphanedTagNodeIds, ...baselineAfterSave(dirtyKeys, state), policyRegistry: mergePolicyCounts(get().policyRegistry, policyRecount.updates), policyRecountNotice: policyRecount.notice }); clearDiskNotice(); // t/3561: an edit made while the writes ran stays unsaved; t/3558
  refreshEmbeddingsAfterSave(set, get, state, dirtyKeys); writePlainDescriptionsAfterSave(get); // t/3561: write the plain versions the edits cleared
}

function refreshEmbeddingsAfterSave(set: SliceSet, get: SliceGet, state: SaveState, dirtyKeys: Set<string>): void {
  // Post-save embedding refresh — NON-FATAL, own boundary (t/1707).
  // The file write, commit, and `dirty` clear above have already succeeded. A throw
  // while building or dispatching the embedding batch must NOT surface as
  // "Save failed" (a trust-eroding false negative — the edit IS saved). Record it as
  // a non-blocking event and leave `saveError` untouched.
  try {
    const nodesToEmbed = buildEmbeddingBatch(dirtyKeys, state);
    if (nodesToEmbed.length > 0) {
      // Positive marker that the post-save embedding phase started — distinct from
      // save.completed (file write), pairs with save.embedding-refresh-failed (t/1710).
      getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'info', message: 'save.embedding-refresh-dispatched', data: { node_count: nodesToEmbed.length } });
      // t/2064: consume the resolved { staleNodeIds } instead of swallowing the outcome.
      // Non-blocking (per TL): the durable file-save already succeeded above — any degradation
      // is surfaced via the embeddingsStale store flag (a coarse banner), never as saveError.
      api.updateNodeEmbeddings(nodesToEmbed)
        .then((result) => {
          const stale = result?.staleNodeIds ?? [];
          if (stale.length > 0) {
            getGlobalRecorder()?.record({ type: 'state.change', component: 'taxonomy-store', level: 'warn', message: 'save.embedding-refresh-stale', data: { stale_count: stale.length, node_count: nodesToEmbed.length } });
            set({ embeddingsStale: true, staleEmbeddingNodeIds: stale });
          } else if (get().embeddingsStale) {
            set({ embeddingsStale: false, staleEmbeddingNodeIds: [] }); // full success clears prior degradation
          }
        })
        .catch((err) => {
          // Reject: cannot confirm the refresh — degrade (flag) rather than swallow (t/2064).
          getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'Failed to update node embeddings after save', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
          console.warn('[save] Failed to update embeddings:', err);
          set({ embeddingsStale: true, staleEmbeddingNodeIds: nodesToEmbed.map(n => n.id) });
        });
    }
  } catch (embedErr) {
    // Non-fatal: the save already succeeded. Surface as a warning, never as saveError.
    getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-store', level: 'warn', message: 'save.embedding-refresh-failed', error: { name: (embedErr as Error).name ?? 'Error', message: String(embedErr), stack: (embedErr as Error).stack } });
    console.warn('[save] Post-save embedding refresh failed (save itself succeeded):', embedErr);
  }
}
