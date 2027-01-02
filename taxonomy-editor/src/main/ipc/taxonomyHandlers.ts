// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Taxonomy graph data handlers (t/1689 split of ipcHandlers.ts, ADR-007).
// Taxonomy files, policy/lineage/conflict/crux reads, dictionary, proposals,
// source-index builders, edges, and synthetic corpus/embeddings. Behavior is
// unchanged — handler bodies are moved verbatim behind the same channel names.

import { assertTopicServed, servedTopic } from '../servedTopic.js';
import { withConflictLock } from '../conflictStore.js';
import { BrowserWindow } from 'electron';
import { readSourceCard } from '../sourceCard.js';
import os from 'os';
import path from 'path';
import type { TopicContext } from '../../../../lib/topic/index.js';
import {
  readTaxonomyFileFor,
  writeTaxonomyFileFor,
  taxonomyFilePathFor,
  readAllConflictFiles,
  readConflictClusters,
  writeConflictFile,
  createConflictFile,
  deleteConflictFile,
  getConflictsDir,
  readEdgesFile,
  taxonomyChangeSignature,
  writeEdgesFile,
  getTaxonomyDirs,
  getActiveTaxonomyDirName,
  setActiveTaxonomyDir,
  buildNodeSourceIndex,
  buildPolicySourceIndexFor,
  getNodeSources,
  getSourcesDir,
  readPolicyRegistry,
  dataFiles,
  writeStringAtomic,
  acquirePolicyRegistryLock,
  releasePolicyRegistryLock,
  writePolicyRegistryRaw,
  readPovTagProposals,
  writePovTagProposals,
  readAggregatedCruxes,
  readLineageCategories,
  readLineageEnrichments,
  loadSyntheticCorpus,
  loadSyntheticEmbeddings,
  updateSyntheticEmbeddings,
  getDataRootPath,
  getServedTaxonomyDir,
} from '../fileIO.js';
import { isRetiredPolicy } from '../../../../lib/policy/mergedPolicies.js';
import { parsePovTagProposals, applyProposalDecision, type ProposalDecision, type ProposalStatus } from '../../../../lib/schema/povTagProposals.js';
import { ActionableError, errorMessage } from '../../../../lib/debate/errors.js';
import { findSituationBdiViolations, validateBdiFields, type SituationNode } from '../../../../lib/debate/taxonomyTypes.js';
import { mergeEdgesPreservingRationale, ABSENT_BASELINE, type EdgesData, type EdgeMergeWarn } from '../../../../lib/edges/mergeEdgesPreservingRationale.js';
import { stampNodeAuthorship } from '../../server/storage/editMeta.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { createValidPov, NodeDeleteLogEntrySchema } from '../ipcSchemas.js';
import {
  assembleNodeEmbeddings,
  selectRelevantTaxonomy,
  type ANClaimInput,
  type SelectRelevantTaxonomyInput,
} from '../../../../lib/debate/relevanceSelection.js';
import { queryPieces } from '../../../../lib/debate/draftTest/pieces.js';
import { countTokens, MAX_SEQ_LENGTH } from '../../../../lib/embeddings/onnxEmbedding.js';
import { getPovDoctrinalBoundaries } from '../../../../lib/debate/poverInfo.js';
import { resolvePoverInfo } from '../../../../lib/debate/soulDocLoader.js';
import type { TagSelection } from '../../../../lib/debate/types/session.js';
import type { SpeakerId } from '../../../../lib/debate/types/phase.js';
import { computeEmbeddings, computeQueryEmbedding } from '../embeddings.js';
import { assertPoolSize } from './poolSizing.js';
import { chatSyntheticStatements, groupCorpusStatements, type ChatSyntheticPov } from '../chatSyntheticStatements.js';
import { computeClaimTaxonomyAttribution } from '../../../../lib/debate/argumentNetwork/attribution.js';
import type { ArgumentNetworkNode, ClaimTaxonomyAttribution } from '../../../../lib/debate/types.js';
import { writeNodeDeleteLogEntry } from '../nodeDeleteLog.js';
import { createLoadedFiles, type StaleSave } from '../loadedFiles.js';
import {
  recountTopicPolicyMembers, policyPovFiles,
  serializePolicyRegistry,
  type PolicyRegistry,
  type PolicyPovFileData,
  type RecountPolicyMembersResult,
} from '../../../../lib/policy/registryRecount.js';
import { trustedHandle } from './trustedHandle.js';
import type { AlignedEdge } from '../../../../lib/taxonomy/aligned.js';
import { createAlignedItemsProvider } from '../alignedItemsProvider.js';

// Recorder-backed sink for the rationale re-merge's "baseline twin matched no incoming edge"
// case: a real rationale isn't written, logged so a systematic tie-break mismatch is
// discoverable (CL Issue 4). Payload is IDs/counts only — no rationale content is recorded.
const onEdgeMergeWarn: EdgeMergeWarn = (e) =>
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'ipc-save-edges', level: 'warn',
    message: `${e.message} ${JSON.stringify(e.data)}`,
  });

/**
 * Read the on-disk nodes for `pov` before a save — the one read shared by authorship
 * diffing (stampSaveNodes, below) and the situations BDI save-gate (t/3891). Classifies the
 * outcome rather than reacting to it: each caller decides how a missing vs. unreadable
 * baseline should behave, because they have different risk profiles (losing edit-history
 * attribution is low-stakes; silently accepting a non-BDI situation write is not).
 */
function readOldNodesForDiff(ctx: TopicContext, pov: string): { status: 'ok'; nodes: unknown[] } | { status: 'missing' } | { status: 'corrupt'; err: unknown } {
  try {
    const existing = readTaxonomyFileFor(ctx, pov);
    // Existing file may also be either shape — extract nodes from either.
    const nodes = Array.isArray(existing)
      ? existing
      : ((existing as { nodes?: unknown[] })?.nodes ?? []);
    return { status: 'ok', nodes };
  } catch (err) {
    // ENOENT (missing file, first write) is not logged — it's the normal, benign case, not a
    // degraded fallback. Anything else is a genuine read/parse failure; record it here (ADR-003
    // requires the record() call stay literally in the catch) so both callers' reactions to
    // 'corrupt' are covered by one entry, not a duplicate per caller.
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return { status: 'missing' };
    getGlobalRecorder()?.record({
      type: 'system.error',
      component: 'ipc-save-taxonomy',
      level: 'warn',
      message: `Could not read existing ${pov} taxonomy file for save-time diffing`,
      error: { name: (err as Error)?.name ?? 'Error', message: errorMessage(err), stack: (err as Error)?.stack },
    });
    return { status: 'corrupt', err };
  }
}

/**
 * Stamp _edit_meta / _edit_history authorship onto a save's nodes (mirroring the server's
 * PUT /api/taxonomy/:pov), preserving on-disk metadata for nodes this save did NOT change
 * (t/828) and recording the save.stamp observability event. Returns the stamped node list.
 * Extracted verbatim from the save-taxonomy-file handler (t/1914 complexity split).
 */
