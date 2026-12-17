// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1838 step 1: the READ-ONLY dry-run of the public-additions backfill. For every published community debate it finds the raw
 * source (the approved submission whose originalId is the debate's community_metadata.original_id), runs the same projector the
 * publish path uses (projectDebatePublicAdditions, with the published taxonomy ids) and classifies the debate. Nothing is written.
 *
 * Statuses (one per debate):
 *   already_complete   the stored item already holds every addition the source would give, and carries no degraded marker
 *   degraded_rederive  carries public_additions_degraded and the source re-derives it (the lookup was down at publish)
 *   recoverable        the source gives additions the stored item lacks
 *   no_diagnostics     a source exists but projects to nothing (stays "no data")
 *   no_source          no approved submission for it (stays "no data")
 *   ambiguous_source   several approved submissions share the original_id and project differently (not auto-recoverable)
 *   unreadable         the debate or its source could not be read or parsed
 * Output is ids, statuses, key names and byte counts only: never original_id, never content.
 */

import path from 'path';
import { log } from '../logger.js';
import type { StorageBackend } from '../storage/storageBackend.js';
import { withSanitizeBudget } from '../security/contentSanitizer.js';
import { stripSensitiveKeys } from './community.js';
import { projectDebatePublicAdditions, PUBLIC_ADDITION_KEYS, type PublishedIds } from './debatePublicAdditions.js';
import { communityDebateIdFromFile } from './debateItemFile.js';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

export type PlanStatus = 'already_complete' | 'degraded_rederive' | 'recoverable' | 'no_diagnostics' | 'no_source' | 'ambiguous_source' | 'unreadable';

export interface PublicAdditionsPlanItem {
  id: string;
  status: PlanStatus;
  /** Keys the re-derivation would add (absent from the stored item). */
  wouldAdd: string[];
  /** Bytes of each re-derived key (JSON, utf8). */
  bytes: Record<string, number>;
  degraded: boolean;
}

export interface PublicAdditionsPlan {
  items: PublicAdditionsPlanItem[];
  counts: Record<PlanStatus | 'debates', number> & { recoverableTotal: number; bytesByKey: Record<string, number> };
}

const jsonBytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v), 'utf8');

export async function readJson(backend: StorageBackend, file: string): Promise<Rec | null | 'bad'> {
  let text: string | null;
  try { text = await backend.readFile(file); } catch (err) { log.server.warn({ err: (err as Error)?.name }, 'Public additions dry-run: a blob could not be read (t/1838)'); return 'bad'; }
  if (text === null) return null;
  try { const v = JSON.parse(text) as unknown; return isRec(v) ? v : 'bad'; } catch (err) { log.server.warn({ err: (err as Error)?.name }, 'Public additions dry-run: a blob is not valid JSON (t/1838)'); return 'bad'; }
}

/** The raw debate of each approved debate submission, by originalId. A submission that cannot be read is counted, not fatal. */
export async function loadSources(backend: StorageBackend, dir: string): Promise<{ byOriginal: Map<string, Rec[]>; unreadable: number }> {
  const byOriginal = new Map<string, Rec[]>();
  let unreadable = 0;
  for (const f of (await backend.listDirectory(dir)).filter(n => /^sub-.+\.json$/.test(path.basename(n))).sort()) {
    const sub = await readJson(backend, path.join(dir, path.basename(f)));
    if (sub === null) continue;
    if (sub === 'bad') { unreadable++; continue; }
    if (sub.type !== 'debate' || sub.status !== 'approved' || typeof sub.originalId !== 'string' || !isRec(sub.data)) continue;
    const list = byOriginal.get(sub.originalId) ?? [];
    list.push(sub.data);
    byOriginal.set(sub.originalId, list);
  }
  return { byOriginal, unreadable };
}

/**
 * The publish path (sanitizeForCommunity) strips sensitive keys and runs sanitizeUserText over every string of the raw submission BEFORE
 * the projector sees it (Security p/238#120). The backfill must project the same stripped copy, or unsanitised strings would reach prod.
 */
