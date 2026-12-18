// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2150 (D-162): the pure core of the debate-title backfill. No network, no storage, no clock: the CLI
 * (taxonomy-editor/scripts/backfillDebateTitles.ts) feeds it blobs or files and a draft function.
 *
 * What the backfill does, and nothing else: for a debate with no non-empty `topic.title`, add `topic.title`,
 * `topic.title_provenance` and `topic.title_model`. It never touches `topic.final`, the top-level `title`, the
 * transcript or any other field (`onlyTitleFieldsAdded` proves it per file), and it never writes a fallback title.
 *
 * Two phases, because a title costs money and a write must be exactly what the PI signed:
 *   DRY RUN  reads every debate, makes the AI calls under a hard spend cap, and produces a PLAN (key hash, the
 *            sha256 of the file before, the proposed title). Nothing is written.
 *   APPLY    reads the signed plan and writes exactly its titles, with no AI call. A file whose sha256 no longer
 *            matches the plan (a user edited it) is skipped and listed, never overwritten.
 */

import { createHash } from 'node:crypto';
import { ActionableError } from '../../../../lib/debate/errors.js';

function fail(problem: string): never {
  throw new ActionableError({
    goal: 'Backfill debate titles',
    problem,
    location: 'server/storage/debateTitleBackfill.ts',
    nextSteps: ['Stop the run and read the plan and the listed skips before trying again'],
  });
}

export type TargetClass = 'url_or_document' | 'long_topic';
export type SkipReason = 'has_title' | 'topic_le_60' | 'other_source_type' | 'not_a_debate' | 'not_roundtrip' | 'no_source_text' | 'unparseable';

/** The PI's rule D-159: a typed topic is titled only when it is longer than this. */
export const LONG_TOPIC_MIN_CHARS = 61;

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

// ── Reading a debate file ──

interface Serialization { bom: string; trailingNewline: boolean }

/** Parses `raw` and proves the standard serializer (JSON.stringify(x, null, 2), as debateStore writes it) reproduces it
 *  byte for byte, so rewriting changes nothing but the added fields. Null when it does not. */
function parseRoundTrippable(raw: string): { data: Record<string, unknown>; ser: Serialization } | null {
  const bom = raw.startsWith('﻿') ? '﻿' : '';
  const body = raw.slice(bom.length);
  let data: unknown;
  try { data = JSON.parse(body); } catch { /* telemetry — silent by design: an unparseable file is classified and counted as a skip, not an error */ return null; }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) return null;
  const trailingNewline = body.endsWith('\n');
  const again = JSON.stringify(data, null, 2) + (trailingNewline ? '\n' : '');
  return again === body ? { data: data as Record<string, unknown>, ser: { bom, trailingNewline } } : null;
}

function topicOf(d: Record<string, unknown>): Record<string, unknown> | null {
  const t = d.topic;
  return t !== null && typeof t === 'object' && !Array.isArray(t) ? t as Record<string, unknown> : null;
}

export interface Target {
  cls: TargetClass;
  debateId: string;
  /** For `url_or_document`: the source type, reference and text; for `long_topic`: the topic text in `topicText`. */
  sourceType: 'url' | 'document' | 'topic';
  sourceRef: string;
  sourceContent: string;
  topicText: string;
  /** A community debate's source debate id (community_metadata.original_id; private, used only to look the source's
   *  title up in memory and never written to a plan, a log or a file). Absent for a debate that is not a community copy. */
  originalId?: string;
  /** sha256 of this debate's topic.final: a community copy reuses its source's title only when the two finals are identical. */
  topicFinalSha256: string;
}

export type Classification = { kind: 'target'; target: Target } | { kind: 'skip'; reason: SkipReason };

/** Which debates the backfill titles (D-162): url/document without a topic title, and typed topics over 60 characters
 *  without one. Everything else is skipped with a reason, so the counts add up. */
function skipOfUnparsed(raw: string): Classification {
  // "not JSON at all" is different from "valid JSON this serializer would reformat": the second is listed, not rewritten.
  let any: unknown;
  try { any = JSON.parse(raw.replace(/^﻿/, '')); } catch { /* telemetry — silent by design: counted as the skip reason 'unparseable' */ return { kind: 'skip', reason: 'unparseable' }; }
  return { kind: 'skip', reason: any !== null && typeof any === 'object' && !Array.isArray(any) ? 'not_roundtrip' : 'not_a_debate' };
}

function finalHash(topic: Record<string, unknown>): string {
  return sha256(typeof topic.final === 'string' ? topic.final : '');
}