function stampSaveNodes(ctx: TopicContext, pov: string, newNodes: unknown[]): unknown[] {
  // readOldNodesForDiff already records a WARN for a genuine read failure ('corrupt'); here we
  // just fall back to an empty baseline so the edit-history stamp is never what blocks the edit
  // (unlike the BDI gate below, losing authorship attribution is recoverable; the data itself
  // isn't at risk).
  const diff = readOldNodesForDiff(ctx, pov);
  const oldNodes: unknown[] = diff.status === 'ok' ? diff.nodes : [];
  const stamped = stampNodeAuthorship(
    oldNodes as Parameters<typeof stampNodeAuthorship>[0],
    newNodes as Parameters<typeof stampNodeAuthorship>[1],
  );
  // Preserve on-disk authorship metadata for nodes this save did NOT change (t/828):
  // stampNodeAuthorship only (re)writes _edit_meta/_edit_history for added/modified nodes;
  // unchanged nodes come back verbatim from the payload, which on a desktop re-save lacks
  // the history already on disk — without this the 2nd+ save strips it.
  type NodeMeta = { id: string; _edit_meta?: unknown; _edit_history?: unknown };
  const oldById = new Map((oldNodes as NodeMeta[]).map((n) => [n.id, n]));
  let stampedCount = 0;
  let preservedCount = 0;
  for (const node of stamped as NodeMeta[]) {
    if (node._edit_meta !== undefined) stampedCount++; // stamp wrote metadata (added/modified node)
    const old = oldById.get(node.id);
    if (!old) continue;
    if (node._edit_meta === undefined && old._edit_meta !== undefined) { node._edit_meta = old._edit_meta; preservedCount++; }
    if (node._edit_history === undefined && old._edit_history !== undefined) node._edit_history = old._edit_history;
  }
  // Observability (t/828): one event per save so a future history-strip is immediately
  // visible from a flight-recorder dump.
  getGlobalRecorder()?.record({
    type: 'state.change',
    component: 'ipc-save-taxonomy',
    level: 'info',
    message: 'save.stamp',
    data: {
      pov,
      total: stamped.length,
      stampedCount,
      unchangedCount: stamped.length - stampedCount,
      preservedCount,
    },
  });
  return stamped;
}

// ── Situations BDI save-gate (t/3891, boundary guard for t/3888 — recurrence #5 class) ──
//
// The rule itself lives in ONE place — findSituationBdiViolations/validateBdiFields in
// lib/debate/taxonomyTypes.ts (t/3889), pinned to the PowerShell classifier
// Test-SituationBdiDecomposition by a parity test. This section only decides WHICH situations
// to check (changed-only, SO e/244#2 Q1) and formats the refusal — mirrors the renderer's
// utils/situationBdiGate.ts (t/3888) for the same reasoning, duplicated per-writer by design
// (route table, t/3888#5): the diffing wrapper is per-host, the rule is not.

/** Order-independent key of a node's interpretations — the deep compare behind changed-only.
 *  Mirrors renderer utils/situationBdiGate.ts's interpretationsKey exactly. */
function interpretationsKey(interpretations: unknown): string {
  return JSON.stringify(interpretations, (_key, value: unknown) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const obj = value as Record<string, unknown>;
      return Object.fromEntries(Object.keys(obj).sort().map(k => [k, obj[k]]));
    }
    return value;
  });
}

/** Situations whose interpretations changed vs `baseline`. A node absent from the baseline
 *  (new, or renamed) counts as changed (SO Q1 condition 2). Other field edits don't count —
 *  "changed" is defined over `interpretations` only (SO Q1 condition 1). */
function changedSituations(nodes: SituationNode[], baseline: Record<string, string>): SituationNode[] {
  return nodes.filter(n => baseline[n.id] !== interpretationsKey(n.interpretations));
}

/** Every failing B/D/I field of one interpretation, found by probing the shared rule one field
 *  at a time — so the error can name all of them without re-encoding the rule itself. */
function failingBdiFields(interp: unknown): string[] {
  if (typeof interp !== 'object' || interp === null) return ['belief', 'desire', 'intention'];
  const obj = interp as Record<string, unknown>;
  const valid = { belief: 'ok', desire: 'ok', intention: 'ok' };
  return (['belief', 'desire', 'intention'] as const).filter(f => validateBdiFields({ ...valid, [f]: obj[f] }) !== null);
}

/**
 * Refuse a situations save that writes a non-BDI-compliant interpretation on a CHANGED node.
 * Fail-closed per TL/SO (t/3888#2, t/3888#4): a missing baseline (ENOENT — first write) means
 * every node is new, so validate all of them and let the save proceed if they're compliant; an
 * UNREADABLE baseline (corrupt file, permission error, anything else) refuses the save outright
 * rather than silently treating "couldn't diff" as "nothing changed." Writes nothing on refusal.
 */
function guardSituationsBdiSave(ctx: TopicContext, newNodes: unknown[]): void {
  const diff = readOldNodesForDiff(ctx, 'situations');
  if (diff.status === 'corrupt') {
    throw new ActionableError({
      goal: 'Save the situations taxonomy file',
      problem: `Could not read the existing situations file to determine which situations changed: ${errorMessage(diff.err)}`,
      location: 'ipc/taxonomyHandlers.ts → save-taxonomy-file (situations BDI gate)',
      nextSteps: [
        'Inspect situations.json (or cross-cutting.json) for corruption',
        'Restore the file from backup or git history',
        'Retry the save once the existing file is readable',
      ],
      innerError: diff.err,
    });
  }
  const oldNodes = (diff.status === 'ok' ? diff.nodes : []) as SituationNode[];
  const baseline = Object.fromEntries(oldNodes.map(n => [n.id, interpretationsKey(n.interpretations)]));
  const changed = changedSituations(newNodes as SituationNode[], baseline);
  const violations = findSituationBdiViolations(changed, ctx.campKeys);
  if (violations.length === 0) return;

  const byId = new Map((newNodes as SituationNode[]).map(n => [n.id, n]));
  const lines = violations.map(v => {
    const node = byId.get(v.id);
    const fields = failingBdiFields(node?.interpretations[v.pov as keyof SituationNode['interpretations']]);
    const problem = fields.length > 0
      ? `${fields.join(', ')} ${fields.length === 1 ? 'is' : 'are'} empty or a placeholder (N/A, TBD, none…)`
      : 'is not broken into belief, desire and intention';
    return `${v.id} "${node?.label || '(no label)'}" — ${v.pov}: ${problem}`;
  });

  getGlobalRecorder()?.record({
    type: 'system.error',
    component: 'ipc-save-taxonomy',
    level: 'warn',
    message: 'save-taxonomy-file (situations): refused — non-BDI interpretation on a changed node',
    data: { violations },
  });

  throw new ActionableError({
    goal: 'Save the situations taxonomy file',
    problem: `${violations.length} changed interpretation${violations.length === 1 ? '' : 's'} aren't fully broken into belief, desire and intention:\n`
      + lines.map(l => `• ${l}`).join('\n'),
    location: 'ipc/taxonomyHandlers.ts → save-taxonomy-file (situations BDI gate)',
    nextSteps: ['Complete the listed belief/desire/intention fields, or delete the situation', 'Retry the save'],
  });
}

