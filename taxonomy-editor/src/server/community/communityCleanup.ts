// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/940 item 20 (PI-approved 2026-12-01): clean the legacy community items (debates, chats, op-eds) stored before the
 * t/196 allowlist reached prod, so their owner-only fields come off the stored copies. A /data-mutation tool:
 *
 *   plan    read-only. Freezes the targets: for each item whose stored content differs from its allowlist projection,
 *           the blob name, sha256 of the stored bytes (pre), sha256 of the projected bytes (post), and the NAMES of the
 *           top-level keys removed. Never values. Emits a record whose `sha256` is the hash the TL's go binds to.
 *   apply   dry run unless `apply`. Per target: the stored bytes must still hash to `pre`, the recomputed projection
 *           must hash to `post`, then one ETag-conditional write (a concurrent change aborts that target). Then the
 *           listing indexes are removed so they rebuild from the cleaned items. Requires `go` == the record hash.
 *   verify  read-only. Every target's stored bytes hash to `post`.
 *   prune   deletes the OLD versions of exactly the targets, only if verify passes for all of them. Dry run unless `apply`.
 *
 * The projection is `projectStoredForRead`, the same code that serves reads. It keeps `community_metadata` exactly as
 * stored (owner key included) and is idempotent: a target's post projects to itself.
 */

import crypto from 'crypto';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { log } from '../logger.js';
import { projectStoredForRead, type CommunityType } from './community.js';
import { STORED } from './debatePublicAdditions.js';
import { communityPseudonym, keylessFallbackCount } from './submitterPseudonym.js';

export interface CleanupStore {
  list(dir: string): Promise<string[]>;
  read(path: string): Promise<{ text: string; etag?: string } | null>;
  /** Overwrites `path`; with an etag, only if the blob is still at it (else throws). */
  write(path: string, text: string, etag?: string): Promise<void>;
  remove(path: string): Promise<void>;
  listVersions(path: string): Promise<{ versionId: string; isCurrent: boolean }[]>;
  deleteVersion(path: string, versionId: string): Promise<void>;
}

export interface CleanupTarget {
  blob: string;
  type: 'chats' | 'debates' | 'opeds' | 'inquiries';
  pre: string;
  post: string;
  removedTopLevelKeys: string[];
  nestedChange: boolean;
}

/** 't940' (default): allowlist clean of owner-only fields. 't693-owner': move a pre-t/693 item's storage id from
 *  `submitted_by_display` to `owner_storage_id` and put the pseudonym in the display (t/1002). */
export type CleanupMode = 't940' | 't693-owner';

export interface CleanupRecord {
  ticket: 't/940' | 't/693';
  /** absent on a t/940 record */
  mode?: CleanupMode;
  container: 'community';
  targets: CleanupTarget[];
  /** sha256 of the sorted (blob, pre, post) triples: what the go binds to */
  sha256: string;
  counts: Record<string, number>;
  /** union of removed top-level key names with the number of items each was removed from */
  removedKeyCounts: Record<string, number>;
}

const KINDS = [
  { type: 'chats', dir: 'community/chats', prefix: 'chat-' },
  { type: 'debates', dir: 'community/debates', prefix: 'debate-' },
  { type: 'opeds', dir: 'community/opeds', prefix: 'oped-' },
  { type: 'inquiries', dir: 'community/inquiries', prefix: 'inquiry-' },
] as const;
const INDEX_DIRS = ['community/chats', 'community/debates', 'community/opeds', 'community/inquiries'] as const;

