// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2664 (t/2653 step 2; TL go p/50#562): give the PUBLISHED community debates the `metadata.synthesis.unresolved_question_disagreement_ids` that the submit-time projection dropped
 * before t/2653 (#8052), so the Research plan button shows on their Open questions. Same pattern, same private source and same core as the my_claims re-projection
 * (communityMyClaimsReprojection.ts); no model call: $0.
 *
 * The source is the raw `data` of the APPROVED debate submission (`community/_submissions/sub-*.json`, `originalId` equal to the item's `community_metadata.original_id`), read through
 * `publishPathCopy` (the submit-time sanitiser). From it only ONE value per transcript entry is kept: the id, the speaker (a match guard) and
 * `projectSynthesis(entry.metadata.synthesis).unresolved_question_disagreement_ids` (the EXPORTED functions, imported, never copied). That value is then run through the exported
 * `projectQuestionDisputeIds` AGAIN against what the STORED item publishes (its own `areas_of_disagreement` ids and `unresolved_questions` count), so a link can only name a dispute that
 * is public in that same item and never outnumber its questions.
 *
 * Change rule: an entry's `metadata.synthesis` gains `unresolved_question_disagreement_ids` as its LAST key and NOTHING else changes (`onlyQuestionLinksChanged`); an entry that
 * already has the key is never overwritten. Counted skips (entry level): already_has_links, no_synthesis, entry_not_in_source, speaker_mismatch, no_links, no_additions (item).
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { projectSynthesis, projectQuestionDisputeIds } from '../community/argumentNetworkProjection.js';
import { publishPathCopy } from '../community/communityPublicAdditionsPlan.js';
import { sha256, planHashOf, applyEntries, type CorePlanEntry, type BackupDir, type CoreApplyResult } from './dataMutationCore.js';
import { parseRoundTrippable } from './leadImageBackfill.js';
import { classify, type Target, type SourceIndex } from './communityMyClaimsReprojection.js';

export { buildSourceIndex } from './communityMyClaimsReprojection.js';

const KEY = 'unresolved_question_disagreement_ids';

function fail(problem: string): never {
  throw new ActionableError({ goal: 'Re-project question links onto published community debates', problem, location: 'server/storage/communityQuestionLinksReprojection.ts', nextSteps: ['Nothing was written. Fix the input and run again.'] });
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => v !== null && typeof v === 'object' && !Array.isArray(v);
const bump = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1; };

export interface LinkAddition { entryId: string; ids: string[] }

/** What is retained of one private debate: per transcript entry id, its speaker (a match guard) and the projected link ids (absent when none survive). */
export interface LinksDigest { entries: Map<string, { speaker: unknown; ids: string[] | undefined }> }

export function digestSource(data: Rec): LinksDigest {
  const copy = publishPathCopy(data);
  const entries: LinksDigest['entries'] = new Map();
  for (const e of Array.isArray(copy.transcript) ? copy.transcript : []) {
    if (!isRec(e) || typeof e.id !== 'string') continue;
    const synth = isRec(e.metadata) ? projectSynthesis(e.metadata.synthesis) : undefined;
    const ids = synth?.[KEY];
    entries.set(e.id, { speaker: e.speaker, ids: Array.isArray(ids) ? ids as string[] : undefined });
  }
  return { entries };
}

const digestKey = (d: LinksDigest): string => JSON.stringify([...d.entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** The ids of the items of a published `areas_of_disagreement`: the only ids a link may name. */
function publishedIds(areas: unknown): Set<string> {
  const out = new Set<string>();
  if (Array.isArray(areas)) for (const a of areas) if (isRec(a) && typeof a.id === 'string') out.add(a.id);
  return out;
}

/** The stored entry's published synthesis context, or null when it has no synthesis object. */
function storedSynthesis(e: Rec): Rec | null { return isRec(e.metadata) && isRec(e.metadata.synthesis) ? e.metadata.synthesis : null; }

/** The ids the exported projection gives for `ids` against what THIS stored synthesis publishes. */
export function linksAgainstStored(ids: readonly string[], synth: Rec): string[] | undefined {
  const questions = Array.isArray(synth.unresolved_questions) ? synth.unresolved_questions.length : 0;
  return projectQuestionDisputeIds(ids, publishedIds(synth.areas_of_disagreement), questions);
}

export function additionsFor(t: Target, sources: readonly LinksDigest[]): { additions: LinkAddition[]; skips: Record<string, number>; reason?: 'no_source' | 'ambiguous_source' } {
  const skips: Record<string, number> = {};
  if (sources.length === 0) return { additions: [], skips, reason: 'no_source' };
  if (sources.some(s => digestKey(s) !== digestKey(sources[0] as LinksDigest))) return { additions: [], skips, reason: 'ambiguous_source' };
  const src = (sources[0] as LinksDigest).entries;
  const additions: LinkAddition[] = [];
  for (const e of t.transcript) {
    if (typeof e.id !== 'string') continue;
    const synth = storedSynthesis(e);
    if (synth === null) { if (src.get(e.id)?.ids !== undefined) bump(skips, 'no_synthesis'); continue; }
    if (synth[KEY] !== undefined) { bump(skips, 'already_has_links'); continue; }
    const s = src.get(e.id);
    if (s === undefined) { bump(skips, 'entry_not_in_source'); continue; }
    if (s.speaker !== e.speaker) { bump(skips, 'speaker_mismatch'); continue; }
    const ids = s.ids === undefined ? undefined : linksAgainstStored(s.ids, synth);
    if (ids === undefined) { bump(skips, 'no_links'); continue; }
    additions.push({ entryId: e.id, ids });
  }
  return { additions, skips };
}

export const additionsHashOf = (a: readonly LinkAddition[]): string => sha256(JSON.stringify(a));

/** The item with the key set as the LAST key of each listed entry's `metadata.synthesis`, nothing else changed, in the item's own serialization. */
export function applyLinks(raw: string, additions: readonly LinkAddition[]): string {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) fail('applyLinks: the file does not round-trip through the standard serializer');
  const byId = new Map(additions.map(a => [a.entryId, a.ids]));
  const transcript = (parsed.data.transcript as unknown[]).map((e) => {
    if (!isRec(e) || typeof e.id !== 'string' || !byId.has(e.id)) return e;
    const synth = storedSynthesis(e);
    if (synth === null) fail('applyLinks: an entry has no synthesis to add the links to');
    if (synth[KEY] !== undefined) fail('applyLinks: an entry already has the question links');
    return { ...e, metadata: { ...(e.metadata as Rec), synthesis: { ...synth, [KEY]: byId.get(e.id) } } };
  });
  return parsed.ser.bom + JSON.stringify({ ...parsed.data, transcript }, null, 2) + (parsed.ser.trailingNewline ? '\n' : '');
}

function withoutLinks(d: Rec): string {
  const transcript = (Array.isArray(d.transcript) ? d.transcript : []).map((e) => {
    const synth = isRec(e) ? storedSynthesis(e) : null;
    if (!isRec(e) || synth === null || synth[KEY] === undefined) return e;
    const { [KEY]: _k, ...rest } = synth;
    void _k;
    return { ...e, metadata: { ...(e.metadata as Rec), synthesis: rest } };
  });
  return JSON.stringify({ ...d, transcript });
}

/** True when `after` is `before` with the link key added on one or more entries' synthesis, everything else equal and in order; an entry that had it keeps it unchanged. */
export function onlyQuestionLinksChanged(before: string, after: string): boolean {
  const a = parseRoundTrippable(before);
  const b = parseRoundTrippable(after);
  if (!a || !b) return false;
  const ta = Array.isArray(a.data.transcript) ? a.data.transcript : [];
  const tb = Array.isArray(b.data.transcript) ? b.data.transcript : [];
  const linksOf = (e: unknown): unknown => (isRec(e) ? storedSynthesis(e)?.[KEY] : undefined);
  let gained = 0;
  for (let i = 0; i < ta.length; i++) {
    const was = linksOf(ta[i]);
    if (was !== undefined) { if (JSON.stringify(was) !== JSON.stringify(linksOf(tb[i]))) return false; continue; }
    if (linksOf(tb[i]) !== undefined) gained++;
  }
  return gained > 0 && withoutLinks(a.data) === withoutLinks(b.data);
}

// ── The plan ──

export interface LinksPlanEntry extends CorePlanEntry { communityId: string; additions: LinkAddition[]; entries: number; links: number }

export interface LinksPlan {
  ticket: string; store: string; entries: LinksPlanEntry[];
  listed: { keySha256: string; communityId: string; reason: string }[];
  skipCounts: Record<string, number>; items: number; submissionsScanned: number; submissionsUnreadable: number; planSha256: string;
}

export interface DryRunDeps {
  files: AsyncIterable<{ key: string; raw: string }>;
  loadSources: (wanted: ReadonlySet<string>) => Promise<SourceIndex<LinksDigest>>;
  ticket: string; store: string;
}

export async function dryRun(deps: DryRunDeps): Promise<LinksPlan> {
  const items: { key: string; raw: string; target: Target }[] = [];
  const skipCounts: Record<string, number> = {};
  for await (const f of deps.files) {
    const c = classify(f.key, f.raw);
    if (c.kind === 'skip') { bump(skipCounts, c.reason); continue; }
    items.push({ ...f, target: c.target });
  }
  const idx = await deps.loadSources(new Set(items.map(i => i.target.originalId)));
  const entries: LinksPlanEntry[] = [];
  const listed: LinksPlan['listed'] = [];
  for (const it of items) {
    const keySha256 = sha256(it.key);
    const r = additionsFor(it.target, idx.byOriginal.get(it.target.originalId) ?? []);
    for (const [k, n] of Object.entries(r.skips)) skipCounts[k] = (skipCounts[k] ?? 0) + n;
    const skip = r.reason ?? (r.additions.length === 0 ? 'no_additions' : null);
    if (skip !== null) { bump(skipCounts, skip); listed.push({ keySha256, communityId: it.target.communityId, reason: skip }); continue; }
    const after = applyLinks(it.raw, r.additions);
    if (!onlyQuestionLinksChanged(it.raw, after)) { listed.push({ keySha256, communityId: it.target.communityId, reason: 'the change is more than the links' }); bump(skipCounts, 'more_than_links'); continue; }
    entries.push({
      keySha256, sha256Before: sha256(it.raw), sha256After: sha256(after), bindingSha256: additionsHashOf(r.additions),
      communityId: it.target.communityId, additions: r.additions, entries: r.additions.length, links: r.additions.reduce((n, a) => n + a.ids.filter(x => x !== '').length, 0),
    });
  }
  return { ticket: deps.ticket, store: deps.store, entries, listed, skipCounts, items: items.length, submissionsScanned: idx.scanned, submissionsUnreadable: idx.unreadable, planSha256: planHashOf(entries) };
}

/** The lines the dry run prints: counts only, no id, text or link. */
export function summaryLines(plan: LinksPlan): string[] {
  const lines = [
    `planSha256 ${plan.planSha256}`, `items read ${plan.items}`, `writes ${plan.entries.length}`,
    `entries to gain links ${plan.entries.reduce((n, e) => n + e.entries, 0)}`, `links ${plan.entries.reduce((n, e) => n + e.links, 0)}`,
    `items with no write ${plan.listed.length}`, `submission files scanned ${plan.submissionsScanned}, unreadable ${plan.submissionsUnreadable}`,
  ];
  for (const k of Object.keys(plan.skipCounts).sort()) lines.push(`skipped ${k} ${plan.skipCounts[k]}`);
  return lines;
}

// ── Apply ──

export interface ApplyDeps {
  plan: LinksPlan; expectSha256: string; frozenSha256: string; go: string;
  exclude?: readonly string[]; only?: readonly string[];
  files: AsyncIterable<{ key: string; raw: string }>;
  write: (key: string, expectedRaw: string, next: string) => Promise<boolean>;
  backups: BackupDir;
}

/** An entry's links must be the ones the plan hash binds, must be EXACTLY what the exported projection gives for them against the item's CURRENT synthesis (a hand-edited plan cannot link more), and must name entries of this item. */
export function assertEntryBindsLinks(e: LinksPlanEntry, current: string): void {
  if (additionsHashOf(e.additions) !== e.bindingSha256) fail('apply: the planned links do not match the signed hash');
  const parsed = parseRoundTrippable(current);
  const byId = new Map((parsed && Array.isArray(parsed.data.transcript) ? parsed.data.transcript : []).filter(isRec).map(x => [x.id, x] as const));
  for (const a of e.additions) {
    const entry = byId.get(a.entryId);
    if (entry === undefined) fail('apply: a planned entry is not an entry of this item\'s transcript');
    const synth = storedSynthesis(entry);
    if (synth === null) fail('apply: a planned entry has no synthesis');
    if (JSON.stringify(linksAgainstStored(a.ids, synth)) !== JSON.stringify(a.ids)) fail('apply: planned links are not what the link projection returns for this item');
  }
}

export async function apply(deps: ApplyDeps): Promise<CoreApplyResult> {
  return applyEntries<LinksPlanEntry>({
    entries: deps.plan.entries, planSha256: deps.plan.planSha256, expectSha256: deps.expectSha256, frozenSha256: deps.frozenSha256, go: deps.go,
    ...(deps.exclude ? { exclude: deps.exclude } : {}), ...(deps.only ? { only: deps.only } : {}), files: deps.files, write: deps.write, backups: deps.backups,
    prepare: async (e, current) => {
      assertEntryBindsLinks(e, current);
      const next = applyLinks(current, e.additions);
      if (!onlyQuestionLinksChanged(current, next)) fail('apply: the change is more than the question links');
      return next;
    },
  });
}