/** t/4369 gap 3 (this handler's caller leg): relevanceSelection.ts's per-camp label dedup
 *  writes injectionManifest.label_dedup but — same gap on the server route — nothing logged
 *  it, so a dropped twin was invisible outside a manual diff. Mirrors the analogous WARN the
 *  server's Pino-based route must add on its own leg. */
function warnOnLabelDedup(injectionManifest: Record<string, unknown> | undefined): void {
  const labelDedup = injectionManifest?.label_dedup;
  if (!Array.isArray(labelDedup) || labelDedup.length === 0) return;
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'ipc-handlers', level: 'warn',
    message: `fetch-relevant-nodes: ${labelDedup.length} label-duplicate node(s) skipped (t/4369)`,
    data: { labelDedup },
  });
}

/** t/3983: a draft's text is matched whole, in pieces when long, rather than cut as a topic query is. */
async function draftPieces(draftText: boolean | undefined, topic: string): Promise<string[] | undefined> {
  return draftText ? queryPieces(topic, { count: tokenCounter(), limit: MAX_SEQ_LENGTH }) : undefined;
}

/**
 * The embedder's own token count. When this computer's model files can't load, an estimate that errs high, so the pieces
 * still reach the embedder and its local Python fallback. Logs names only: an error's message can repeat the draft.
 */
function tokenCounter(): (text: string) => Promise<number> {
  let estimating = false;
  return async text => {
    if (!estimating) {
      try { return await countTokens(text); } catch (err) {
        estimating = true;
        const names = { errorName: (err as { name?: string }).name ?? 'Error', code: (err as { code?: unknown }).code };
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'ipc-handlers', level: 'warn',
          message: 'fetch-relevant-nodes: the model could not count tokens, estimating', data: names,
        });
        console.warn('[fetch-relevant-nodes] the model could not count tokens, estimating', names);
      }
    }
    return Math.max(Math.ceil(text.length / 3), text.match(/\w+|[^\w\s]/g)?.length ?? 0);
  };
}

/** The `.json` entries of one dictionary folder. A malformed file is skipped; a refused link throws, it is not malformed. */
function readDictionaryEntries(dir: string, names: string[]): unknown[] {
  const entries: unknown[] = [];
  for (const name of names.filter(n => n.endsWith('.json'))) {
    const text = dataFiles.read(path.join(dir, name)).toString('utf-8');
    try {
      entries.push(JSON.parse(text));
    } catch { /* telemetry — silent by design;  skip malformed */ }
  }
  return entries;
}

/** t/3329: a new topic's conflicts.json is also written by PowerShell, so the editor takes its lock. The AI topic writes as before. */
function writeConflicts(write: () => void): void | Promise<void> {
  assertTopicServed(); // t/3407: before the lock file or anything else is made in the folder
  return servedTopic().kind !== 'ai' ? withConflictLock(getConflictsDir(), write) : write();
}

/** t/3558: refuses a save over a change this window has not loaded, or null when it may write. Records why. */
function refuseStale(what: string, staleFiles: string[]): StaleSave | null {
  if (staleFiles.length === 0) return null;
  console.warn(`[save] WARN ${what} not saved: changed on disk since it was loaded: ${staleFiles.join(', ')}`);
  getGlobalRecorder()?.record({
    type: 'state.change',
    component: 'ipc-handlers',
    level: 'warn',
    message: 'save.refused_changed_on_disk',
    data: { save: what, files: staleFiles },
  });
  return { staleFiles };
}

const EDGES_FILE = 'edges.json';

