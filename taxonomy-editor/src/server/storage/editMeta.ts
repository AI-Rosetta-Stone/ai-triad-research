// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { createHash } from 'crypto';
import { getCurrentUserId } from '../security/userContext.js';
import { categoryToBdiImpact } from '../../../../lib/debate/debateTested.js';
import { refreshTestingFigures, testingFiguresAreStale } from '../../../../lib/debate/testingFigures.js';
import type { PovNode } from '../../../../lib/debate/taxonomyTypes.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';

interface NodeEditMeta {
  last_edited_by: string;
  last_edited_at: string;
  created_by?: string;
  created_at?: string;
}

interface NodeWithMeta {
  id: string;
  _edit_meta?: NodeEditMeta;
  [key: string]: unknown;
}

interface NodesById { [id: string]: NodeWithMeta }

interface NodeDiffResult {
  added: string[];
  modified: string[];
  deleted: string[];
}

interface EditHistoryEntry {
  user: string;
  timestamp: string;
  fields_changed: string[];
  summary?: string;
  source?: string;
  debate_id?: string;
  reason?: string;
}

interface TextHistoryEntry {
  date: string;
  source?: string;
  debate_id?: string;
  reason?: string;
  [key: string]: unknown;
}

const MAX_HISTORY_ENTRIES = 50;

/**
 * t/910 (t/677 item 4, Security p/93#189): no editor identity in taxonomy data. `_edit_meta` and `_edit_history`
 * live in the public data repo, so they are stamped at write time with one of a fixed set of class labels, never the
 * principal (an email for Google or Entra sign-ins). Not a pseudonym: a stable per-person tag would let readers
 * link one person's edits. Audit attribution, if ever needed, belongs in private storage.
 */
export const EDIT_LABEL_LOCAL = '_local';
export const EDIT_LABEL_WEB = 'web-editor';
export const EDIT_LABEL_ADMIN = 'admin';
const EDIT_LABELS: ReadonlySet<string> = new Set([EDIT_LABEL_LOCAL, EDIT_LABEL_WEB, EDIT_LABEL_ADMIN]);

/** The label a principal is stamped as: the desktop's '_local' stays, every hosted principal is 'web-editor'. */
export function editLabelFor(user: string): string {
  return user === '_local' ? EDIT_LABEL_LOCAL : EDIT_LABEL_WEB;
}

/** A stored or client-supplied author value, made safe: a known label stays, anything else (an email, a name) becomes
 *  'web-editor'. Applied to everything carried forward, since a client can round-trip a payload with its own history. */
function safeLabel(value: unknown): string {
  return typeof value === 'string' && EDIT_LABELS.has(value) ? value : EDIT_LABEL_WEB;
}

function safeMeta(meta: NodeEditMeta | undefined): NodeEditMeta | undefined {
  if (!meta || typeof meta !== 'object') return undefined;
  return {
    ...meta,
    last_edited_by: safeLabel(meta.last_edited_by),
    ...(meta.created_by !== undefined ? { created_by: safeLabel(meta.created_by) } : {}),
  };
}

function safeHistory(history: unknown): EditHistoryEntry[] {
  if (!Array.isArray(history)) return [];
  return history.map((h: EditHistoryEntry) => ({ ...h, user: safeLabel(h?.user) }));
}

const HASH_EXCLUDE = new Set(['_edit_meta', '_edit_history', 'confidence_history', 'priority_history', 'concession_history', 'description_history', 'label_history']);

/** JSON with object keys sorted at every depth: the same content gives the same text, and a change at any depth changes it (t/3576). */
function stableJson(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v,
  );
}

export function nodeContentHash(node: NodeWithMeta): string {
  const filtered: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) {
    if (!HASH_EXCLUDE.has(k)) filtered[k] = v;
  }
  return createHash('sha256')
    .update(stableJson(filtered)!)
    .digest('hex')
    .slice(0, 16);
}

export function diffNodes(oldNodes: NodeWithMeta[], newNodes: NodeWithMeta[]): NodeDiffResult {
  const oldMap: NodesById = {};
  for (const n of oldNodes) oldMap[n.id] = n;

  const newMap: NodesById = {};
  for (const n of newNodes) newMap[n.id] = n;

  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];

  for (const id of Object.keys(newMap)) {
    if (!oldMap[id]) {
      added.push(id);
    } else if (nodeContentHash(oldMap[id]) !== nodeContentHash(newMap[id])) {
      modified.push(id);
    }
  }

  for (const id of Object.keys(oldMap)) {
    if (!newMap[id]) deleted.push(id);
  }

  return { added, modified, deleted };
}

export function changedFields(oldNode: NodeWithMeta, newNode: NodeWithMeta): string[] {
  const fields: string[] = [];
  const allKeys = new Set([...Object.keys(oldNode), ...Object.keys(newNode)]);
  for (const k of allKeys) {
    if (HASH_EXCLUDE.has(k)) continue;
    if (stableJson(oldNode[k]) !== stableJson(newNode[k])) {
      fields.push(k);
    }
  }
  return fields.sort();
}

function restoreUnchangedStamps(node: NodeWithMeta, old: NodeWithMeta | undefined): NodeWithMeta {
  const restored: NodeWithMeta = { ...node };
  // t/3711: the stored stamps win. The page never edits them, so its copy can only be the same or older (it does not have what the last save added).
  if (old?._edit_meta !== undefined) restored._edit_meta = old._edit_meta;
  if (old?._edit_history !== undefined) restored._edit_history = old._edit_history;
  // t/910: an unchanged node still goes through the label filter, so a payload that carries an email in its stamps
  // (or an old record that has one) is rewritten before it is written.
  if (restored._edit_meta !== undefined) restored._edit_meta = safeMeta(restored._edit_meta);
  if (restored._edit_history !== undefined) restored._edit_history = safeHistory(restored._edit_history);
  return restored;
}