function originalIdOf(d: Record<string, unknown>): string | undefined {
  const cm = d.community_metadata;
  const id = cm !== null && typeof cm === 'object' ? (cm as Record<string, unknown>).original_id : undefined;
  return typeof id === 'string' && id !== '' ? id : undefined;
}

type TargetBase = Pick<Target, 'debateId' | 'sourceRef' | 'originalId' | 'topicFinalSha256'>;

function urlOrDocumentTarget(d: Record<string, unknown>, base: TargetBase, sourceType: 'url' | 'document'): Classification {
  const content = typeof d.source_content === 'string' ? d.source_content : '';
  if (content.trim() === '') return { kind: 'skip', reason: 'no_source_text' };
  return { kind: 'target', target: { ...base, cls: 'url_or_document', sourceType, sourceContent: content, topicText: '' } };
}

function topicTarget(topic: Record<string, unknown>, base: TargetBase): Classification {
  const fin = typeof topic.final === 'string' ? topic.final : '';
  if (fin.length < LONG_TOPIC_MIN_CHARS) return { kind: 'skip', reason: 'topic_le_60' };
  return { kind: 'target', target: { ...base, cls: 'long_topic', sourceType: 'topic', sourceRef: '', sourceContent: '', topicText: fin } };
}

export function classify(raw: string): Classification {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) return skipOfUnparsed(raw);
  const d = parsed.data;
  const topic = topicOf(d);
  if (!topic || typeof d.id !== 'string' || d.id === '') return { kind: 'skip', reason: 'not_a_debate' };
  if (typeof topic.title === 'string' && topic.title.trim() !== '') return { kind: 'skip', reason: 'has_title' };
  const originalId = originalIdOf(d);
  const base = { debateId: d.id, sourceRef: typeof d.source_ref === 'string' ? d.source_ref : '', topicFinalSha256: finalHash(topic), ...(originalId ? { originalId } : {}) };
  if (d.source_type === 'url' || d.source_type === 'document') return urlOrDocumentTarget(d, base, d.source_type);
  if (d.source_type === 'topic') return topicTarget(topic, base);
  return { kind: 'skip', reason: 'other_source_type' };
}

// ── Writing the title ──

export interface TitleWrite { title: string; provenance: 'ai-drafted' | 'human-edited'; model?: string }

/** The file text with the three topic fields added, serialized exactly as before. Throws if the file is not a target. */
export function applyTitle(raw: string, w: TitleWrite): string {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) fail('applyTitle: the file does not round-trip');
  const topic = topicOf(parsed.data);
  if (!topic) fail('applyTitle: the file has no topic object');
  if (typeof topic.title === 'string' && topic.title.trim() !== '') fail('applyTitle: the topic already has a title');
  topic.title = w.title;
  topic.title_provenance = w.provenance;
  if (w.model !== undefined) topic.title_model = w.model;
  const next = parsed.ser.bom + JSON.stringify(parsed.data, null, 2) + (parsed.ser.trailingNewline ? '\n' : '');
  if (!onlyTitleFieldsAdded(raw, next)) fail('applyTitle: a field other than the title fields would change');
  return next;
}

/** True when `after` differs from `before` only by the three added topic fields (structural, field by field). */
export function onlyTitleFieldsAdded(before: string, after: string): boolean {
  const b = parseRoundTrippable(before)?.data;
  const a = parseRoundTrippable(after)?.data;
  if (!b || !a) return false;
  const bt = topicOf(b); const at = topicOf(a);
  if (!bt || !at) return false;
  const added = new Set(['title', 'title_provenance', 'title_model']);
  const { topic: _bt, ...bRest } = b; const { topic: _at, ...aRest } = a;
  if (JSON.stringify(bRest) !== JSON.stringify(aRest)) return false;
  for (const k of Object.keys(bt)) if (JSON.stringify(bt[k]) !== JSON.stringify(at[k])) return false;
  return Object.keys(at).every(k => k in bt || added.has(k)) && 'title' in at && 'title_provenance' in at && !('title' in bt);
}

// ── The spend meter (D-162: a hard cap that stops BEFORE the call that could pass it) ──

export interface Price { inputPer1M: number; outputPer1M: number }

