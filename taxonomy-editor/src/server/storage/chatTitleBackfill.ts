// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2538 (PI UX t/2491, TL ruling t/2491#2): the pure core of the Community chat short-title backfill. No network, no storage, no clock: the CLI feeds it blobs and a draft function.
 * A near copy of the debate backfill (`debateTitleBackfill.ts`, t/2150): the same two phases, plan hash, exclude hash, canary (`only`), backup and rollback, so a write is exactly what was signed.
 *
 * What it does, and nothing else: for a chat whose full `topic` is longer than the cap and that has no `short_title`, it adds the three TOP-LEVEL fields `short_title`, `title_provenance`
 * ('ai-drafted') and `title_model`. It never touches `title`, `topic`, the transcript or any other field (`onlyTitleFieldsAdded` proves it per file), never writes a fallback title, and NEVER
 * touches a chat whose `title_provenance` is 'human-edited' (an admin rename), whatever else is true of it.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { sha256, SpendMeter } from './debateTitleBackfill.js';

function fail(problem: string): never {
  throw new ActionableError({ goal: 'Backfill chat short titles', problem, location: 'server/storage/chatTitleBackfill.ts', nextSteps: ['Stop the run and read the plan and the listed skips before trying again'] });
}

/** The short title's cap for a chat in the list (TL, t/2491: about 48 characters); a topic of this many characters or fewer is its own title. */
export const CHAT_SHORT_TITLE_MAX_CHARS = 48;

export type ChatSkipReason = 'has_short_title' | 'human_edited' | 'title_edited' | 'topic_within_cap' | 'not_a_chat' | 'not_roundtrip' | 'unparseable';

const ADDED = ['short_title', 'title_provenance', 'title_model'] as const;

interface Serialization { bom: string; trailingNewline: boolean }

/** Parses `raw` and proves the standard serializer (`JSON.stringify(x, null, 2)`) reproduces it byte for byte, so rewriting changes nothing but the added fields. */
function parseRoundTrippable(raw: string): { data: Record<string, unknown>; ser: Serialization } | null {
  const bom = raw.startsWith('﻿') ? '﻿' : '';
  const body = raw.slice(bom.length);
  let data: unknown;
  try { data = JSON.parse(body); } catch { /* telemetry — silent by design: an unparseable file is classified and counted as a skip, not an error */ return null; }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const trailingNewline = body.endsWith('\n');
  return JSON.stringify(data, null, 2) + (trailingNewline ? '\n' : '') === body ? { data: data as Record<string, unknown>, ser: { bom, trailingNewline } } : null;
}

const collapse = (s: string): string => s.replace(/\s+/g, ' ').trim();
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '';

export interface ChatTarget { chatId: string; topicText: string }
export type ChatClassification = { kind: 'target'; target: ChatTarget } | { kind: 'skip'; reason: ChatSkipReason };

export function classifyChat(raw: string, maxChars = CHAT_SHORT_TITLE_MAX_CHARS): ChatClassification {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) {
    let any: unknown;
    try { any = JSON.parse(raw.replace(/^﻿/, '')); } catch { /* telemetry — silent by design: counted as the skip reason 'unparseable' */ return { kind: 'skip', reason: 'unparseable' }; }
    return { kind: 'skip', reason: any !== null && typeof any === 'object' && !Array.isArray(any) ? 'not_roundtrip' : 'not_a_chat' };
  }
  const d = parsed.data;
  if (!nonEmpty(d.id) || !nonEmpty(d.topic)) return { kind: 'skip', reason: 'not_a_chat' };
  if (d.title_provenance === 'human-edited') return { kind: 'skip', reason: 'human_edited' }; // checked first: an admin's rename is never touched
  if (nonEmpty(d.short_title)) return { kind: 'skip', reason: 'has_short_title' };
  if (collapse(d.topic).length <= maxChars) return { kind: 'skip', reason: 'topic_within_cap' };
  // Rosetta Stone 2 (t/2538#3): an OLD rename overwrote `title` with no provenance, so a `title` that is not the creation default (the topic, or the topic cut to 57 characters plus '...') was typed by a person: never shadow it.
  if (nonEmpty(d.title) && d.title !== d.topic && d.title !== `${d.topic.slice(0, 57)}...`) return { kind: 'skip', reason: 'title_edited' };
  return { kind: 'target', target: { chatId: d.id, topicText: d.topic } };
}

export interface ShortTitleWrite { shortTitle: string; model: string }