/** The figures are derived, so failing to work with them never fails the save; each catch records it. */
function testingFiguresWarning(nodeId: string, what: string, err: unknown) {
  const message = `Testing figures ${what} for ${nodeId}: the item's record or text history is not in the expected shape`;
  console.warn(message, (err as Error).name);
  return { type: 'system.error' as const, component: 'edit-meta', level: 'warn' as const, message, error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } };
}

/** t/3574: a changed Belief, Desire or Intention is saved with testing figures that match what is being saved. Other items are left as they are.
 *  The figures are derived, so a node they cannot be computed for is still saved, as it came, with a WARN. */
function withCurrentTestingFigures(node: NodeWithMeta, now: Date): NodeWithMeta {
  if (!categoryToBdiImpact(node.category as string)) return node;
  try {
    const copy = { ...node, graph_attributes: { ...(node.graph_attributes as object | undefined) } };
    return refreshTestingFigures(copy as unknown as PovNode, now) ? copy : node;
  } catch (err) {
    const entry = testingFiguresWarning(node.id, 'not refreshed', err);
    getGlobalRecorder()?.record(entry);
    return node;
  }
}

/** t/3574: a client holding a copy from before the last save lacks the figures that save wrote. The stored figures are carried forward while they
 *  still match the item. This runs before the diff, so a copy that only lacks them is not counted as an edit (t/3576).
 *  The same goes for a copy whose figures differ only in when they were computed (a description typed, then reverted). */
function keepStoredTestingFigures(node: NodeWithMeta, old: NodeWithMeta | undefined): NodeWithMeta {
  const stored = (old?.graph_attributes as PovNode['graph_attributes'])?.testing_figures;
  const incoming = node.graph_attributes as PovNode['graph_attributes'];
  if (!stored) return node;
  const sent = incoming?.testing_figures;
  if (sent) {
    const onlyStampDiffers = stableJson({ ...sent, computed_at: stored.computed_at }) === stableJson(stored);
    return onlyStampDiffers ? { ...node, graph_attributes: { ...incoming, testing_figures: stored } } : node;
  }
  const restored = { ...node, graph_attributes: { ...incoming, testing_figures: stored } };
  try {
    return testingFiguresAreStale(restored as unknown as PovNode) ? node : restored;
  } catch (err) {
    // t/3577: they cannot be checked, so what is on disk stays.
    const entry = testingFiguresWarning(node.id, 'kept unchecked', err);
    getGlobalRecorder()?.record(entry);
    return restored;
  }
}

function buildEditMeta(isNew: boolean, user: string, existing: NodeEditMeta | undefined, now: string): NodeEditMeta {
  return {
    last_edited_by: user,
    last_edited_at: now,
    created_by: isNew ? user : (existing?.created_by ?? user),
    created_at: isNew ? now : (existing?.created_at ?? now),
  };
}

function buildHistoryEntry(isNew: boolean, node: NodeWithMeta, oldMap: NodesById, user: string, now: string): EditHistoryEntry {
  const fields = isNew ? ['*'] : changedFields(oldMap[node.id], node);
  const entry: EditHistoryEntry = { user, timestamp: now, fields_changed: fields };

  const descHist = node.description_history as TextHistoryEntry[] | undefined;
  const labelHist = node.label_history as TextHistoryEntry[] | undefined;
  const latestText = descHist?.at(-1) ?? labelHist?.at(-1);
  if (latestText?.source && latestText.source !== 'interactive' && latestText.source !== 'initial') {
    entry.source = latestText.source;
    if (latestText.debate_id) entry.debate_id = latestText.debate_id;
    if (latestText.reason) entry.reason = latestText.reason;
  }
  return entry;
}

export function stampNodeAuthorship(
  oldNodes: NodeWithMeta[],
  newNodes: NodeWithMeta[],
  userId?: string,
): NodeWithMeta[] {
  const user = editLabelFor(userId ?? getCurrentUserId());
  const savedAt = new Date();
  const now = savedAt.toISOString();

  const oldMap: NodesById = {};
  for (const n of oldNodes) oldMap[n.id] = n;

  const incoming = newNodes.map(node => keepStoredTestingFigures(node, oldMap[node.id]));
  const { added, modified } = diffNodes(oldNodes, incoming);
  const changedIds = new Set([...added, ...modified]);

  return incoming.map(node => {
    // Unchanged node: carry forward the stored authorship metadata, whether the
    // incoming payload dropped it (t/828) or holds an older copy (t/3711).
    // Metadata is excluded from the content diff, so the node is genuinely
    // unchanged — this only restores stamps, never content.
    if (!changedIds.has(node.id)) return restoreUnchangedStamps(node, oldMap[node.id]);

    // t/3711: for an item already on disk the stored stamps win; the payload's are used only for one that is not there under this id (new, or moved).
    const existing = safeMeta(oldMap[node.id]?._edit_meta ?? node._edit_meta);
    const isNew = added.includes(node.id);
    const meta = buildEditMeta(isNew, user, existing, now);
    const historyEntry = buildHistoryEntry(isNew, node, oldMap, user, now);
    const prevHistory = safeHistory((oldMap[node.id]?._edit_history as EditHistoryEntry[] | undefined) ?? (node._edit_history as EditHistoryEntry[] | undefined));
    const newHistory = [...prevHistory, historyEntry].slice(-MAX_HISTORY_ENTRIES);

    return { ...withCurrentTestingFigures(node, savedAt), _edit_meta: meta, _edit_history: newHistory };
  });
}