const sha = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/** JSON with object keys sorted at every depth, so two equal values compare equal whatever their key order. */
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().map(k => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

function targetsHash(targets: CleanupTarget[], mode: CleanupMode = 't940'): string {
  const triples = [...targets].sort((a, b) => a.blob.localeCompare(b.blob)).map(t => [t.blob, t.pre, t.post]);
  // The mode is bound into the hash for the new mode only, so a t/940 record keeps its hash.
  return sha(JSON.stringify(mode === 't940' ? triples : [mode, triples]));
}

/** The cleaned bytes for a stored item, or null when the item is already clean. Pure. */
export function cleanedBytes(type: CommunityType, raw: string, mode: CleanupMode = 't940'): { post: string; removed: string[]; nested: boolean; idempotent: boolean } | null {
  if (mode === 't693-owner') return ownerRewrittenBytes(raw);
  const stored = JSON.parse(raw) as Record<string, unknown>;
  const clean = projectStoredForRead(type, stored, STORED); // re-reading our own blob: a stored manifest is kept as stored (t/1837)
  if (stable(stored) === stable(clean)) return null;
  const removed = Object.keys(stored).filter(k => !(k in clean)).sort();
  const nested = Object.keys(clean).some(k => stable(stored[k]) !== stable(clean[k]));
  return { post: JSON.stringify(clean, null, 2), removed, nested, idempotent: stable(projectStoredForRead(type, clean, STORED)) === stable(clean) };
}

/** The shape of a stored pseudonym: the fixed word, alone or with the 8 hex of the keyed form. */
const ALREADY_PSEUDONYM = /^Contributor(-[0-9a-f]{8})?$/;

/**
 * t/1002: an item published before t/693 has no `owner_storage_id` and its `submitted_by_display` is the storage id.
 * Post: the id moves to `owner_storage_id` (the server-only owner key, stripped on every read) and the display becomes
 * the keyed pseudonym. Nothing else changes. Already-owned items and items with no display return null, so a second
 * run is a no-op. Needs the pseudonym key: without it the fixed word would be stored for every item, so it throws.
 * The post bytes depend on that key; the plan and the apply must run with the same installed secret.
 */
export function ownerRewrittenBytes(raw: string): { post: string; removed: string[]; nested: boolean; idempotent: boolean } | null {
  const stored = JSON.parse(raw) as Record<string, unknown>;
  const meta = stored.community_metadata;
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return null;
  const m = meta as Record<string, unknown>;
  if (typeof m.owner_storage_id === 'string' && m.owner_storage_id !== '') return null;
  if (typeof m.submitted_by_display !== 'string' || m.submitted_by_display === '') return null;
  // SO condition 1 (t/1002#7): a display that is already a pseudonym (a post-t/693 item that lacks the owner key, or one
  // published keyless as the fixed word) is not a storage id; moving it into owner_storage_id would corrupt the owner key.
  if (ALREADY_PSEUDONYM.test(m.submitted_by_display)) return null;
  const before = keylessFallbackCount();
  const pseudonym = communityPseudonym(m.submitted_by_display);
  if (keylessFallbackCount() !== before) {
    throw new ActionableError({
      goal: 'Rewrite the owner key of a pre-t/693 community item',
      problem: 'The pseudonym key (anon-session-hmac) is not installed, so every display would become the fixed word',
      location: 'communityCleanup.ownerRewrittenBytes',
      nextSteps: ['Run with the anon-session-hmac secret installed, as the server has it'],
    });
  }
  const post = { ...stored, community_metadata: { ...m, owner_storage_id: m.submitted_by_display, submitted_by_display: pseudonym } };
  const text = JSON.stringify(post, null, 2);
  return { post: text, removed: [], nested: true, idempotent: ownerRewrittenBytes(text) === null };
}

type PlanOne = { kind: 'unreadable' } | { kind: 'clean' } | { kind: 'target'; target: CleanupTarget; idempotent: boolean };

async function planOne(store: CleanupStore, type: CleanupTarget['type'], blob: string, mode: CleanupMode): Promise<PlanOne> {
  const got = await store.read(blob);
  if (!got) return { kind: 'unreadable' };
  let c: ReturnType<typeof cleanedBytes>;
  try {
    c = cleanedBytes(type, got.text, mode);
  } catch (err) {
    if (err instanceof ActionableError) throw err; // e.g. the pseudonym key is missing: stop the plan, do not count it
    log.server.warn('communityCleanup.plan: a record could not be parsed (counted as unreadable)');
    return { kind: 'unreadable' };
  }
  if (!c) return { kind: 'clean' };
  return { kind: 'target', idempotent: c.idempotent, target: { blob, type, pre: sha(got.text), post: sha(c.post), removedTopLevelKeys: c.removed, nestedChange: c.nested } };
}

export async function planCleanup(store: CleanupStore, mode: CleanupMode = 't940'): Promise<CleanupRecord> {
  const targets: CleanupTarget[] = [];
  const counts: Record<string, number> = { scanned: 0, unreadable: 0, alreadyClean: 0, notIdempotent: 0 };
  const removedKeyCounts: Record<string, number> = {};
  const kinds = KINDS.filter(k => mode !== 't940' || k.type !== 'inquiries'); // t/940 never covered inquiries
  for (const kind of kinds) {
    for (const f of await store.list(kind.dir)) {
      if (!f.startsWith(kind.prefix) || !f.endsWith('.json') || f.endsWith('-glossary.json') || f.endsWith('-diagnostics.json')) continue; // the admin glossary file is not an item (t/2161#26)
      counts.scanned++;
      const r = await planOne(store, kind.type, `${kind.dir}/${f}`, mode);
      if (r.kind === 'unreadable') { counts.unreadable++; continue; }
      if (r.kind === 'clean') { counts.alreadyClean++; continue; }
      if (!r.idempotent) counts.notIdempotent++;
      r.target.removedTopLevelKeys.forEach(k => { removedKeyCounts[k] = (removedKeyCounts[k] ?? 0) + 1; });
      targets.push(r.target);
    }
  }
  targets.sort((a, b) => a.blob.localeCompare(b.blob));
  for (const k of kinds) counts[`targets_${k.type}`] = targets.filter(t => t.type === k.type).length;
  counts.targets = targets.length;
  counts.targetsWithNestedChange = targets.filter(t => t.nestedChange).length;
  return { ticket: mode === 't940' ? 't/940' : 't/693', ...(mode === 't940' ? {} : { mode }), container: 'community', targets, sha256: targetsHash(targets, mode), counts, removedKeyCounts };
}

function requireGo(record: CleanupRecord, go: string, location: string): void {
  if (targetsHash(record.targets, record.mode) !== record.sha256 || record.sha256 !== go) {
    throw new ActionableError({
      goal: 'Run the t/940 community cleanup',
      problem: 'The go hash does not match the frozen record (or the record was edited)',
      location,
      nextSteps: ['Pass --go with the record hash the TL authorised', 'Re-freeze with the plan mode if the record changed'],
    });
  }
}

export interface ApplyCounts { targets: number; wouldWrite: number; written: number; preMismatch: number; postMismatch: number; missing: number; conflict: number; indexesRemoved: number; applied: boolean }

export async function applyCleanup(store: CleanupStore, record: CleanupRecord, opts: { go: string; apply: boolean }): Promise<ApplyCounts> {
  requireGo(record, opts.go, 'communityCleanup.applyCleanup');
  const out: ApplyCounts = { targets: record.targets.length, wouldWrite: 0, written: 0, preMismatch: 0, postMismatch: 0, missing: 0, conflict: 0, indexesRemoved: 0, applied: opts.apply };
  for (const t of record.targets) {
    const got = await store.read(t.blob);
    if (!got) { out.missing++; continue; }
    if (sha(got.text) !== t.pre) { out.preMismatch++; continue; }
    const c = cleanedBytes(t.type, got.text, record.mode);
    if (!c || sha(c.post) !== t.post) { out.postMismatch++; continue; }
    out.wouldWrite++;
    if (!opts.apply) continue;
    try {
      await store.write(t.blob, c.post, got.etag);
      out.written++;
    } catch {
      log.server.warn('communityCleanup.apply: a conditional write failed (counted as conflict; the blob changed or the write was refused)');
      out.conflict++;
    }
  }
  if (opts.apply && out.written > 0) {
    for (const d of INDEX_DIRS) {
      try { await store.remove(`${d}/_index.json`); out.indexesRemoved++; } catch { log.server.warn('communityCleanup.apply: an index file could not be removed (it rebuilds on a count change or version bump)'); }
    }
  }
  return out;
}

export interface VerifyCounts { targets: number; matchPost: number; notPost: number; missing: number }

export async function verifyCleanup(store: CleanupStore, record: CleanupRecord): Promise<VerifyCounts> {
  const out: VerifyCounts = { targets: record.targets.length, matchPost: 0, notPost: 0, missing: 0 };
  for (const t of record.targets) {
    const got = await store.read(t.blob);
    if (!got) out.missing++; else if (sha(got.text) === t.post) out.matchPost++; else out.notPost++;
  }
  return out;
}

export interface PrunePlanEntry { blob: string; versionIds: string[] }
export interface PruneCounts {
  targets: number; versionsBefore: number; nonCurrentBefore: number; deleted: number; nonCurrentAfter: number; skippedBadListing: number; applied: boolean;
  /** sha256 of the sorted (blob, versionIds) list of what would be deleted: the frozen prune plan (t/1002) */
  planSha256: string;
  /** per blob: how many old versions would be deleted (counts only, no ids) */
  perBlob: Record<string, number>;
  /** the full plan, only when `printPlan` is set (version ids are not secret) */
  plan?: PrunePlanEntry[];
}

function prunePlanHash(plan: PrunePlanEntry[]): string {
  const sorted = [...plan].sort((a, b) => a.blob.localeCompare(b.blob)).map(p => [p.blob, [...p.versionIds].sort()]);
  return sha(JSON.stringify(sorted));
}

export async function pruneVersions(store: CleanupStore, record: CleanupRecord, opts: { go: string; apply: boolean; printPlan?: boolean; planSha?: string }): Promise<PruneCounts> {
  requireGo(record, opts.go, 'communityCleanup.pruneVersions');
  const v = await verifyCleanup(store, record);
  if (v.matchPost !== v.targets) {
    throw new ActionableError({
      goal: 'Delete the old versions of the cleaned community blobs',
      problem: `Only ${v.matchPost} of ${v.targets} current blobs match the cleaned content`,
      location: 'communityCleanup.pruneVersions',
      nextSteps: ['Run verify and fix the mismatching blobs first', 'Old versions are deleted only after a clean read-back'],
    });
  }
  const out: PruneCounts = { targets: record.targets.length, versionsBefore: 0, nonCurrentBefore: 0, deleted: 0, nonCurrentAfter: 0, skippedBadListing: 0, applied: opts.apply, planSha256: '', perBlob: {} };
  // Pass 1 (read-only): list every target and freeze what would be deleted.
  const plan: (PrunePlanEntry & { currentId: string })[] = [];
  for (const t of record.targets) {
    const versions = await store.listVersions(t.blob);
    const current = versions.filter(x => x.isCurrent);
    // SO and TL, t/940: delete only when the listing shows exactly one current version, and never that one.
    // Anything else is skipped with a WARN and counted, so the run is visibly incomplete, never destructive.
    if (current.length !== 1) {
      log.server.warn('communityCleanup.prune: a version listing does not have exactly one current version (that blob was skipped; nothing deleted for it)');
      out.skippedBadListing++;
      continue;
    }
    const currentId = current[0].versionId;
    const old = versions.filter(x => !x.isCurrent && x.versionId !== currentId);
    out.versionsBefore += versions.length;
    out.nonCurrentBefore += old.length;
    out.perBlob[t.blob] = old.length;
    plan.push({ blob: t.blob, versionIds: old.map(o => o.versionId), currentId });
  }
  out.planSha256 = prunePlanHash(plan);
  if (opts.printPlan) out.plan = plan.map(p => ({ blob: p.blob, versionIds: p.versionIds }));
  if (!opts.apply) { out.nonCurrentAfter = out.nonCurrentBefore; return out; }
  // t/1002: an owner-rewrite prune deletes only what the frozen, reviewed plan listed.
  if (record.mode === 't693-owner' && opts.planSha !== out.planSha256) {
    throw new ActionableError({
      goal: 'Delete the old versions of the cleaned community blobs',
      problem: 'The prune plan hash does not match the reviewed plan (or none was given); nothing was deleted',
      location: 'communityCleanup.pruneVersions',
      nextSteps: ['Re-run the dry run, have the new plan hash reviewed, and pass it as --plan-sha', 'A blob gained or lost versions since the plan was frozen'],
    });
  }
  // Pass 2: delete.
  for (const p of plan) {
    for (const id of p.versionIds) { await store.deleteVersion(p.blob, id); out.deleted++; }
    const after = await store.listVersions(p.blob);
    out.nonCurrentAfter += after.filter(x => !x.isCurrent).length;
    if (after.filter(x => x.isCurrent).length !== 1 || after.find(x => x.isCurrent)?.versionId !== p.currentId) {
      throw new ActionableError({
        goal: 'Delete the old versions of the cleaned community blobs',
        problem: 'The current version changed or went missing during the prune',
        location: 'communityCleanup.pruneVersions',
        nextSteps: ['Stop and report: do not continue the prune', 'Read the blob back and compare it with the record'],
      });
    }
  }
  return out;
}