export function registerTaxonomyHandlers(ctx: TopicContext): void {
  const loadedFiles = createLoadedFiles({ read: (file) => dataFiles.read(file) });
  /**
   * What makes a camp save stale: any file this window holds, edges.json included, so a change that spans files is not half written.
   * Except an edges.json that was not there when read: the page holds no links and its reload does not read again, so a file made
   * since would refuse every camp save for good. `save-edges` keeps the full check.
   */
  const staleForCampSave = (owner: number): string[] =>
    loadedFiles.changed(owner, () => getServedTaxonomyDir(), (name, wasAbsent) => !(name === EDGES_FILE && wasAbsent));
  const pathsOf = (povs: string[]): string[] => povs.map((pov) => taxonomyFilePathFor(ctx, pov, 'ipc/taxonomyHandlers.ts → pathsOf'));
  /** Read for editing. The note of what the page holds moves when the page says it uses this copy ('taxonomy-files-in-use'). */
  const loadForEdit = (owner: number, povs: string[]): unknown[] => {
    const seen = loadedFiles.snapshot(pathsOf(povs));
    const read = povs.map((pov) => readTaxonomyFileFor(ctx, pov));
    loadedFiles.offered(owner, seen);
    return read;
  };

  trustedHandle('get-taxonomy-dirs', () => {
    return getTaxonomyDirs();
  });

  trustedHandle('get-active-taxonomy-dir', () => {
    return getActiveTaxonomyDirName();
  });

  trustedHandle('set-taxonomy-dir', (_event, dirName: string) => {
    setActiveTaxonomyDir(dirName);
  });

  trustedHandle('load-taxonomy-file', (event, pov: string, opts?: { forEdit?: boolean }) => {
    return opts?.forEdit ? loadForEdit(event.sender.id, [pov])[0] : readTaxonomyFileFor(ctx, pov);
  });

  trustedHandle('load-taxonomy-files-for-edit', (event, povs: string[]) => loadForEdit(event.sender.id, povs));

  trustedHandle('taxonomy-files-in-use', (event, povs: string[]) => loadedFiles.inUse(event.sender.id, pathsOf(povs)));

  trustedHandle('save-taxonomy-file', (event, pov: string, data: unknown) => {
    const parsed = createValidPov(ctx).safeParse(pov);
    if (!parsed.success) throw new ActionableError({ goal: 'Save taxonomy file', problem: `Invalid POV: ${pov}`, location: 'ipcHandlers:save-taxonomy-file', nextSteps: ['Use a valid POV name'] });
    const stale = refuseStale(parsed.data, staleForCampSave(event.sender.id));
    if (stale) return stale;
    // Stamp _edit_meta / _edit_history before writing so desktop edits record
    // authorship just like the web server's PUT /api/taxonomy/:pov handler.
    // The renderer may send either { nodes: [...] } or a bare nodes array — handle both.
    const incoming = data as { nodes?: unknown[] };
    const newNodes: unknown[] | null = Array.isArray(incoming.nodes)
      ? incoming.nodes
      : Array.isArray(data) ? (data as unknown[]) : null;
    // t/3891: boundary guard for recurrence #5 (t/3888) — refuse a non-BDI situation
    // interpretation on a changed node before anything is written. Writes nothing on refusal.
    if (parsed.data === 'situations' && newNodes) guardSituationsBdiSave(ctx, newNodes);
    let toWrite: unknown = data;
    if (newNodes) {
      const stamped = stampSaveNodes(ctx, parsed.data, newNodes);
      if (Array.isArray(incoming.nodes)) {
        incoming.nodes = stamped;       // object form: mutate nodes in place, write the wrapper
      } else {
        toWrite = stamped;              // bare-array form: write the stamped array directly
      }
    }
    writeTaxonomyFileFor(ctx, parsed.data, toWrite);
    loadedFiles.saved(event.sender.id, () => taxonomyFilePathFor(ctx, parsed.data, 'ipc/taxonomyHandlers.ts → save-taxonomy-file'));
    // Notify all other windows to reload taxonomy data
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.webContents !== event.sender) {
        win.webContents.send('reload-taxonomy');
      }
    }
  });

  trustedHandle('load-policy-registry', () => {
    return readPolicyRegistry();
  });

  // t/4052/t/4054: review queue for pov-tag-proposals.json. Returns the FILE itself (or null when
  // absent) — never parsePovTagProposals's { ok, file } wrapper (Rosetta Stone, p/546#62). A parse
  // failure is a genuine error (the file exists and is broken), so it throws rather than returning
  // null, which is reserved for "no file yet".
  trustedHandle('load-pov-tag-proposals', () => {
    const raw = readPovTagProposals();
    if (raw === null) return null;
    const parsed = parsePovTagProposals(raw);
    if (!parsed.ok) {
      throw new ActionableError({
        goal: 'Load the POV-tag proposal review queue',
        problem: `pov-tag-proposals.json is malformed: ${parsed.problems.join('; ')}`,
        location: 'ipc/taxonomyHandlers.ts → load-pov-tag-proposals',
        nextSteps: ['Inspect pov-tag-proposals.json for corruption', 'Restore the file from git history'],
      });
    }
    return parsed.file;
  });

  // Review one decision. A refusal (conflict/invalid) is returned as a VALUE — never thrown — per
  // the p/546#62 contract; nothing is written on refusal. reviewedBy is the local desktop user
  // (os.userInfo, mirrors nodeDeleteLog.ts's local-identity fallback) — there is no server-side
  // authenticated identity on Electron.
  trustedHandle('review-pov-tag-proposal', (_event, nodeId: string, decision: ProposalDecision, expectedStatus: ProposalStatus) => {
    const raw = readPovTagProposals();
    if (raw === null) {
      throw new ActionableError({
        goal: 'Review a POV-tag proposal',
        problem: 'pov-tag-proposals.json does not exist — there is nothing to review',
        location: 'ipc/taxonomyHandlers.ts → review-pov-tag-proposal',
        nextSteps: ['Run the proposal-generation step (t/3962) before opening the review queue'],
      });
    }
    const parsed = parsePovTagProposals(raw);
    if (!parsed.ok) {
      throw new ActionableError({
        goal: 'Review a POV-tag proposal',
        problem: `pov-tag-proposals.json is malformed: ${parsed.problems.join('; ')}`,
        location: 'ipc/taxonomyHandlers.ts → review-pov-tag-proposal',
        nextSteps: ['Inspect pov-tag-proposals.json for corruption', 'Restore the file from git history'],
      });
    }
    const reviewedBy = os.userInfo().username;
    const reviewedAt = new Date().toISOString();
    const result = applyProposalDecision(parsed.file, nodeId, decision, reviewedBy, reviewedAt, expectedStatus);
    if ('refused' in result) return result;
    writePovTagProposals(result.file);
    return result;
  });

  // t/4034/t/4038: recount member_count/source_povs for the given policy ids after an editor
  // edit adds/removes a node's policy action from the registry picker (t/4034 description).
  // PI ruling e/264#29 (option a): the editor's recount never refuses on an uncommitted registry
  // — only the lock can refuse. Flow (t/4038#4, minus the dropped dirty-tree step): acquire
  // policy_actions.lock -> read registry + 4 POV files -> recountPolicyMembers -> `unchanged`
  // before any write -> write via the one serializer -> release the lock in `finally`.
  trustedHandle('recount-policy-members', async (_event, ids: string[]): Promise<RecountPolicyMembersResult> => {
    const handle = await acquirePolicyRegistryLock();
    if (!handle) {
      return { status: 'refused', reason: 'locked', updated: [] };
    }
    try {
      const rawRegistry = readPolicyRegistry();
      if (rawRegistry === null) {
        throw new ActionableError({
          goal: 'Recount policy registry member counts',
          problem: 'policy_actions.json does not exist — there is nothing to recount',
          location: 'ipc/taxonomyHandlers.ts → recount-policy-members',
          nextSteps: ['Create policy_actions.json before adding policy actions to a node'],
        });
      }
      // The topic's camp files and situations, read in order; the recount refuses a missing one (t/4034, t/3121).
      const povFiles = Object.fromEntries(policyPovFiles(ctx).map((pov) => [pov, readTaxonomyFileFor(ctx, pov) as PolicyPovFileData]));
      const { registry, updated, changed } = recountTopicPolicyMembers(ctx, rawRegistry as PolicyRegistry, povFiles, ids);
      if (!changed) {
        return { status: 'unchanged', updated: [] };
      }
      writePolicyRegistryRaw(serializePolicyRegistry(registry));
      return { status: 'written', updated };
    } finally {
      releasePolicyRegistryLock(handle);
    }
  });

  trustedHandle('load-lineage-categories', () => {
    return readLineageCategories();
  });

  trustedHandle('load-lineage-info', () => {
    return readLineageEnrichments();
  });

  const conflictRecord = (claimId: string): unknown =>
    (readAllConflictFiles() as { claim_id?: string }[]).find((c) => c.claim_id === claimId);

  trustedHandle('load-conflict-files', (event, opts?: { forEdit?: boolean }) => {
    const conflicts = readAllConflictFiles() as { claim_id?: string }[];
    if (opts?.forEdit) loadedFiles.loadedRecords(event.sender.id, conflicts.map((c) => [String(c.claim_id), c] as const));
    return conflicts;
  });

  trustedHandle('load-conflict-clusters', () => {
    return readConflictClusters();
  });

  trustedHandle('load-aggregated-cruxes', () => {
    return readAggregatedCruxes();
  });

  // Dictionary
  trustedHandle('load-dictionary', () => {
    try {
      const dictDir = path.join(getDataRootPath(), 'dictionary');
      const stdDir = path.join(dictDir, 'standardized');
      const colDir = path.join(dictDir, 'colloquial');

      // t/3290 (mirrors the server-side t/3289 WARN): a missing/empty standardized dir silently
      // blanked the Vocabulary panel with no signal. Emit a WARN recording the discriminating cause
      // (dir-missing vs empty-listing) + the RESOLVED data root, so "which root did getDataRootPath()
      // resolve to?" is answerable (the suspected Electron root cause — env not inherited at GUI launch).
      const standardized: unknown[] = [];
      if (!dataFiles.exists(stdDir)) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'ipc-handlers', level: 'warn',
          message: 'load-dictionary: standardized dir missing — returning empty (t/3290)',
          data: { dir: stdDir, cause: 'dir-missing', dataRoot: getDataRootPath() },
        });
      } else {
        const stdJson = (dataFiles.list(stdDir) ?? []).filter(f => f.endsWith('.json'));
        if (stdJson.length === 0) {
          getGlobalRecorder()?.record({
            type: 'system.error', component: 'ipc-handlers', level: 'warn',
            message: 'load-dictionary: standardized dir present but zero .json files (empty-listing) — returning empty (t/3290)',
            data: { dir: stdDir, cause: 'empty-listing' },
          });
        }
        standardized.push(...readDictionaryEntries(stdDir, stdJson));
      }

      const colloquial: unknown[] = [];
      if (!dataFiles.exists(colDir)) {
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'ipc-handlers', level: 'warn',
          message: 'load-dictionary: colloquial dir missing — returning empty (t/3290)',
          data: { dir: colDir, cause: 'dir-missing', dataRoot: getDataRootPath() },
        });
      } else {
        colloquial.push(...readDictionaryEntries(colDir, dataFiles.list(colDir) ?? []));
      }

      return { standardized, colloquial, lintViolations: [] };
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc-handlers',
        level: 'warn',
        message: 'get-conflict-definitions: failed to load conflict definition files — returning empty lists',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      return { standardized: [], colloquial: [], lintViolations: [] };
    }
  });

  trustedHandle('save-conflict-file', (event, claimId: string, data: unknown) => {
    let stale: StaleSave | null = null;
    // Compared inside the topic's conflict lock, so nothing can change the record between the check and the write.
    const done = writeConflicts(() => {
      const changed = loadedFiles.recordChanged(event.sender.id, claimId, conflictRecord(claimId));
      // Stale camp or link files refuse it too: an id rename is saved to all of them together.
      stale = refuseStale(claimId, [...staleForCampSave(event.sender.id), ...(changed ? ['conflicts.json'] : [])]);
      if (stale) return;
      writeConflictFile(claimId, data);
      loadedFiles.savedRecord(event.sender.id, claimId, conflictRecord(claimId));
    });
    return done ? done.then(() => stale ?? undefined) : stale ?? undefined;
  });

  trustedHandle('create-conflict-file', (_event, claimId: string, data: unknown) => writeConflicts(() => createConflictFile(claimId, data)));

  trustedHandle('delete-conflict-file', (_event, claimId: string) => writeConflicts(() => deleteConflictFile(claimId)));

  // Taxonomy proposal files (for batch approve UI)
  trustedHandle('list-proposals', () => {
    const proposalDir = path.join(getServedTaxonomyDir(), 'proposals');
    return (dataFiles.list(proposalDir) ?? [])
      .filter(f => f.endsWith('.json'))
      .sort()
      .reverse()
      .map(f => {
        try {
          const data = JSON.parse(dataFiles.read(path.join(proposalDir, f)).toString('utf-8'));
          return { filename: f, ...data };
        } catch (err) {
          getGlobalRecorder()?.record({
            type: 'system.error',
            component: 'ipc-handlers',
            level: 'warn',
            message: `list-proposals: failed to parse proposal file ${f} — returning error entry`,
            error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
          });
          return { filename: f, error: 'Failed to parse' };
        }
      });
  });

  trustedHandle('save-proposal', (_event, filename: string, data: unknown) => {
    const proposalDir = path.join(getServedTaxonomyDir(), 'proposals');
    if (!/^proposal-[\d-]+\.json$/.test(filename)) {
      return { error: 'Invalid proposal filename' };
    }
    const filePath = path.join(proposalDir, filename);
    writeStringAtomic(filePath, JSON.stringify(data, null, 2) + '\n', 'save-proposal');
    return { saved: true };
  });

  // t/2403: the desktop mirror of GET /api/source-card/:docId (t/2400); the renderer sends only the doc id.
  trustedHandle('get-source-card', (_event, docId: unknown) => readSourceCard(getSourcesDir(), docId));

  trustedHandle('build-node-source-index', () => {
    return buildNodeSourceIndex();
  });

  trustedHandle('build-policy-source-index', () => {
    return buildPolicySourceIndexFor(ctx);
  });

  // t/4342 — Electron leg of the per-node source-index transport trio (t/4335).
  // Matches the server's GET /api/node-source-index/:nodeId (ServerAPI, PR #3512).
  trustedHandle('get-node-sources', (_event, nodeId: string) => {
    return getNodeSources(nodeId);
  });

  // t/2512 (t/2509): per-item 'Aligned' rows, computed from the cached edges + camp nodes (never re-read per call).
  // Electron leg of GET /api/nodes/:id/aligned; unknown id -> [] with a WARN.
  const alignedFor = createAlignedItemsProvider({
    signature: () => taxonomyChangeSignature(ctx),
    readEdges: () => readEdgesFile() as { edges?: AlignedEdge[] } | null,
    readCampNodes: () => ctx.campKeys.flatMap(pov => {
      try {
        return ((readTaxonomyFileFor(ctx, pov) as { nodes?: Array<{ id: string; label?: string; category?: string }> } | null)?.nodes) ?? [];
      } catch { return []; /* telemetry — silent by design; parseJsonFile already logged the failure */ }
    }),
  });
  trustedHandle('get-aligned-items', (_event, nodeId: string) => alignedFor(nodeId));

  trustedHandle('load-edges', (event, opts?: { forEdit?: boolean }) => {
    // t/2949 defense-in-depth: return the FULL edges (rationale included) so the renderer's
    // in-memory set is COMPLETE — a whole-file save physically cannot drop what it never lost.
    // (The write-side re-merge in save-edges stays the primary, durable guard.) The former inline
    // rationale-strip here was a DUPLICATE of the server's stripEdgeRationale (the t/2945
    // duplication hazard); removing it leaves the single shared strip (lib/edges) for the server
    // list endpoint only. Mirrors the web bridge's `?include=rationale` load (web-bridge.ts:775).
    // t/3558: only the read that fills the editor's memory is noted; a panel that just looks must not hide a change from it.
    if (!opts?.forEdit) return readEdgesFile();
    const seen = loadedFiles.snapshot([path.join(getServedTaxonomyDir(), EDGES_FILE)]); // before the read
    const edges = readEdgesFile();
    loadedFiles.loaded(event.sender.id, seen);
    return edges;
  });

  trustedHandle('load-edge-detail', (_event, index: number) => {
    const data = readEdgesFile() as { edges: Record<string, unknown>[] } | null;
    if (!data?.edges) throw new ActionableError({
      goal: 'Load edge detail with rationale',
      problem: 'No edges.json found in the active taxonomy directory',
      location: 'ipcHandlers.loadEdgeDetail',
      nextSteps: [
        'Verify the data directory is configured correctly (Settings > Data Root)',
        'Check that edges.json exists in the active taxonomy directory',
      ],
    });
    if (index < 0 || index >= data.edges.length) throw new ActionableError({
      goal: 'Load edge detail with rationale',
      problem: `Edge index ${index} is out of range (0..${data.edges.length - 1})`,
      location: 'ipcHandlers.loadEdgeDetail',
      nextSteps: ['Reload the edges list to get current indices'],
    });
    return data.edges[index];
  });

  trustedHandle('update-edge-status', (_event, index: number, status: string) => {
    const data = readEdgesFile() as Record<string, unknown>;
    if (!data) throw new ActionableError({
      goal: 'Update the status of a taxonomy edge',
      problem: 'No edges.json found in the active taxonomy directory',
      location: 'ipcHandlers.updateEdgeStatus',
      nextSteps: [
        'Verify the data directory is configured correctly (Settings > Data Root)',
        'Check that edges.json exists in the active taxonomy directory',
      ],
    });
    const edges = data['edges'] as Record<string, unknown>[];
    if (index < 0 || index >= edges.length) throw new ActionableError({
      goal: 'Update the status of a taxonomy edge',
      problem: `Edge index ${index} is out of range (0..${edges.length - 1})`,
      location: 'ipcHandlers.updateEdgeStatus',
      nextSteps: [
        'Reload the edges list to get the current indices',
        'This may indicate a stale UI — try refreshing the page',
      ],
    });
    edges[index]['status'] = status;
    if (status === 'approved') {
      delete edges[index]['direction_flag'];
    }
    writeEdgesFile(data);
    return { index, status };
  });

  trustedHandle('swap-edge-direction', (_event, index: number) => {
    const data = readEdgesFile() as Record<string, unknown>;
    if (!data) throw new ActionableError({
      goal: 'Swap the direction of a taxonomy edge',
      problem: 'No edges.json found in the active taxonomy directory',
      location: 'ipcHandlers.swapEdgeDirection',
      nextSteps: [
        'Verify the data directory is configured correctly (Settings > Data Root)',
        'Check that edges.json exists in the active taxonomy directory',
      ],
    });
    const edges = data['edges'] as Record<string, unknown>[];
    if (index < 0 || index >= edges.length) throw new ActionableError({
      goal: 'Swap the direction of a taxonomy edge',
      problem: `Edge index ${index} is out of range (0..${edges.length - 1})`,
      location: 'ipcHandlers.swapEdgeDirection',
      nextSteps: [
        'Reload the edges list to get the current indices',
        'This may indicate a stale UI — try refreshing the page',
      ],
    });
    const edge = edges[index];
    const tmp = edge['source'];
    edge['source'] = edge['target'];
    edge['target'] = tmp;
    delete edge['direction_flag'];
    writeEdgesFile(data);
    return { index, source: edge['source'], target: edge['target'] };
  });

  trustedHandle('bulk-update-edges', (_event, indices: number[], status: string) => {
    const data = readEdgesFile() as Record<string, unknown>;
    if (!data) throw new ActionableError({
      goal: 'Bulk-update the status of taxonomy edges',
      problem: 'No edges.json found in the active taxonomy directory',
      location: 'ipcHandlers.bulkUpdateEdges',
      nextSteps: [
        'Verify the data directory is configured correctly (Settings > Data Root)',
        'Check that edges.json exists in the active taxonomy directory',
      ],
    });
    const edges = data['edges'] as Record<string, unknown>[];
    let updated = 0;
    for (const idx of indices) {
      if (idx >= 0 && idx < edges.length) {
        edges[idx]['status'] = status;
        updated++;
      }
    }
    writeEdgesFile(data);
    return { updated, status };
  });

  // Whole-file edge persistence for the new-edge path (t/1816/t/1822). Unlike the
  // index-based update/swap/bulk handlers above, this WRITES the entire EdgesFile,
  // so it CREATES edges.json when absent (persisting the very first edge) rather
  // than preconditioning on an existing file — requiring one would defeat the
  // new-edge purpose. It guards the incoming BODY SHAPE instead: a non-{edges:[...]}
  // payload is rejected rather than written over edges.json, mirroring the server
  // transport's PUT /api/edges 400 body guard (t/1821) so desktop and web behave
  // identically. writeEdgesFile is atomic (temp→rename).
  trustedHandle('save-edges', (event, data: unknown) => {
    if (!data || typeof data !== 'object' || !Array.isArray((data as { edges?: unknown }).edges)) {
      // Client bug (400-equivalent) — thrown before the recording catch, so a bad
      // payload doesn't flood the flight recorder (mirrors the server's 400 path).
      throw new ActionableError({
        goal: 'Persist the taxonomy edges to disk',
        problem: 'save-edges received a payload that is not a valid EdgesFile (missing an `edges` array)',
        location: 'ipcHandlers.saveEdges',
        nextSteps: [
          'Send the whole edges file as { edges: [...] }',
          'This is a renderer bug — the bridge should pass a valid EdgesFile',
        ],
      });
    }
    const stale = refuseStale('edges', loadedFiles.changed(event.sender.id, () => getServedTaxonomyDir()));
    if (stale) return stale;
    try {
      // t/2957: the editor loads the edge list rationale-stripped, then saves the WHOLE file —
      // persisting the stripped set would wipe on-disk rationale. Re-merge it from the on-disk
      // baseline first. `readEdgesFile` returns null ONLY for a genuinely absent edges.json
      // (existsSync guard) and THROWS (via parseJsonFile / readFileSync) on a corrupt or
      // unreadable file — so `== null` is a true first-write (write as-is), never a masked
      // read failure. A read/parse throw or an indistinguishable-twin refusal propagates below.
      const raw = readEdgesFile();
      const baseline = raw == null ? ABSENT_BASELINE : (raw as EdgesData);
      const merged = mergeEdgesPreservingRationale(data as EdgesData, baseline, onEdgeMergeWarn);
      writeEdgesFile(merged);
      loadedFiles.saved(event.sender.id, () => path.join(getServedTaxonomyDir(), EDGES_FILE));
    } catch (err) {
      // A merge refusal (unreadable baseline / indistinguishable twins) is already an
      // ActionableError with the precise Goal/Problem/Location/NextSteps — surface it verbatim,
      // and do NOT record it as a persist-FAILURE: it is a deliberate, self-describing refusal, not
      // a write error (the no-match tie-break case is already logged via onEdgeMergeWarn). Only a
      // raw fs error is a genuine persist failure worth the error record + generic wrap.
      if (err instanceof ActionableError) throw err;
      getGlobalRecorder()?.record({
        type: 'system.error',
        component: 'ipc-save-edges',
        level: 'error',
        message: 'Failed to persist edges.json (rationale-preserving save)',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      throw new ActionableError({
        goal: 'Persist the taxonomy edges to disk',
        problem: 'Could not write edges.json to the active taxonomy directory',
        location: 'ipcHandlers.saveEdges',
        nextSteps: [
          'Verify the data directory is configured correctly (Settings > Data Root)',
          'Check that edges.json is not locked by another process (antivirus/indexer)',
        ],
        innerError: err,
      });
    }
  });

  trustedHandle('load-synthetic-corpus', (_event, pov: string) => {
    return loadSyntheticCorpus(ctx, pov);
  });

  trustedHandle('load-synthetic-embeddings', () => {
    return loadSyntheticEmbeddings(ctx);
  });

  trustedHandle('update-synthetic-embeddings', (_event, nodeId: string, pov: string, vectors: number[][]) => {
    updateSyntheticEmbeddings(nodeId, pov, vectors);
  });

  // t/3258 (T3): fetch-relevant-nodes — main-process mirror of server routes/relevantNodes.ts.
  // Packaged Electron runs no embedded API server; the renderer reaches relevance selection via IPC.
  // Logic is field-for-field identical to the server route (parity by construction — both invoke
  // the same shared-lib assembleNodeEmbeddings + selectRelevantTaxonomy with ONNX embed cbs).
  trustedHandle('fetch-relevant-nodes', async (_event, payload: unknown) => {
    const b = (payload ?? {}) as {
      pov: string;
      topic: string;
      recentTranscript: string;
      threshold?: number;
      // t/424: optional pool sizing (chat requests the full pool). Absent = lib defaults (3 / 35).
      minPerCategory?: number;
      maxTotal?: number;
      session?: {
        anClaimEmbeddings?: ANClaimInput[];
        lineageFrame?: { cluster_id: string; label?: string }[];
        sourceType?: string;
        excludeGreatestHits?: boolean;
        greatestHitsList?: string[];
      };
      tagSelection?: TagSelection;
      localOnly?: boolean; // t/3817
      draftText?: boolean; // t/3983
    };
    const { pov, topic, recentTranscript } = b;
    // t/424: a provided pool size must be a positive integer; absent keeps the lib defaults (3 / 35).
    assertPoolSize("minPerCategory", b.minPerCategory);
    assertPoolSize("maxTotal", b.maxTotal);
    if (!ctx.campByKey(pov)) throw new Error(`Invalid or missing pov (expected ${ctx.campKeyList()}), got: ${String(pov)}`);
    if (typeof topic !== 'string' || typeof recentTranscript !== 'string') throw new Error('Missing topic/recentTranscript');

    // Corpus embed cb — BATCH, mirrors the client's api.computeEmbeddings (t/3257#22).
    // t/3817: with `localOnly`, the topic and transcript are embedded on this computer or not at all.
    const embedding = { localOnly: Boolean(b.localOnly) };
    const corpusEmbed = (texts: string[], ids?: string[]): Promise<number[][]> =>
      computeEmbeddings(texts, ids, embedding);
    // Boundary + topic-query embed cb — per-text, mirrors the client's api.computeQueryEmbedding.
    const queryEmbed = (texts: string[]): Promise<number[][]> =>
      Promise.all(texts.map(t => computeQueryEmbedding(t, embedding)));

    const povFile = readTaxonomyFileFor(ctx, pov) as { nodes?: SelectRelevantTaxonomyInput['povNodes'] };
    // t/4432: exclude superseded nodes — these are offered to the model as new selection
    // candidates (SO C1, t/4355; same rule lib/debate/taxonomyLoader.ts's loadTaxonomy applies).
    // Kept local rather than a shared lib export (p/815#5) — a cross-role contract is T1, and
    // a 1-line filter duplicated in 2 files doesn't need its own abstraction.
    const povNodes = (povFile?.nodes ?? []).filter(n => !n.superseded_by);
    const sitFile = readTaxonomyFileFor(ctx, 'situations') as { nodes?: SelectRelevantTaxonomyInput['situationNodes'] };
    const situationNodes = (sitFile?.nodes ?? []).filter(n => !n.superseded_by);
    const policyRaw = readPolicyRegistry() as { policies?: { id: string; action: string; source_povs?: string[]; status?: string }[] } | null;
    // t/3252: a merged or retired policy is not offered as a new selection candidate.
    const policyRegistry = (policyRaw?.policies ?? []).filter(p => !isRetiredPolicy(p)).map(p => ({ id: p.id, action: p.action, source_povs: p.source_povs }));
    const lineageRaw = readLineageCategories() as { mapping?: Record<string, { l2: string }> } | null;
    const lineageMapping = lineageRaw?.mapping;
    // t/3977: resolvePoverInfo returns the tag soul WHOLE when a POV tag is selected (it replaces
    // the general soul, not merges into it — t/3957#5 condition A) and falls back to the static
    // POVER_INFO entry when no tag is selected (byte-identical to today). getPovDoctrinalBoundaries
    // maps whichever soul's `boundaries.{hardcoded,softcoded}` shape (t/3966).
    const { soul } = resolvePoverInfo(pov as Exclude<SpeakerId, 'user'>, b.tagSelection);
    const doctrinalBoundaries = getPovDoctrinalBoundaries(soul);

    // Map loadSyntheticEmbeddings(ctx) ({pov,vectors}) → {nodeId: vectors[][]} for assembleNodeEmbeddings.
    const synthRaw = loadSyntheticEmbeddings(ctx);
    const synth: Record<string, number[][]> | null = synthRaw
      ? Object.fromEntries(Object.entries(synthRaw).map(([id, e]) => [id, e.vectors]))
      : null;

    const { nodeEmbeddings } = await assembleNodeEmbeddings(pov, povNodes, situationNodes, corpusEmbed, synth);

    const session = {
      anClaimEmbeddings: b.session?.anClaimEmbeddings ?? [],
      lineageFrame: b.session?.lineageFrame,
      sourceType: b.session?.sourceType,
      excludeGreatestHits: b.session?.excludeGreatestHits,
      greatestHitsList: b.session?.greatestHitsList,
    };

    const result = await selectRelevantTaxonomy({
      povNodes, situationNodes, policyRegistry, nodeEmbeddings, lineageMapping, doctrinalBoundaries,
      camps: ctx,   // t/3339: the per-camp minimum follows the open topic
      session,
      params: { pov, topic, recentTranscript, pieces: await draftPieces(b.draftText, topic), threshold: b.threshold, tagSelection: b.tagSelection, minPerCategory: b.minPerCategory, maxTotal: b.maxTotal },
      embed: queryEmbed,
    });
    warnOnLabelDedup(result.injectionManifest);
    return result;
  });

  // t/348: chat-synthetic-statements — read-only. Returns one statement text (or null) per node,
  // never vectors or corpus. Pure logic lives in ../chatSyntheticStatements.ts.
  trustedHandle('chat-synthetic-statements', async (_event, payload: unknown) => {
    const b = (payload ?? {}) as { pov: string; queryText: string; nodeIds: string[] };
    const camp = ctx.campByKey(b.pov);
    if (!camp) {
      throw new Error(`Invalid or missing pov (expected ${ctx.campKeyList()}), got: ${String(b.pov)}`);
    }
    if (typeof b.queryText !== 'string' || !Array.isArray(b.nodeIds) || !b.nodeIds.every(id => typeof id === 'string')) {
      throw new Error('Missing queryText/nodeIds (expected string and string[])');
    }
    const pov = b.pov as ChatSyntheticPov;
    // Corpus or vector load failure is fail-soft (t/348#7): every node falls back, one WARN, no throw.
    let corpus: { entries?: { node_id: string; statement: string; pruned?: boolean }[] } | null;
    let nodeVectors: Record<string, { vectors?: number[][] }>;
    try {
      corpus = loadSyntheticCorpus(ctx, camp.prefix) as typeof corpus;
      nodeVectors = loadSyntheticEmbeddings(ctx) ?? {};
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'taxonomy-handlers', level: 'warn',
        message: `chat-synthetic-statements: reason=corpus-unavailable pov=${pov} (${err instanceof Error ? err.message : String(err)})`,
      });
      return Object.fromEntries(b.nodeIds.map(id => [id, null]));
    }
    const nodeStatements = groupCorpusStatements(corpus?.entries ?? []);
    return chatSyntheticStatements(
      { pov, queryText: b.queryText, nodeIds: b.nodeIds },
      {
        embed: (texts: string[]) => Promise.all(texts.map(t => computeQueryEmbedding(t))),
        nodeStatements,
        nodeVectors,
        warn: (message: string) => {
          getGlobalRecorder()?.record({ type: 'system.error', component: 'taxonomy-handlers', level: 'warn', message });
        },
      },
    );
  });

  // t/3322: compute-attribution — main-process mirror of server routes/attribution.ts.
  // Same pure fn (computeClaimTaxonomyAttribution), same ONNX embed cbs, local corpus
  // read (readTaxonomyFile) matching fetch-relevant-nodes — both desktop-local paths stay coherent.
  trustedHandle('compute-attribution', async (_event, payload: unknown) => {
    interface AttributionClaim {
      id: string;
      embedding?: number[];
      attribution_embedding?: number[];
      /** t/3062: the camp whose view this claim restates; the claim is attributed to that camp's nodes. */
      steelman_of?: string;
      claim_taxonomy_attribution?: ClaimTaxonomyAttribution;
    }
    const b = (payload ?? {}) as { pov: string; claims: AttributionClaim[]; topN?: number };
    const { pov } = b;
    if (!ctx.campByKey(pov)) throw new Error(`Invalid or missing pov (expected ${ctx.campKeyList()}), got: ${String(pov)}`);
    if (!Array.isArray(b.claims)) throw new Error('Missing claims (expected array)');

    const corpusEmbed = (texts: string[], ids?: string[]): Promise<number[][]> =>
      computeEmbeddings(texts, ids);

    // t/3062: the speaker's camp, plus each camp a claim steelmans.
    const steelmanned = [...new Set(b.claims.map(c => c.steelman_of).filter((c): c is string => !!c && c !== pov))];
    for (const camp of steelmanned) {
      if (!ctx.campByKey(camp)) throw new Error(`Invalid steelman_of (expected ${ctx.campKeyList()}), got: ${String(camp)}`);
    }

    // t/4432: exclude superseded nodes — a claim must attribute to a live node, not a
    // historical one (SO C1, t/4355; same rule lib/debate/taxonomyLoader.ts's loadTaxonomy
    // applies). Kept local rather than a shared lib export (p/815#5) — a cross-role contract
    // is T1, and a 1-line filter duplicated in 2 files doesn't need its own abstraction.
    const liveCampNodes = (camp: string): SelectRelevantTaxonomyInput['povNodes'] =>
      ((readTaxonomyFileFor(ctx, camp) as { nodes?: SelectRelevantTaxonomyInput['povNodes'] })?.nodes ?? []).filter(n => !n.superseded_by);
    const povNodes = liveCampNodes(pov);
    const sitFile = readTaxonomyFileFor(ctx, 'situations') as { nodes?: SelectRelevantTaxonomyInput['situationNodes'] };
    const situationNodes = (sitFile?.nodes ?? []).filter(n => !n.superseded_by);
    const synthRaw = loadSyntheticEmbeddings(ctx);
    const synth: Record<string, number[][]> | null = synthRaw
      ? Object.fromEntries(Object.entries(synthRaw).map(([id, e]) => [id, e.vectors]))
      : null;

    let { nodeEmbeddings } = await assembleNodeEmbeddings(pov, povNodes, situationNodes, corpusEmbed, synth);
    const candidateNodeIds = new Set(povNodes.map((n: { id: string }) => n.id));
    for (const camp of steelmanned) {
      const campNodes = liveCampNodes(camp);
      nodeEmbeddings = { ...nodeEmbeddings, ...(await assembleNodeEmbeddings(camp, campNodes, [], corpusEmbed, synth)).nodeEmbeddings };
      for (const n of campNodes) candidateNodeIds.add(n.id);
    }

    const claims = b.claims;
    const summary = computeClaimTaxonomyAttribution(
      claims as unknown as ArgumentNetworkNode[],
      pov,
      nodeEmbeddings,
      candidateNodeIds,
      typeof b.topN === 'number' ? b.topN : undefined,
    );

    const attributions: Record<string, ClaimTaxonomyAttribution> = {};
    for (const c of claims) {
      if (c.claim_taxonomy_attribution) attributions[c.id] = c.claim_taxonomy_attribution;
    }

    return {
      attributions,
      summary: {
        attributed: summary.attributed,
        unattributed: summary.unattributed,
        missing_embedding: summary.missing_embedding,
        novel_argument: summary.novel_argument,
        decisions: summary.decisions,
      },
    };
  });

  // t/3859 (Part D of t/3852): durable local audit record for a node deletion — the renderer
  // calls this right after confirm, fail-safe on its side (see electron-bridge.ts's
  // logNodeDeletion wrapper), so a write failure here must never surface as a rejected delete.
  // Validated at the IPC boundary (structural only — see NodeDeleteLogEntrySchema) rather than
  // trusting the renderer-supplied shape; a malformed payload is WARN-recorded and dropped, not
  // written as a corrupt record (this writer has no other caller, so the renderer IS the boundary).
  trustedHandle('log-node-deletion', (_event, entry: unknown) => {
    const parsed = NodeDeleteLogEntrySchema.safeParse(entry);
    if (!parsed.success) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'node-delete-log', level: 'warn',
        message: 'log-node-deletion received a malformed entry — dropped, not written',
        data: { error: parsed.error.message },
      });
      return;
    }
    writeNodeDeleteLogEntry(parsed.data);
  });
}