export class SpendMeter {
  private spentUsd = 0;
  private stopped = false;
  private calls = 0;
  constructor(private readonly capUsd: number, private readonly price: Price) {
    if (!(capUsd > 0) || !Number.isFinite(capUsd)) fail('SpendMeter: the cap must be a positive number');
  }
  get spent(): number { return this.spentUsd; }
  get cap(): number { return this.capUsd; }
  get isStopped(): boolean { return this.stopped; }
  get callCount(): number { return this.calls; }
  /** Worst-case cost of a call: every estimated input token and every allowed output token, at the model's price. */
  worstCase(estInputTokens: number, maxOutputTokens: number): number {
    return (estInputTokens * this.price.inputPer1M + maxOutputTokens * this.price.outputPer1M) / 1e6;
  }
  /** Reserve nothing, but refuse (and stay stopped for the rest of the run) when the worst case would pass the cap. */
  permit(estInputTokens: number, maxOutputTokens: number): boolean {
    if (this.stopped) return false;
    if (this.spentUsd + this.worstCase(estInputTokens, maxOutputTokens) > this.capUsd) { this.stopped = true; return false; }
    return true;
  }
  /** Record a finished call from the provider's usage. A call with no usage is charged its worst case. */
  record(usage: { promptTokens?: number; completionTokens?: number } | undefined, estInputTokens: number, maxOutputTokens: number): number {
    this.calls++;
    const hasUsage = usage !== undefined && (typeof usage.promptTokens === 'number' || typeof usage.completionTokens === 'number');
    const cost = hasUsage
      ? ((usage?.promptTokens ?? 0) * this.price.inputPer1M + (usage?.completionTokens ?? 0) * this.price.outputPer1M) / 1e6
      : this.worstCase(estInputTokens, maxOutputTokens);
    this.spentUsd += cost;
    return cost;
  }
}

/** A conservative token estimate for budgeting: 3 characters per token, plus the prompt template. */
export function estimateInputTokens(promptChars: number, templateTokens = 800): number {
  return Math.ceil(promptChars / 3) + templateTokens;
}

// ── The plan (the dry run's output, signed by the PI, read by apply) ──

export interface PlanEntry {
  /** sha256 of the store's key (blob name or relative path), so a plan holds no user id. */
  keySha256: string;
  debateId: string;
  cls: TargetClass;
  /** sha256 of the file's text before the write; apply refuses a file that no longer matches. */
  sha256Before: string;
  sha256After: string;
  title: string;
  provenance: 'ai-drafted' | 'human-edited';
  model?: string;
  /** True when the title was copied from the debate's source (a community copy), so no AI call was made for it. */
  reusedFromSource?: boolean;
}

/** A debate's title as the user-area pass saw it, by debate id: the input to the community pass (D-162, TL p/50#372). */
export interface KnownTitle { title: string; provenance: 'ai-drafted' | 'human-edited'; model?: string; topicFinalSha256: string }

export interface SkippedEntry { keySha256: string; debateId: string; reason: string }

export interface Plan {
  ticket: string;
  store: string;
  model: string;
  capUsd: number;
  spentUsd: number;
  calls: number;
  capReached: boolean;
  entries: PlanEntry[];
  /** debate id -> title for every debate this run titled or found already titled; feeds the community pass. In memory only: not part of the signed plan. */
  titleIndex: Record<string, KnownTitle>;
  /** Failed or fallback drafts, cap-skipped debates and conflicts: listed, never written. */
  listed: SkippedEntry[];
  /** How many files each reason skipped. */
  skipCounts: Record<string, number>;
  /** sha256 over the sorted (keySha256, sha256Before, sha256After) triples: the hash the TL's go binds to. */
  planSha256: string;
}

export function planHash(entries: readonly PlanEntry[]): string {
  const lines = entries.map(e => `${e.keySha256}\t${e.sha256Before}\t${e.sha256After}`).sort();
  return sha256(lines.join('\n'));
}

// ── The dry run ──

export interface DraftResult { title: string; provenance: 'ai-drafted' | 'fallback'; model?: string }

export interface DryRunDeps {
  /** Every debate file of the store: an opaque key (blob name or path) and the file text. */
  files: AsyncIterable<{ key: string; raw: string }>;
  /** One title call for a target. Must use `meter` through its generate function. Returns null when nothing is drafted. */
  draft: (target: Target) => Promise<DraftResult | null>;
  meter: SpendMeter;
  ticket: string;
  store: string;
  model: string;
  /** Titles of the source debates (from the user-area pass). A community debate whose original_id is here reuses that title, no call. */
  sourceTitles?: ReadonlyMap<string, KnownTitle>;
  /** Only this class is titled (TL ruling t/2150, D-163): a target of the other class is counted as 'class_filtered', never drafted, never in the plan. */
  onlyClass?: TargetClass;
}

