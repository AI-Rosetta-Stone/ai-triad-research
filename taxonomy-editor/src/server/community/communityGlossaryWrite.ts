// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/1608 (t/1607): the one write path for the glossary backfill of PUBLISHED community debates, and the read-only inventory
 * that feeds it. Agreed with Debate Engine (p/340#8-10): Debate Engine builds the content and the apply loop; this module owns
 * the item write, so there is exactly one place that touches a published community blob.
 *
 *   transcriptSha(transcript)   the match key between a community copy and a local debate (and the frozen t/1535 output).
 *   planCommunityGlossary(...)  READ-ONLY inventory: one record per published debate, nothing written.
 *   setCommunityDebateGlossary  compare-and-swap write of the item's top-level `glossary`, nothing else changed.
 *
 * Why the raw item: the stored community file is the session shape and may still hold owner-only keys from before the t/196
 * allowlist (t/940). The write reads the RAW JSON, sets `glossary`, and writes the whole object back, never the projected form.
 * updated_at and community_metadata are untouched (the listing sorts on updated_at; the listing index holds no glossary and
 * validates by file count, which an in-place overwrite does not change, so there is no index to invalidate).
 */

import path from 'path';
import crypto from 'crypto';
import { isDeepStrictEqual } from 'util';
import type { StorageBackend } from '../storage/storageBackend.js';
import { assertSafeId } from '../storage/fileIO.js';
import { ActionableError } from '../../../../lib/debate/errors.js';
import { validateDebateGlossary } from '../../../../lib/debate/debateGlossary.js';
import { getGlobalRecorder } from '../../../../lib/flight-recorder/index.js';
import { log } from '../logger.js';
import { communityDirAndPrefix, readCommunityFileWithVersion } from './community.js';
import { projectSessionGlossary } from './argumentNetworkProjection.js';

const CAS_MAX_ATTEMPTS = 3;

/**
 * sha256 (lower-case hex) of the transcript's identity, serialised exactly as
 *   JSON.stringify(transcript.map(e => [id, speaker, content]))
 * where each of the three is the entry's string value or null (a missing or non-string field is null), `content` has CRLF and
 * lone CR turned into LF and is otherwise untouched (no trim), and a non-array transcript is the empty array. Entry order and
 * count are part of the key. The community projection (projectTranscriptEntry) keeps id, speaker and content verbatim and keeps
 * every object entry, so the hash of a community copy equals the hash of the local debate it was published from.
 */
export function transcriptSha(transcript: unknown): string {
  const triples = (Array.isArray(transcript) ? transcript : []).map((raw) => {
    const e = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const s = (v: unknown): string | null => (typeof v === 'string' ? v : null);
    const content = s(e.content);
    return [s(e.id), s(e.speaker), content === null ? null : content.replace(/\r\n?/g, '\n')];
  });
  return crypto.createHash('sha256').update(JSON.stringify(triples)).digest('hex');
}

export interface CommunityGlossaryPlanItem {
  /** The community id (the blob is community/debates/debate-<id>.json). */
  id: string;
  /** community_metadata.approved_at: when it was published. */
  approved_at: string | null;
  /** community_metadata.original_id: the pre-share UUID, i.e. the local debate id. Private: the public read strips it. */
  original_id: string | null;
  transcriptSha: string;
  transcriptLength: number;
  hasGlossary: boolean;
  /** True when the raw blob equals JSON.stringify(JSON.parse(raw), null, 2): the write re-serialises the whole object, so a false here
   *  means the write would also reformat the blob (content is still checked equal-minus-glossary after the write). */
  roundTrips: boolean;
  /** The blob version read: pass it back as `expectedVersion` so the write only lands on exactly this content. */
  version: string;
}

export interface CommunityGlossaryPlan {
  items: CommunityGlossaryPlanItem[];
  /** Files that could not be used, by community id (never content). */
  unreadable: { id: string; reason: 'not_json' | 'no_id' | 'read_error' }[];
  counts: { files: number; planned: number; withGlossary: number; withoutGlossary: number; unreadable: number; nonRoundTrip: number };
}

function communityDebateIdFromFile(file: string): string | null {
  const m = /^debate-(.+)\.json$/.exec(file);
  return m && !m[1].endsWith('-glossary') ? m[1] : null; // the admin glossary file sits beside the items and is not one
}

/** READ-ONLY. Lists the published community debates and returns, per item, what the backfill needs. Writes nothing. */
export async function planCommunityGlossary(backend: StorageBackend, opts: { dir?: string } = {}): Promise<CommunityGlossaryPlan> {
  const dir = opts.dir ?? communityDirAndPrefix('debates').dir;
  const files = (await backend.listDirectory(dir)).map(communityDebateIdFromFile).filter((id): id is string => id !== null);
  const items: CommunityGlossaryPlanItem[] = [];
  const unreadable: CommunityGlossaryPlan['unreadable'] = [];
  for (const id of files.sort()) {
    let read: { content: string; version: string } | null;
    try { read = await readCommunityFileWithVersion(backend, path.join(dir, `debate-${id}.json`)); } catch (err) {
      log.server.warn({ id, err: String(err).slice(0, 120) }, 'Glossary backfill plan: a community debate could not be read; listed as unreadable (t/1608)');
      unreadable.push({ id, reason: 'read_error' });
      continue;
    }
    if (read === null) continue; // listed then gone
    let item: Record<string, unknown>;
    try { item = JSON.parse(read.content) as Record<string, unknown>; } catch {
      log.server.warn({ id }, 'Glossary backfill plan: a community debate is not valid JSON; listed as unreadable (t/1608)');
      unreadable.push({ id, reason: 'not_json' });
      continue;
    }
    const meta = (item.community_metadata && typeof item.community_metadata === 'object' ? item.community_metadata : {}) as Record<string, unknown>;
    items.push({
      id,
      approved_at: typeof meta.approved_at === 'string' ? meta.approved_at : null,
      original_id: typeof meta.original_id === 'string' ? meta.original_id : null,
      transcriptSha: transcriptSha(item.transcript),
      transcriptLength: Array.isArray(item.transcript) ? item.transcript.length : 0,
      hasGlossary: item.glossary !== undefined && item.glossary !== null,
      roundTrips: JSON.stringify(item, null, 2) === read.content,
      version: read.version,
    });
  }
  const withGlossary = items.filter(i => i.hasGlossary).length;
  return { items, unreadable, counts: { files: files.length, planned: items.length, withGlossary, withoutGlossary: items.length - withGlossary, unreadable: unreadable.length, nonRoundTrip: items.filter(i => !i.roundTrips).length } };
}

/**
 * READ-ONLY. The raw stored items for the given community ids, exactly as read (so a pass that generates a glossary sees the same
 * transcript and topic the write will be checked against). Ids that are unsafe or have no item are returned in `missing`, never
 * thrown. Nothing is written.
 */
export async function readRawCommunityDebates(
  backend: StorageBackend, ids: readonly string[], opts: { dir?: string } = {},
): Promise<{ items: { id: string; raw: string; version: string }[]; missing: string[] }> {
  const dir = opts.dir ?? communityDirAndPrefix('debates').dir;
  const items: { id: string; raw: string; version: string }[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    try { assertSafeId(id, 'community id'); } catch (err) {
      log.server.warn({ err: String(err).slice(0, 80) }, 'Glossary backfill export: an unsafe community id was skipped and listed as missing (t/1608)');
      missing.push(id);
      continue;
    }
    const read = await readCommunityFileWithVersion(backend, path.join(dir, `debate-${id}.json`));
    if (read === null) missing.push(id); else items.push({ id, raw: read.content, version: read.version });
  }
  return { items, missing };
}

/**
 * Rollback write: puts the EXACT prior bytes of a community debate back, compare-and-swap. `expectedVersion` is the version the item
 * must be at now (the version the apply wrote); if the item is gone, or is at any other version (a later edit, a re-publish), this
 * throws an ActionableError with code 'restore_conflict' and writes nothing, so a rollback can never overwrite a later edit. Returns
 * the version of the restored blob. The bytes are written as given: no parse, no re-serialisation.
 */
export async function restoreCommunityDebateRaw(
  backend: StorageBackend, communityId: string, raw: string, expectedVersion: string, opts: { dir?: string } = {},
): Promise<{ version: string }> {
  assertSafeId(communityId, 'community id');
  const filePath = path.join(opts.dir ?? communityDirAndPrefix('debates').dir, `debate-${communityId}.json`);
  const refuse = (problem: string): ActionableError => Object.assign(new ActionableError({
    goal: 'Restore a community debate to its prior bytes',
    problem: `${problem} (community debate ${communityId})`,
    location: 'server/community/communityGlossaryWrite.ts -> restoreCommunityDebateRaw',
    nextSteps: ['Re-read the item; if a later edit is intended, leave it and record that this item was not restored'],
  }), { code: 'restore_conflict' });
  const current = await readCommunityFileWithVersion(backend, filePath);
  if (current === null) throw refuse('The item no longer exists');
  if (current.version !== expectedVersion) throw refuse('The item is no longer at the version the apply wrote');
  try {
    const written = await backend.writeFile(filePath, raw, { baseSha: expectedVersion });
    log.server.info({ id: communityId }, 'Community debate restored to its prior bytes (t/1639)');
    return { version: written.version };
  } catch (err) {
    log.server.warn({ id: communityId, code: (err as { code?: string }).code }, 'Community debate restore did not land (t/1639)');
    if ((err as { code?: string }).code === 'WRITE_CONFLICT') throw refuse('A concurrent write moved the item');
    throw writeFailed(communityId, err);
  }
}

export type SetGlossaryResult =
  | { outcome: 'written'; priorVersion: string; newVersion: string;
      /** The exact bytes the item held before the write: apply saves them per item (outside C:/tmp) as the rollback source. */
      priorRaw: string;
      /** After the write the item was re-read: true when everything except `glossary` is deep-equal to before and `glossary` is what was stored. */
      verified: boolean }
  | { outcome: 'skipped'; reason: 'not_found' | 'conflict' | 'has_glossary' | 'invalid'; issues?: string[] };

export interface SetGlossaryOptions {
  /** The version (from the plan) the item must still be at. Pinned: a different version is 'conflict', never retried. */
  expectedVersion?: string;
  /** Replace a glossary the item already carries. Default false: 'has_glossary'. */
  overwrite?: boolean;
  /** Test and CLI override of the community debates directory. */
  dir?: string;
}

type Skip = Extract<SetGlossaryResult, { outcome: 'skipped' }>;
const skip = (reason: Skip['reason'], issues?: string[]): Skip => ({ outcome: 'skipped', reason, ...(issues ? { issues } : {}) });

/** The reasons to leave the item alone, or the validated glossary to write. Pure apart from a WARN. */
function precheck(
  id: string, current: { content: string; version: string }, glossary: unknown, opts: SetGlossaryOptions,
): Skip | { item: Record<string, unknown>; glossary: unknown; entries: number } {
  if (opts.expectedVersion !== undefined && current.version !== opts.expectedVersion) {
    log.server.warn({ id }, 'Glossary backfill: the item changed since the plan (re-published or edited); skipped (t/1608)');
    return skip('conflict');
  }
  const item = JSON.parse(current.content) as Record<string, unknown>;
  if (!opts.overwrite && item.glossary !== undefined && item.glossary !== null) return skip('has_glossary');
  const checked = validateDebateGlossary(glossary, { transcriptLength: Array.isArray(item.transcript) ? item.transcript.length : 0 });
  if (!checked.ok) return skip('invalid', checked.issues.map(i => `${i.field}: ${i.message}`));
  // The shape the submit path stores (projectSessionGlossary): schema_version, debate_id and the entries narrowed to the public
  // keys (no approved_by, model, prompt_version, suppressed). debate_id is the COMMUNITY id, the value the public GET reports.
  const stored = projectSessionGlossary({ ...checked.glossary, debate_id: id });
  if (!stored) return skip('invalid', ['glossary: could not be narrowed to the public shape']);
  return { item, glossary: stored, entries: stored.entries.length };
}

/** Re-read after the write: everything but `glossary` equals the item as it was, and `glossary` is what was stored. */
async function verifyWritten(backend: StorageBackend, filePath: string, before: Record<string, unknown>, stored: unknown): Promise<boolean> {
  const after = await readCommunityFileWithVersion(backend, filePath);
  if (after === null) return false;
  const { glossary: afterGlossary, ...afterRest } = JSON.parse(after.content) as Record<string, unknown>;
  const { glossary: _beforeGlossary, ...beforeRest } = before;
  return isDeepStrictEqual(afterRest, beforeRest) && isDeepStrictEqual(afterGlossary, stored);
}

/** A failed write that is not a CAS conflict: recorded, then an ActionableError with no storage detail. */
function writeFailed(id: string, err: unknown): ActionableError {
  getGlobalRecorder()?.record({
    type: 'system.error', component: 'community', level: 'error', message: 'Community glossary backfill write failed (not a CAS conflict)',
    error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
  });
  return new ActionableError({
    goal: 'Write a glossary onto a published community debate',
    problem: `The write for community debate ${id} failed: ${(err as Error).name ?? 'Error'}`,
    location: 'server/community/communityGlossaryWrite.ts -> setCommunityDebateGlossary',
    nextSteps: ['Retry; if it persists, check storage health and the account role on the community container'],
  });
}

/**
 * Compare-and-swap write of a published community debate's top-level `glossary`, stored in the submit path's narrowed public shape
 * (see precheck) with debate_id = the community id. The four skip reasons are returned, never
 * thrown; a storage failure throws an ActionableError. Validates with the shared validateDebateGlossary against the item's own
 * transcript length. Sets ONLY `glossary`; the rest of the raw object is written back as read. Writes with { baseSha: version }.
 * Without `expectedVersion` a WRITE_CONFLICT re-reads and retries (up to 3 attempts); with it, a conflict is 'conflict'.
 */
export async function setCommunityDebateGlossary(
  backend: StorageBackend, communityId: string, glossary: unknown, opts: SetGlossaryOptions = {},
): Promise<SetGlossaryResult> {
  assertSafeId(communityId, 'community id');
  const filePath = path.join(opts.dir ?? communityDirAndPrefix('debates').dir, `debate-${communityId}.json`);
  for (let attempt = 0; attempt < CAS_MAX_ATTEMPTS; attempt++) {
    const current = await readCommunityFileWithVersion(backend, filePath);
    if (current === null) return skip('not_found');
    const checked = precheck(communityId, current, glossary, opts);
    if ('outcome' in checked) return checked;
    const before = JSON.parse(current.content) as Record<string, unknown>;
    checked.item.glossary = checked.glossary;
    try {
      const written = await backend.writeFile(filePath, JSON.stringify(checked.item, null, 2), { baseSha: current.version });
      let verified = false;
      try { verified = await verifyWritten(backend, filePath, before, checked.glossary); } catch (err) {
        // The write landed: a failed read-back is reported as verified:false (so apply stops and restores from priorRaw after a re-read),
        // never as a failed write that a retry would repeat.
        log.server.warn({ id: communityId, err: String(err).slice(0, 120) }, 'Glossary backfill: the read-back after the write failed; reporting verified:false (t/1608)');
      }
      if (!verified) log.server.warn({ id: communityId }, 'Glossary backfill: the written item did not verify equal-minus-glossary; restore from priorRaw (t/1608)');
      log.server.info({ id: communityId, entries: checked.entries, verified }, 'Community debate glossary written (t/1608)');
      return { outcome: 'written', priorVersion: current.version, newVersion: written.version, priorRaw: current.content, verified };
    } catch (err) {
      if ((err as { code?: string }).code !== 'WRITE_CONFLICT') throw writeFailed(communityId, err);
      if (opts.expectedVersion !== undefined) {
        log.server.warn({ id: communityId }, 'Glossary backfill: a concurrent write moved the item; skipped (t/1608)');
        return skip('conflict');
      }
      log.server.warn({ id: communityId, attempt: attempt + 1 }, 'Glossary backfill: write conflict; re-reading and retrying (t/1608)');
    }
  }
  return skip('conflict');
}
