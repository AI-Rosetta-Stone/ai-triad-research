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
  type: 'chats' | 'debates' | 'opeds';
  pre: string;
  post: string;
  removedTopLevelKeys: string[];
  nestedChange: boolean;
}

export interface CleanupRecord {
  ticket: 't/940';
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

function targetsHash(targets: CleanupTarget[]): string {
  return sha(JSON.stringify([...targets].sort((a, b) => a.blob.localeCompare(b.blob)).map(t => [t.blob, t.pre, t.post])));
}

/** The cleaned bytes for a stored item, or null when the item is already clean. Pure. */
export function cleanedBytes(type: CommunityType, raw: string): { post: string; removed: string[]; nested: boolean; idempotent: boolean } | null {
  const stored = JSON.parse(raw) as Record<string, unknown>;
  const clean = projectStoredForRead(type, stored);
  if (stable(stored) === stable(clean)) return null;
  const removed = Object.keys(stored).filter(k => !(k in clean)).sort();
  const nested = Object.keys(clean).some(k => stable(stored[k]) !== stable(clean[k]));
  return { post: JSON.stringify(clean, null, 2), removed, nested, idempotent: stable(projectStoredForRead(type, clean)) === stable(clean) };
}

export async function planCleanup(store: CleanupStore): Promise<CleanupRecord> {
  const targets: CleanupTarget[] = [];
  const counts: Record<string, number> = { scanned: 0, unreadable: 0, alreadyClean: 0, notIdempotent: 0 };
  const removedKeyCounts: Record<string, number> = {};
  for (const kind of KINDS) {
    for (const f of await store.list(kind.dir)) {
      if (!f.startsWith(kind.prefix) || !f.endsWith('.json')) continue;
      counts.scanned++;
      const blob = `${kind.dir}/${f}`;
      const got = await store.read(blob);
      let c: ReturnType<typeof cleanedBytes> = null;
      let ok = got !== null;
      if (got) {
        try {
          c = cleanedBytes(kind.type, got.text);
        } catch {
          log.server.warn('communityCleanup.plan: a record could not be parsed (counted as unreadable)');
          ok = false;
        }
      }
      if (!ok || !got) { counts.unreadable++; continue; }
      if (!c) { counts.alreadyClean++; continue; }
      if (!c.idempotent) counts.notIdempotent++;
      c.removed.forEach(k => { removedKeyCounts[k] = (removedKeyCounts[k] ?? 0) + 1; });
      targets.push({ blob, type: kind.type, pre: sha(got.text), post: sha(c.post), removedTopLevelKeys: c.removed, nestedChange: c.nested });
    }
  }
  targets.sort((a, b) => a.blob.localeCompare(b.blob));
  for (const k of KINDS) counts[`targets_${k.type}`] = targets.filter(t => t.type === k.type).length;
  counts.targets = targets.length;
  counts.targetsWithNestedChange = targets.filter(t => t.nestedChange).length;
  return { ticket: 't/940', container: 'community', targets, sha256: targetsHash(targets), counts, removedKeyCounts };
}

function requireGo(record: CleanupRecord, go: string, location: string): void {
  if (targetsHash(record.targets) !== record.sha256 || record.sha256 !== go) {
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
    const c = cleanedBytes(t.type, got.text);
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

export interface PruneCounts { targets: number; versionsBefore: number; nonCurrentBefore: number; deleted: number; nonCurrentAfter: number; skippedBadListing: number; applied: boolean }

export async function pruneVersions(store: CleanupStore, record: CleanupRecord, opts: { go: string; apply: boolean }): Promise<PruneCounts> {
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
  const out: PruneCounts = { targets: record.targets.length, versionsBefore: 0, nonCurrentBefore: 0, deleted: 0, nonCurrentAfter: 0, skippedBadListing: 0, applied: opts.apply };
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
    if (!opts.apply) continue;
    for (const o of old) { await store.deleteVersion(t.blob, o.versionId); out.deleted++; }
    const after = await store.listVersions(t.blob);
    out.nonCurrentAfter += after.filter(x => !x.isCurrent).length;
    if (after.filter(x => x.isCurrent).length !== 1 || after.find(x => x.isCurrent)?.versionId !== currentId) {
      throw new ActionableError({
        goal: 'Delete the old versions of the cleaned community blobs',
        problem: 'The current version changed or went missing during the prune',
        location: 'communityCleanup.pruneVersions',
        nextSteps: ['Stop and report: do not continue the prune', 'Read the blob back and compare it with the record'],
      });
    }
  }
  if (!opts.apply) out.nonCurrentAfter = out.nonCurrentBefore;
  return out;
}