/** The file text with the three fields added, serialized exactly as before. Throws if the file is not a target (so an apply can never overwrite a title). */
export function applyShortTitle(raw: string, w: ShortTitleWrite): string {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) fail('applyShortTitle: the file does not round-trip');
  const d = parsed.data;
  if (d.title_provenance === 'human-edited') fail('applyShortTitle: the chat holds a human-edited title; never touched');
  if (nonEmpty(d.short_title)) fail('applyShortTitle: the chat already has a short title');
  d.short_title = w.shortTitle; d.title_provenance = 'ai-drafted'; d.title_model = w.model;
  const next = parsed.ser.bom + JSON.stringify(d, null, 2) + (parsed.ser.trailingNewline ? '\n' : '');
  if (!onlyTitleFieldsAdded(raw, next)) fail('applyShortTitle: a field other than the three title fields would change');
  return next;
}

/** True when `after` differs from `before` only by the three added top-level fields (structural, field by field). */
export function onlyTitleFieldsAdded(before: string, after: string): boolean {
  const b = parseRoundTrippable(before)?.data; const a = parseRoundTrippable(after)?.data;
  if (!b || !a) return false;
  for (const k of Object.keys(b)) if (JSON.stringify(b[k]) !== JSON.stringify(a[k])) return false;
  const added = new Set<string>(ADDED);
  return Object.keys(a).every(k => k in b || added.has(k)) && ADDED.every(k => k in a && !(k in b));
}

// ── The plan ──

export interface ChatPlanEntry {
  /** sha256 of the blob name, so a plan holds no chat id in a name. */
  keySha256: string;
  chatId: string;
  sha256Before: string;
  sha256After: string;
  shortTitle: string;
  model: string;
}
export interface ChatListed { keySha256: string; chatId: string; reason: string }

export interface ChatPlan {
  ticket: string; store: string; model: string; capUsd: number; spentUsd: number; calls: number; capReached: boolean;
  entries: ChatPlanEntry[]; listed: ChatListed[]; skipCounts: Record<string, number>;
  /** sha256 over the sorted (keySha256, sha256Before, sha256After) triples: the hash the TL's go binds to. */
  planSha256: string;
}

export function chatPlanHash(entries: readonly ChatPlanEntry[]): string {
  return sha256(entries.map(e => `${e.keySha256}\t${e.sha256Before}\t${e.sha256After}`).sort().join('\n'));
}

export interface ChatDraft { title: string; provenance: 'ai-drafted' | 'fallback'; model?: string }

export interface ChatDryRunDeps {
  files: AsyncIterable<{ key: string; raw: string }>;
  /** One short-title call for a target, through `meter`. Null when nothing is drafted. */
  draft: (target: ChatTarget) => Promise<ChatDraft | null>;
  meter: SpendMeter; ticket: string; store: string; model: string;
}

export async function chatDryRun(deps: ChatDryRunDeps): Promise<ChatPlan> {
  const entries: ChatPlanEntry[] = []; const listed: ChatListed[] = []; const skipCounts: Record<string, number> = {};
  const bump = (r: string): void => { skipCounts[r] = (skipCounts[r] ?? 0) + 1; };
  for await (const f of deps.files) {
    const c = classifyChat(f.raw);
    if (c.kind === 'skip') { bump(c.reason); continue; }
    const keySha256 = sha256(f.key);
    const skip = (reason: string): void => { listed.push({ keySha256, chatId: c.target.chatId, reason }); bump(reason); };
    if (deps.meter.isStopped) { skip('not_attempted_spend_cap'); continue; }
    let d: ChatDraft | null = null;
    try { d = await deps.draft(c.target); } catch { /* telemetry — silent by design: a failed draft is listed as 'no_draft' in the plan */ d = null; }
    if (deps.meter.isStopped && d?.provenance !== 'ai-drafted') { skip('not_attempted_spend_cap'); continue; }
    if (!d || d.provenance !== 'ai-drafted' || !d.model) { skip(d ? 'fallback_not_written' : 'no_draft'); continue; } // a failed or fallback draft is listed, never written
    const after = applyShortTitle(f.raw, { shortTitle: d.title, model: d.model });
    entries.push({ keySha256, chatId: c.target.chatId, sha256Before: sha256(f.raw), sha256After: sha256(after), shortTitle: d.title, model: d.model });
  }
  return { ticket: deps.ticket, store: deps.store, model: deps.model, capUsd: deps.meter.cap, spentUsd: Number(deps.meter.spent.toFixed(6)), calls: deps.meter.callCount, capReached: deps.meter.isStopped, entries, listed, skipCounts, planSha256: chatPlanHash(entries) };
}