export function publishPathCopy(raw: Rec): Rec {
  return withSanitizeBudget(() => stripSensitiveKeys(JSON.parse(JSON.stringify(raw)))) as Rec;
}

/**
 * Classifies one readable stored debate against its sources. `additions` is the re-derived content (only for the statuses that carry
 * some); the dry-run drops it, the apply (communityPublicAdditionsApply.ts) writes the keys in `item.wouldAdd`.
 */
export function classifyWithAdditions(id: string, stored: Rec, byOriginal: Map<string, Rec[]>, published: PublishedIds): { item: PublicAdditionsPlanItem; additions: Rec } {
  const blank = { id, wouldAdd: [] as string[], bytes: {} as Record<string, number>, degraded: false };
  const meta = isRec(stored.community_metadata) ? stored.community_metadata : {};
  const degraded = stored.public_additions_degraded !== undefined;
  const sources = typeof meta.original_id === 'string' ? (byOriginal.get(meta.original_id) ?? []) : [];
  const none = (status: PlanStatus): { item: PublicAdditionsPlanItem; additions: Rec } => ({ item: { ...blank, degraded, status }, additions: {} });
  if (sources.length === 0) return none('no_source');
  // The node-id filters (dominant_counterargument.node_id, an_nodes_added_ids) keep only ids present in the argument network that is SERVED,
  // which is the stored one: take it from the stored item, not from the source (Security p/238#122). Equal in the normal case.
  const projected = sources.map(s => projectDebatePublicAdditions({ ...publishPathCopy(s), argument_network: stored.argument_network }, published).additions);
  const first = JSON.stringify(projected[0]);
  if (projected.some(p => JSON.stringify(p) !== first)) return none('ambiguous_source');
  const additions = projected[0];
  const keys = PUBLIC_ADDITION_KEYS.filter(k => additions[k] !== undefined);
  if (keys.length === 0) return none('no_diagnostics');
  const wouldAdd = keys.filter(k => stored[k] === undefined);
  const bytes: Record<string, number> = {};
  for (const k of wouldAdd) bytes[k] = jsonBytes(additions[k]);
  const status: PlanStatus = degraded ? 'degraded_rederive' : wouldAdd.length > 0 ? 'recoverable' : 'already_complete';
  return { item: { id, status, wouldAdd, bytes, degraded }, additions };
}

export async function planPublicAdditionsBackfill(
  backend: StorageBackend, published: PublishedIds,
  opts: { debatesDir?: string; submissionsDir?: string } = {},
): Promise<PublicAdditionsPlan & { unreadableSubmissions: number }> {
  const debatesDir = opts.debatesDir ?? 'community/debates';
  const { byOriginal, unreadable: unreadableSubmissions } = await loadSources(backend, opts.submissionsDir ?? 'community/_submissions');
  const items: PublicAdditionsPlanItem[] = [];
  const ids = (await backend.listDirectory(debatesDir)).map(n => communityDebateIdFromFile(n)).filter((x): x is string => !!x).sort();
  for (const id of ids) {
    const stored = await readJson(backend, path.join(debatesDir, `debate-${id}.json`));
    if (stored === null) continue; // listed then gone
    if (stored === 'bad') { items.push({ id, wouldAdd: [], bytes: {}, degraded: false, status: 'unreadable' }); continue; }
    items.push(classifyWithAdditions(id, stored, byOriginal, published).item);
  }
  const counts = { debates: items.length, already_complete: 0, degraded_rederive: 0, recoverable: 0, no_diagnostics: 0, no_source: 0, ambiguous_source: 0, unreadable: 0, recoverableTotal: 0, bytesByKey: {} as Record<string, number> };
  for (const it of items) {
    counts[it.status]++;
    for (const [k, b] of Object.entries(it.bytes)) counts.bytesByKey[k] = (counts.bytesByKey[k] ?? 0) + b;
  }
  counts.recoverableTotal = counts.recoverable + counts.degraded_rederive;
  log.server.info({ debates: counts.debates, recoverable: counts.recoverableTotal }, 'Public additions backfill dry-run computed (t/1838, read-only)');
  return { items, counts, unreadableSubmissions };
}