/** A debate that already has a title: its id and title, for the community pass (provenance 'human-edited' when none is recorded). */
function existingTitleOf(raw: string): { id: string; known: KnownTitle } | null {
  const parsed = parseRoundTrippable(raw);
  const topic = parsed ? topicOf(parsed.data) : null;
  if (!parsed || !topic || typeof parsed.data.id !== 'string' || typeof topic.title !== 'string' || topic.title.trim() === '') return null;
  const prov = topic.title_provenance === 'ai-drafted' ? 'ai-drafted' : 'human-edited';
  return { id: parsed.data.id, known: { title: topic.title, provenance: prov, topicFinalSha256: finalHash(topic), ...(typeof topic.title_model === 'string' ? { model: topic.title_model } : {}) } };
}

type Outcome =
  | { kind: 'entry'; entry: PlanEntry; known: KnownTitle }
  | { kind: 'listed'; reason: string };

const isoModel = (m: string | undefined): { model?: string } => (m !== undefined ? { model: m } : {});

/** One target: reuse the source's title when it is known (a community copy), else draft it under the spend cap. */
async function titleOne(deps: DryRunDeps, f: { key: string; raw: string }, t: Target): Promise<Outcome> {
  const keySha256 = sha256(f.key);
  const base = { keySha256, debateId: t.debateId, cls: t.cls, sha256Before: sha256(f.raw) };
  // A community copy takes its source's title when the source is known and titled (no call, no spend). A source that is
  // gone (no entry) means the community debate is titled on its own.
  // Community (p/79#9): only when the copy's topic.final is identical to the source's; an edited copy is titled on its own.
  const candidate = t.originalId ? deps.sourceTitles?.get(t.originalId) : undefined;
  const src = candidate && candidate.topicFinalSha256 === t.topicFinalSha256 ? candidate : undefined;
  if (src) {
    const after = applyTitle(f.raw, { title: src.title, provenance: src.provenance, ...isoModel(src.model) });
    return { kind: 'entry', known: src, entry: { ...base, sha256After: sha256(after), title: src.title, provenance: src.provenance, ...isoModel(src.model), reusedFromSource: true } };
  }
  if (deps.meter.isStopped) return { kind: 'listed', reason: 'not_attempted_spend_cap' };
  let drafted: DraftResult | null = null;
  try { drafted = await deps.draft(t); } catch { /* telemetry — silent by design: a failed draft is listed as 'no_draft' in the plan */ drafted = null; }
  if (deps.meter.isStopped && drafted?.provenance !== 'ai-drafted') return { kind: 'listed', reason: 'not_attempted_spend_cap' };
  // TL p/50#371 (3): a failed or fallback draft is skipped and listed; no fallback title is ever written.
  if (!drafted || drafted.provenance !== 'ai-drafted' || !drafted.model) return { kind: 'listed', reason: drafted ? 'fallback_not_written' : 'no_draft' };
  const after = applyTitle(f.raw, { title: drafted.title, provenance: 'ai-drafted', model: drafted.model });
  const known: KnownTitle = { title: drafted.title, provenance: 'ai-drafted', model: drafted.model, topicFinalSha256: t.topicFinalSha256 };
  return { kind: 'entry', known, entry: { ...base, sha256After: sha256(after), title: drafted.title, provenance: 'ai-drafted', model: drafted.model } };
}

export async function dryRun(deps: DryRunDeps): Promise<Plan> {
  const entries: PlanEntry[] = [];
  const listed: SkippedEntry[] = [];
  const skipCounts: Record<string, number> = {};
  const titleIndex: Record<string, KnownTitle> = {};
  const bump = (r: string) => { skipCounts[r] = (skipCounts[r] ?? 0) + 1; };
  for await (const f of deps.files) {
    const c = classify(f.raw);
    if (c.kind === 'skip') {
      bump(c.reason);
      const k = c.reason === 'has_title' ? existingTitleOf(f.raw) : null;
      if (k) titleIndex[k.id] = k.known;
      continue;
    }
    if (deps.onlyClass !== undefined && c.target.cls !== deps.onlyClass) { bump('class_filtered'); continue; }
    const out = await titleOne(deps, f, c.target);
    if (out.kind === 'entry') { entries.push(out.entry); titleIndex[c.target.debateId] = out.known; continue; }
    listed.push({ keySha256: sha256(f.key), debateId: c.target.debateId, reason: out.reason });
    bump(out.reason);
  }
  return {
    ticket: deps.ticket, store: deps.store, model: deps.model, capUsd: deps.meter.cap, spentUsd: Number(deps.meter.spent.toFixed(6)),
    calls: deps.meter.callCount, capReached: deps.meter.isStopped, entries, titleIndex, listed, skipCounts, planSha256: planHash(entries),
  };
}

