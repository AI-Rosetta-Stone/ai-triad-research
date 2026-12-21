// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2615 step 2 (TL ruling t/2615#6, Security's field list t/2615#8): give the PUBLISHED community debates the `metadata.my_claims` that the submit-time projection dropped
 * before t/2617 (#7928). Pure logic over injected reads; the CLI wires the community container. No model call: $0.
 *
 * The private source of a published debate is the raw `data` of its APPROVED submission (`community/_submissions/sub-*.json`, type 'debate', `originalId` equal to the item's
 * `community_metadata.original_id`), the same source the t/1838 backfill reads. For each transcript entry of the item, matched by `id`, the planned value is
 * `projectMyClaims(<the entry's metadata.my_claims in the sanitised copy of the source>)`: the EXPORTED function Community added (argumentNetworkProjection.ts), imported, never copied
 * (Security t/2615#8 rule 5). The source is read through `publishPathCopy` (stripSensitiveKeys + sanitizeUserText, as a new submit would), so an old item cannot publish more than a new one.
 *
 * What is kept from a private debate: for each entry, its id, its speaker (a match guard) and the `projectMyClaims` output. Nothing else is retained, written or logged. The plan holds
 * the claims (private plan file); the frozen record and every printed line hold hashes and counts only.
 *
 * Change rule: an item gains `metadata.my_claims` on matched entries and NOTHING else (`onlyMyClaimsChanged`). An entry that already has `my_claims` is never overwritten.
 * Skips, counted: no_source, ambiguous_source, entry_not_in_source, speaker_mismatch, no_claims, already_has_claims, and per item not_a_debate / id_mismatch / unparseable / not_roundtrip.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { projectMyClaims } from '../community/argumentNetworkProjection.js';
import { publishPathCopy } from '../community/communityPublicAdditionsPlan.js';
import {
  sha256, planHashOf, applyEntries, type CorePlanEntry, type BackupDir, type CoreApplyResult,
} from './dataMutationCore.js';
import { parseRoundTrippable, communityIdOfKey } from './leadImageBackfill.js';

function fail(problem: string): never {
  throw new ActionableError({ goal: 'Re-project my_claims onto published community debates', problem, location: 'server/storage/communityMyClaimsReprojection.ts', nextSteps: ['Nothing was written. Fix the input and run again.'] });
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);
const bump = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1; };

export type ItemSkip = 'unparseable' | 'not_roundtrip' | 'not_a_debate' | 'id_mismatch' | 'no_original_id';
export type SourceSkip = 'no_source' | 'ambiguous_source';

export interface ClaimAddition { entryId: string; claims: { claim: string }[] }

/** What is retained of one private debate: per transcript entry id, its speaker (a match guard) and the projectMyClaims output (absent when nothing survives). */
export interface SourceDigest { entries: Map<string, { speaker: unknown; claims: { claim: string }[] | undefined }> }

/** The digest of a raw submission `data`: the sanitised copy, then ONLY what is listed above. */
export function digestSource(data: Rec): SourceDigest {
  const copy = publishPathCopy(data);
  const entries: SourceDigest['entries'] = new Map();
  for (const e of Array.isArray(copy.transcript) ? copy.transcript : []) {
    if (!isRec(e) || typeof e.id !== 'string') continue;
    entries.set(e.id, { speaker: e.speaker, claims: projectMyClaims(isRec(e.metadata) ? e.metadata.my_claims : undefined) });
  }
  return { entries };
}

const digestKey = (d: SourceDigest): string => JSON.stringify([...d.entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export interface SourceIndex<D = SourceDigest> { byOriginal: Map<string, D[]>; scanned: number; unreadable: number }

/**
 * Reads the submission files once and keeps a digest ONLY for an approved debate submission whose originalId is wanted (one of the published items'). Every other submission
 * (pending, rejected, another type, another debate) is counted in `scanned` and dropped at once: nothing of it is kept.
 */
export async function buildSourceIndex<D = SourceDigest>(
  subs: AsyncIterable<{ key: string; raw: string }>, wanted: ReadonlySet<string>, digest: (data: Rec) => D = digestSource as unknown as (data: Rec) => D,
): Promise<SourceIndex<D>> {
  const byOriginal = new Map<string, D[]>();
  let scanned = 0; let unreadable = 0;
  for await (const f of subs) {
    scanned++;
    let sub: unknown;
    try { sub = JSON.parse(f.raw.replace(/^﻿/, '')); } catch { /* telemetry — silent by design: counted as unreadable, never named */ unreadable++; continue; }
    if (!isRec(sub) || sub.type !== 'debate' || sub.status !== 'approved' || typeof sub.originalId !== 'string' || !wanted.has(sub.originalId) || !isRec(sub.data)) continue;
    const list = byOriginal.get(sub.originalId) ?? [];
    list.push(digest(sub.data));
    byOriginal.set(sub.originalId, list);
  }
  return { byOriginal, scanned, unreadable };
}

export interface Target { communityId: string; originalId: string; transcript: Rec[] }
export type Classification = { kind: 'target'; target: Target } | { kind: 'skip'; reason: ItemSkip };

export function classify(key: string, raw: string): Classification {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) {
    try { JSON.parse(raw.replace(/^﻿/, '')); } catch { /* telemetry — silent by design: counted as 'unparseable' */ return { kind: 'skip', reason: 'unparseable' }; }
    return { kind: 'skip', reason: 'not_roundtrip' };
  }
  const d = parsed.data;
  const id = communityIdOfKey(key);
  if (typeof d.id !== 'string' || d.id === '' || id === null || !Array.isArray(d.transcript)) return { kind: 'skip', reason: 'not_a_debate' };
  if (d.id !== id) return { kind: 'skip', reason: 'id_mismatch' };
  const meta = isRec(d.community_metadata) ? d.community_metadata : {};
  if (typeof meta.original_id !== 'string' || meta.original_id === '') return { kind: 'skip', reason: 'no_original_id' };
  return { kind: 'target', target: { communityId: id, originalId: meta.original_id, transcript: d.transcript.filter(isRec) } };
}

/** The original id of an item (for the wanted set), or null. */
export function originalIdOf(key: string, raw: string): string | null {
  const c = classify(key, raw);
  return c.kind === 'target' ? c.target.originalId : null;
}

/** The additions one item would get from its source digests, or the one reason it gets none. An entry with a value is added once, from an unambiguous source. */
export function additionsFor(t: Target, sources: readonly SourceDigest[]): { additions: ClaimAddition[]; skips: Record<string, number>; reason?: SourceSkip } {
  const skips: Record<string, number> = {};
  if (sources.length === 0) return { additions: [], skips, reason: 'no_source' };
  if (sources.some(s => digestKey(s) !== digestKey(sources[0] as SourceDigest))) return { additions: [], skips, reason: 'ambiguous_source' };
  const src = (sources[0] as SourceDigest).entries;
  const additions: ClaimAddition[] = [];
  for (const e of t.transcript) {
    if (typeof e.id !== 'string') continue;
    if (isRec(e.metadata) && e.metadata.my_claims !== undefined) { bump(skips, 'already_has_claims'); continue; }
    const s = src.get(e.id);
    if (s === undefined) { bump(skips, 'entry_not_in_source'); continue; }
    if (s.speaker !== e.speaker) { bump(skips, 'speaker_mismatch'); continue; }
    if (s.claims === undefined) { bump(skips, 'no_claims'); continue; }
    additions.push({ entryId: e.id, claims: s.claims });
  }
  return { additions, skips };
}

/** What the plan binds: the sha256 of the additions JSON, so a different claim, entry or order is a different plan. */
export const additionsHashOf = (a: readonly ClaimAddition[]): string => sha256(JSON.stringify(a));

/** The item with `metadata.my_claims` set as the LAST key of each listed entry's metadata (created when the entry has none), nothing else changed, in the item's own serialization. */
export function applyMyClaims(raw: string, additions: readonly ClaimAddition[]): string {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) fail('applyMyClaims: the file does not round-trip through the standard serializer');
  const byId = new Map(additions.map(a => [a.entryId, a.claims]));
  const transcript = (parsed.data.transcript as unknown[]).map((e) => {
    if (!isRec(e) || typeof e.id !== 'string' || !byId.has(e.id)) return e;
    if (isRec(e.metadata) && e.metadata.my_claims !== undefined) fail('applyMyClaims: an entry already has my_claims');
    return { ...e, metadata: { ...(isRec(e.metadata) ? e.metadata : {}), my_claims: byId.get(e.id) } };
  });
  return parsed.ser.bom + JSON.stringify({ ...parsed.data, transcript }, null, 2) + (parsed.ser.trailingNewline ? '\n' : '');
}

/** The item with `metadata.my_claims` removed from every entry, and a metadata left empty removed too: what must equal the item before. */
function withoutMyClaims(d: Rec): string {
  const transcript = (Array.isArray(d.transcript) ? d.transcript : []).map((e) => {
    if (!isRec(e) || !isRec(e.metadata) || e.metadata.my_claims === undefined) return e;
    const { my_claims: _c, ...rest } = e.metadata;
    void _c;
    if (Object.keys(rest).length === 0) { const { metadata: _m, ...entry } = e; void _m; return entry; }
    return { ...e, metadata: rest };
  });
  return JSON.stringify({ ...d, transcript });
}

/** True when `after` is `before` with `metadata.my_claims` added on one or more entries, every other byte of the data equal and in order, and an entry that had it keeps it unchanged. */
export function onlyMyClaimsChanged(before: string, after: string): boolean {
  const a = parseRoundTrippable(before);
  const b = parseRoundTrippable(after);
  if (!a || !b) return false;
  const ta = Array.isArray(a.data.transcript) ? a.data.transcript : [];
  const tb = Array.isArray(b.data.transcript) ? b.data.transcript : [];
  const claimsOf = (e: unknown): unknown => (isRec(e) && isRec(e.metadata) ? e.metadata.my_claims : undefined);
  let gained = 0;
  for (let i = 0; i < ta.length; i++) {
    const was = claimsOf(ta[i]);
    if (was !== undefined) { if (JSON.stringify(was) !== JSON.stringify(claimsOf(tb[i]))) return false; continue; } // an existing value is never changed
    if (claimsOf(tb[i]) !== undefined) gained++;
  }
  return gained > 0 && withoutMyClaims(a.data) === withoutMyClaims(b.data);
}

// ── The plan ──

export interface ReprojectionPlanEntry extends CorePlanEntry {
  communityId: string;
  additions: ClaimAddition[];
  entries: number;
  claims: number;
}

export interface ReprojectionPlan {
  ticket: string;
  store: string;
  entries: ReprojectionPlanEntry[];
  /** Per item with NO write: key hash, id and the one reason. Hashes and ids only. */
  listed: { keySha256: string; communityId: string; reason: string }[];
  /** Counts by reason, item level and entry level. */
  skipCounts: Record<string, number>;
  items: number;
  submissionsScanned: number;
  submissionsUnreadable: number;
  planSha256: string;
}

export interface DryRunDeps {
  files: AsyncIterable<{ key: string; raw: string }>;
  /** Reads the submission files and returns the digests of the wanted originals only (buildSourceIndex over the container's `_submissions`). */
  loadSources: (wanted: ReadonlySet<string>) => Promise<SourceIndex>;
  ticket: string;
  store: string;
}

export async function dryRun(deps: DryRunDeps): Promise<ReprojectionPlan> {
  const items: { key: string; raw: string; target: Target }[] = [];
  const skipCounts: Record<string, number> = {};
  for await (const f of deps.files) {
    const c = classify(f.key, f.raw);
    if (c.kind === 'skip') { bump(skipCounts, c.reason); continue; }
    items.push({ ...f, target: c.target });
  }
  const idx = await deps.loadSources(new Set(items.map(i => i.target.originalId)));
  const entries: ReprojectionPlanEntry[] = [];
  const listed: ReprojectionPlan['listed'] = [];
  for (const it of items) {
    const keySha256 = sha256(it.key);
    const r = additionsFor(it.target, idx.byOriginal.get(it.target.originalId) ?? []);
    for (const [k, n] of Object.entries(r.skips)) skipCounts[k] = (skipCounts[k] ?? 0) + n;
    if (r.reason !== undefined) { bump(skipCounts, r.reason); listed.push({ keySha256, communityId: it.target.communityId, reason: r.reason }); continue; }
    if (r.additions.length === 0) { bump(skipCounts, 'no_additions'); listed.push({ keySha256, communityId: it.target.communityId, reason: 'no_additions' }); continue; }
    const after = applyMyClaims(it.raw, r.additions);
    if (!onlyMyClaimsChanged(it.raw, after)) { listed.push({ keySha256, communityId: it.target.communityId, reason: 'the change is more than my_claims' }); bump(skipCounts, 'more_than_my_claims'); continue; }
    entries.push({
      keySha256, sha256Before: sha256(it.raw), sha256After: sha256(after), bindingSha256: additionsHashOf(r.additions),
      communityId: it.target.communityId, additions: r.additions, entries: r.additions.length, claims: r.additions.reduce((n, a) => n + a.claims.length, 0),
    });
  }
  return {
    ticket: deps.ticket, store: deps.store, entries, listed, skipCounts, items: items.length,
    submissionsScanned: idx.scanned, submissionsUnreadable: idx.unreadable, planSha256: planHashOf(entries),
  };
}

/** The lines the dry run prints: counts only, no id, claim or text. */
export function summaryLines(plan: ReprojectionPlan): string[] {
  const lines = [
    `planSha256 ${plan.planSha256}`, `items read ${plan.items}`, `writes ${plan.entries.length}`,
    `entries to gain my_claims ${plan.entries.reduce((n, e) => n + e.entries, 0)}`, `claims ${plan.entries.reduce((n, e) => n + e.claims, 0)}`,
    `items with no write ${plan.listed.length}`, `submission files scanned ${plan.submissionsScanned}, unreadable ${plan.submissionsUnreadable}`,
  ];
  for (const k of Object.keys(plan.skipCounts).sort()) lines.push(`skipped ${k} ${plan.skipCounts[k]}`);
  return lines;
}

// ── Apply ──

export interface ApplyDeps {
  plan: ReprojectionPlan;
  expectSha256: string;
  frozenSha256: string;
  go: string;
  exclude?: readonly string[];
  only?: readonly string[];
  files: AsyncIterable<{ key: string; raw: string }>;
  write: (key: string, expectedRaw: string, next: string) => Promise<boolean>;
  backups: BackupDir;
}

/** An entry's additions must be the ones the plan hash binds, must be EXACTLY what `projectMyClaims` returns for them (so a hand-edited plan cannot publish more than the function allows), and must name entries of this very item. */
export function assertEntryBindsAdditions(e: ReprojectionPlanEntry, current: string): void {
  if (additionsHashOf(e.additions) !== e.bindingSha256) fail('apply: the planned claims do not match the signed hash');
  const parsed = parseRoundTrippable(current);
  const ids = new Set((parsed && Array.isArray(parsed.data.transcript) ? parsed.data.transcript : []).filter(isRec).map(x => x.id));
  for (const a of e.additions) {
    if (JSON.stringify(projectMyClaims(a.claims)) !== JSON.stringify(a.claims)) fail('apply: a planned claim list is not what projectMyClaims returns for it');
    if (!ids.has(a.entryId)) fail('apply: a planned entry is not an entry of this item\'s transcript');
  }
}

export async function apply(deps: ApplyDeps): Promise<CoreApplyResult> {
  return applyEntries<ReprojectionPlanEntry>({
    entries: deps.plan.entries, planSha256: deps.plan.planSha256, expectSha256: deps.expectSha256, frozenSha256: deps.frozenSha256, go: deps.go,
    ...(deps.exclude ? { exclude: deps.exclude } : {}), ...(deps.only ? { only: deps.only } : {}), files: deps.files, write: deps.write, backups: deps.backups,
    prepare: async (e, current) => {
      assertEntryBindsAdditions(e, current);
      const next = applyMyClaims(current, e.additions);
      if (!onlyMyClaimsChanged(current, next)) fail('apply: the change is more than my_claims');
      return next;
    },
  });
}