// ── Apply ──

export interface ChatApplyDeps {
  plan: ChatPlan;
  files: AsyncIterable<{ key: string; raw: string }>;
  /** Writes `next` over the file only if it still equals `expectedRaw`; false on a conflict. */
  write: (key: string, expectedRaw: string, next: string) => Promise<boolean>;
  /** Full keySha256 values left out of THIS plan; each must be in the plan. */
  exclude?: readonly string[];
  /** A canary: write only these entries (each in the plan and not excluded). */
  only?: readonly string[];
  /** Saves the file's current bytes before each write; a save that throws stops the run before that write. */
  backups?: { save(keySha256: string, before: string, sha256After: string): void };
}
export interface ChatApplyResult { written: number; alreadyTitled: number; conflicts: string[]; missing: string[]; excluded: string[]; notSelected: number }

function keySet(plan: ChatPlan, keys: readonly string[] | undefined, flag: string): Set<string> {
  const inPlan = new Set(plan.entries.map(e => e.keySha256));
  const out = new Set(keys ?? []);
  for (const x of out) if (!/^[0-9a-f]{64}$/.test(x) || !inPlan.has(x)) fail(`apply: ${flag} ${x.slice(0, 16)} is not a full key hash in this plan; refusing to write`);
  return out;
}

/** Which entries this run may write: the plan minus `exclude`, narrowed to `only` for a canary. Refuses (before any write) a key that is not a full hash in the plan, an empty `only`, or a key in both. */
function selectEntries(plan: ChatPlan, exclude: readonly string[] | undefined, onlyKeys: readonly string[] | undefined): { excluded: Set<string>; wanted: ChatPlanEntry[]; selected: ChatPlanEntry[] } {
  const excluded = keySet(plan, exclude, '--exclude-key-sha256');
  if (onlyKeys !== undefined && onlyKeys.length === 0) fail('apply: --only was given with no key hash; refusing to write');
  const only = onlyKeys === undefined ? null : keySet(plan, onlyKeys, '--only');
  if (only) for (const x of only) if (excluded.has(x)) fail(`apply: --only ${x.slice(0, 16)} is also excluded; refusing to write`);
  const wanted = plan.entries.filter(e => !excluded.has(e.keySha256));
  return { excluded, wanted, selected: only === null ? wanted : wanted.filter(e => only.has(e.keySha256)) };
}

/** One file against its plan entry: already done, a conflict (changed since the plan), or backed up and written. */
async function applyOne(deps: ChatApplyDeps, e: ChatPlanEntry, f: { key: string; raw: string }, out: ChatApplyResult): Promise<void> {
  if (sha256(f.raw) === e.sha256After) { out.alreadyTitled++; return; }
  if (sha256(f.raw) !== e.sha256Before) { out.conflicts.push(e.chatId); return; }
  const next = applyShortTitle(f.raw, { shortTitle: e.shortTitle, model: e.model });
  if (sha256(next) !== e.sha256After) { out.conflicts.push(e.chatId); return; }
  deps.backups?.save(e.keySha256, f.raw, e.sha256After); // the original bytes are on disk BEFORE the write
  if (await deps.write(f.key, f.raw, next)) out.written++; else out.conflicts.push(e.chatId);
}

/** Writes exactly the plan's short titles. No AI call. Idempotent: a chat that already carries the plan's bytes is counted, not rewritten; a changed chat is a conflict, never overwritten. */
export async function chatApply(deps: ChatApplyDeps): Promise<ChatApplyResult> {
  if (chatPlanHash(deps.plan.entries) !== deps.plan.planSha256) fail('apply: the plan does not match its own hash');
  const { excluded, wanted, selected } = selectEntries(deps.plan, deps.exclude, deps.only);
  const byKey = new Map(selected.map(e => [e.keySha256, e]));
  const seen = new Set<string>();
  const out: ChatApplyResult = { written: 0, alreadyTitled: 0, conflicts: [], missing: [], excluded: [...excluded].sort(), notSelected: wanted.length - selected.length };
  for await (const f of deps.files) {
    const e = byKey.get(sha256(f.key));
    if (!e) continue;
    seen.add(e.keySha256);
    await applyOne(deps, e, f, out);
  }
  for (const e of selected) if (!seen.has(e.keySha256)) out.missing.push(e.chatId);
  return out;
}