// ── Apply ──

export interface ApplyDeps {
  plan: Plan;
  files: AsyncIterable<{ key: string; raw: string }>;
  /** Writes `next` over the file only if it still equals `expectedRaw`; false on a conflict. */
  write: (key: string, expectedRaw: string, next: string) => Promise<boolean>;
  /** Full keySha256 values to leave out of THIS plan (TL ruling t/2150, p/50#400): nothing is written for them. Each must be in the plan. */
  exclude?: readonly string[];
  /** A CANARY (TL t/2150#58): write only these entries (full key hashes, each in the plan and not excluded). The plan and exclude hashes still bind; every other entry is counted as `notSelected` and nothing is written for it. */
  only?: readonly string[];
  /** Saves the file's CURRENT bytes before each write (TL t/2150#58): `BackupDir` of dataMutationCore.ts. A save that throws stops the run before that write. */
  backups?: { save(keySha256: string, before: string, sha256After: string): void };
}

export interface ApplyResult { written: number; alreadyTitled: number; conflicts: string[]; missing: string[]; /** keySha256 of every entry left out on purpose. */ excluded: string[]; /** Entries of the plan not written because `only` named others (0 when `only` is not used). */ notSelected: number }

/** The keys to leave out of this plan: each must be a full 64-hex key hash that the plan holds, or the apply refuses before any write. */
function exclusionSet(plan: Plan, exclude: readonly string[] | undefined): Set<string> {
  const excluded = new Set(exclude ?? []);
  const inPlan = new Set(plan.entries.map(e => e.keySha256));
  for (const x of excluded) if (!/^[0-9a-f]{64}$/.test(x) || !inPlan.has(x)) fail(`apply: --exclude-key-sha256 ${x.slice(0, 16)} is not a full key hash in this plan; refusing to write`);
  return excluded;
}

/** The keys a canary may write: each must be a full 64-hex key hash that the plan holds and that is not excluded, or the apply refuses before any write. */
function onlySet(plan: Plan, excluded: ReadonlySet<string>, only: readonly string[] | undefined): Set<string> | null {
  if (only === undefined) return null;
  if (only.length === 0) fail('apply: --only was given with no key hash; refusing to write');
  const inPlan = new Set(plan.entries.map(e => e.keySha256));
  const out = new Set(only);
  for (const x of out) {
    if (!/^[0-9a-f]{64}$/.test(x) || !inPlan.has(x)) fail(`apply: --only ${x.slice(0, 16)} is not a full key hash in this plan; refusing to write`);
    if (excluded.has(x)) fail(`apply: --only ${x.slice(0, 16)} is also excluded; refusing to write`);
  }
  return out;
}

/** Writes exactly the plan's titles. No AI call. Idempotent: a file that already carries the plan's title is counted, not rewritten. */
export async function apply(deps: ApplyDeps): Promise<ApplyResult> {
  if (planHash(deps.plan.entries) !== deps.plan.planSha256) fail('apply: the plan does not match its own hash');
  const excluded = exclusionSet(deps.plan, deps.exclude);
  const only = onlySet(deps.plan, excluded, deps.only);
  const wanted = deps.plan.entries.filter(e => !excluded.has(e.keySha256));
  const selected = only === null ? wanted : wanted.filter(e => only.has(e.keySha256));
  const byKey = new Map(selected.map(e => [e.keySha256, e]));
  const seen = new Set<string>();
  const out: ApplyResult = { written: 0, alreadyTitled: 0, conflicts: [], missing: [], excluded: [...excluded].sort(), notSelected: wanted.length - selected.length };
  for await (const f of deps.files) {
    const e = byKey.get(sha256(f.key));
    if (!e) continue;
    seen.add(e.keySha256);
    if (sha256(f.raw) === e.sha256After) { out.alreadyTitled++; continue; }
    if (sha256(f.raw) !== e.sha256Before) { out.conflicts.push(e.debateId); continue; }
    const next = applyTitle(f.raw, { title: e.title, provenance: e.provenance, ...(e.model !== undefined ? { model: e.model } : {}) });
    if (sha256(next) !== e.sha256After) { out.conflicts.push(e.debateId); continue; }
    deps.backups?.save(e.keySha256, f.raw, e.sha256After); // the original bytes are on disk BEFORE the write
    if (await deps.write(f.key, f.raw, next)) out.written++; else out.conflicts.push(e.debateId);
  }
  for (const e of selected) if (!seen.has(e.keySha256)) out.missing.push(e.debateId);
  return out;
}
