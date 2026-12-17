// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2291: the round-titles backfill of PUBLISHED community debates (t/2288; PI D-183 (a): $0.60 of the one $1.00 for both backfills).
 * Pure logic over injected reads and a model call, on the shared core (dataMutationCore.ts); the CLI wires the community store and the model.
 *
 * A published debate with a concluding entry and NO `round_titles` is a target. Debates that already have `round_titles` are skipped and counted separately (never
 * overwritten). A debate whose recorded `round_titles_attempt` is `failed` is re-run (TL t/2291#4) and counted separately; any other recorded attempt is final.
 * The dry run makes the real model calls with `runRoundTitles` (Debate Engine's generator, used as is), behind a spend meter that refuses a call whose worst case
 * would pass the cap. Only a `stored` result is planned: the item gains `round_titles` and `round_titles_attempt` (a replaced `failed` attempt keeps its place) and nothing
 * else changes (`onlyRoundTitlesChanged`). A result that is not stored (failed, skipped, no usable title) is LISTED, never written, so a later run tries it again.
 * The plan hash binds the titles (`bindingSha256` = sha256 of the round_titles JSON). Apply makes no model call and asserts that.
 */

import { ActionableError } from '../../../../lib/debate/errors.js';
import { roundCycles } from '../../../../lib/debate/roundCycles.js';
import { parseJsonRobust } from '../../../../lib/debate/helpers.js';
import { redactFieldValue } from '../../../../lib/flight-recorder/redact.js';
import { runRoundTitles, type RoundTitles, type RoundTitlesAttempt, type RoundTitleEntry, ROUND_TITLE_MAX_CHARS } from '../../../../lib/debate/roundTitles.js';
import {
  sha256, planHashOf, assertNoAiSpend, assertAiSpendWithinCap, aiSpendLine, applyEntries,
  type CorePlanEntry, type SpendReading, type BackupDir, type CoreApplyResult,
} from './dataMutationCore.js';
import { parseRoundTrippable, communityIdOfKey, type SourceType } from './leadImageBackfill.js';

function fail(problem: string): never {
  throw new ActionableError({ goal: 'Backfill community round titles', problem, location: 'server/storage/roundTitlesBackfill.ts', nextSteps: ['Nothing was written. Fix the input and run again.'] });
}

export type SkipReason = 'unparseable' | 'not_roundtrip' | 'not_a_debate' | 'id_mismatch' | 'has_round_titles' | 'attempt_final' | 'no_rounds';

export interface TitleTarget { communityId: string; topic: string; transcript: RoundTitleEntry[]; sourceType: SourceType; retryOfFailed: boolean; rounds: number }
export type Classification = { kind: 'target'; target: TitleTarget } | { kind: 'skip'; reason: SkipReason };

const asObject = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

export function classify(key: string, raw: string): Classification {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) {
    try { JSON.parse(raw.replace(/^﻿/, '')); } catch { /* telemetry — silent by design: counted as 'unparseable' */ return { kind: 'skip', reason: 'unparseable' }; }
    return { kind: 'skip', reason: 'not_roundtrip' };
  }
  return classifyParsed(communityIdOfKey(key), parsed.data);
}

/**
 * The skip reason for an item that parsed: not this debate's own file, titles or a final attempt already there, or no rounds to title. A stored public debate needs no `concluding`
 * entry (Debate Engine, p/260#47: `roundCycles` does not need one, and a backfill target is a finished stored debate whose titles are written once); the LIVE rule
 * (`roundTitlesDue`) is unchanged.
 */
function skipReasonOf(id: string | null, d: Record<string, unknown>, attempt: Record<string, unknown> | null, transcript: RoundTitleEntry[]): SkipReason | null {
  if (typeof d.id !== 'string' || d.id === '' || id === null) return 'not_a_debate';
  if (d.id !== id) return 'id_mismatch';
  if (d.round_titles) return 'has_round_titles';
  if (attempt && attempt.outcome !== 'failed') return 'attempt_final';
  return roundCycles(transcript).length > 0 ? null : 'no_rounds';
}

function classifyParsed(id: string | null, d: Record<string, unknown>): Classification {
  const attempt = asObject(d.round_titles_attempt);
  const transcript = Array.isArray(d.transcript) ? d.transcript as RoundTitleEntry[] : [];
  const reason = skipReasonOf(id, d, attempt, transcript);
  if (reason !== null || id === null) return { kind: 'skip', reason: reason ?? 'not_a_debate' };
  const rounds = roundCycles(transcript).length;
  const st = d.source_type;
  const topic = asObject(d.topic);
  return { kind: 'target', target: {
    communityId: id, transcript, retryOfFailed: attempt !== null, rounds,
    topic: typeof topic?.final === 'string' ? topic.final : '',
    sourceType: st === 'url' || st === 'document' || st === 'topic' ? st : 'other',
  } };
}

/** What the plan binds: the sha256 of the round_titles JSON, so a different title or round is a different plan. */
export const titlesHashOf = (t: RoundTitles): string => sha256(JSON.stringify(t));

/** The item with `round_titles` and `round_titles_attempt` set as its last keys and nothing else changed, in the item's own serialization. */
export function applyRoundTitles(raw: string, titles: RoundTitles, attempt: RoundTitlesAttempt): string {
  const parsed = parseRoundTrippable(raw);
  if (!parsed) fail('applyRoundTitles: the file does not round-trip through the standard serializer');
  if (parsed.data.round_titles) fail('applyRoundTitles: the item already has round_titles');
  const { round_titles: _t, round_titles_attempt: _a, ...rest } = parsed.data;
  void _t; void _a;
  return parsed.ser.bom + JSON.stringify({ ...rest, round_titles: titles, round_titles_attempt: attempt }, null, 2) + (parsed.ser.trailingNewline ? '\n' : '');
}

/** True when `after` is `before` with `round_titles` added and `round_titles_attempt` set or replaced, and every other key equal and in order. */
export function onlyRoundTitlesChanged(before: string, after: string): boolean {
  const a = parseRoundTrippable(before);
  const b = parseRoundTrippable(after);
  if (!a || !b || a.data.round_titles !== undefined || b.data.round_titles === undefined || b.data.round_titles_attempt === undefined) return false;
  const strip = (o: Record<string, unknown>): string => { const { round_titles: _t, round_titles_attempt: _a, ...rest } = o; void _t; void _a; return JSON.stringify(rest); };
  return strip(a.data) === strip(b.data);
}

// ── The plan ──

export interface TitlesPlanEntry extends CorePlanEntry {
  communityId: string;
  sourceType: SourceType;
  /** True when the item had a `failed` attempt that this run replaces. */
  retryOfFailed: boolean;
  roundTitles: RoundTitles;
  attempt: RoundTitlesAttempt;
}

/**
 * `detail` (failed outcomes only) is what the generator warned: for a reply with no usable title, the first 200 characters of the reply. It is model output about a
 * published debate, kept ONLY in the private plan file (never in the frozen record, a store or a log), scrubbed of key-like tokens and capped (t/2291, TL p/50#454).
 */
export interface ListedEntry { keySha256: string; communityId: string; outcome: string; reason: string; /** How many rounds the debate has (a count, to tell a long debate's truncated reply from a short one's). */ rounds: number; detail?: string }

export const LISTED_DETAIL_MAX = 300;
/** The warning's text, one line, key-like tokens redacted, at most LISTED_DETAIL_MAX characters. */
export function scrubDetail(err: unknown): string {
  return redactFieldValue('apiKey', String((err as Error)?.message ?? err)).replace(/\s+/g, ' ').trim().slice(0, LISTED_DETAIL_MAX);
}

export interface TitlesPlan {
  ticket: string;
  store: string;
  entries: TitlesPlanEntry[];
  /** Not stored (failed, skipped, no usable title, not attempted): listed, never written. */
  listed: ListedEntry[];
  skipCounts: Record<string, number>;
  /** `<sourceType>:<stored|outcome>` -> count. */
  counts: Record<string, number>;
  /** Targets by kind: first-time and re-runs of a failed attempt. */
  targets: { fresh: number; retryOfFailed: number };
  aiCalls: number;
  aiSpendUsd: number;
  stoppedEarly?: string;
  /** What the model wrote, as counts only (no text), for measuring a prompt or a length cap. Not part of any hash. */
  measure: RoundMeasure;
  planSha256: string;
}

/**
 * Counts over every debate the dry run called the model for. `rawLengths` is the length histogram of the model's OWN titles before the cap (a title of length 46 counts as 46
 * whether or not it was kept), so a cap can be chosen from it. A round is `kept` when the lib stored a title for it; the rest are dropped for exactly one reason:
 * `overCap` (the model's title is longer than the cap), `missing` (the reply has no title for that round), `unparsed` (the reply could not be read as a list at all) or `other`
 * (markup, a link, too short, or a dangling end).
 */
export interface RoundMeasure {
  roundsTotal: number; kept: number; dropped: number;
  droppedBy: { overCap: number; missing: number; unparsed: number; other: number };
  cap: number;
  rawLengths: Record<string, number>;
}

export function emptyMeasure(): RoundMeasure {
  return { roundsTotal: 0, kept: 0, dropped: 0, droppedBy: { overCap: 0, missing: 0, unparsed: 0, other: 0 }, cap: ROUND_TITLE_MAX_CHARS, rawLengths: {} };
}

/** The reply's list of `{round, title}` items: the top-level array, or `titles` of an object; null when it is neither. */
function replyList(reply: string): { round?: unknown; title?: unknown }[] | null {
  let parsed: unknown;
  try { parsed = parseJsonRobust(reply); } catch { /* telemetry — silent by design: an unreadable reply is counted as 'unparsed' */ return null; }
  const list = Array.isArray(parsed) ? parsed : (parsed as { titles?: unknown } | null)?.titles;
  return Array.isArray(list) ? list as { round?: unknown; title?: unknown }[] : null;
}

/** Adds one debate's reply to the counts. `kept` is how many titles the lib stored for it; `rounds` is the debate's round numbers. */
export function measureReply(m: RoundMeasure, reply: string, rounds: readonly number[], kept: number): void {
  m.roundsTotal += rounds.length; m.kept += kept; m.dropped += rounds.length - kept;
  const list = replyList(reply);
  if (list === null) { m.droppedBy.unparsed += rounds.length - kept; return; }
  let over = 0; let missing = 0;
  for (const r of rounds) {
    const hit = list.find(x => x && typeof x === 'object' && Number(x.round) === r);
    if (typeof hit?.title !== 'string') { missing++; continue; }
    const len = hit.title.replace(/\s+/g, ' ').trim().length;
    m.rawLengths[String(len)] = (m.rawLengths[String(len)] ?? 0) + 1;
    if (len > m.cap) over++;
  }
  const dropped = rounds.length - kept;
  const o = Math.min(over, dropped); const mi = Math.min(missing, dropped - o);
  m.droppedBy.overCap += o; m.droppedBy.missing += mi; m.droppedBy.other += dropped - o - mi;
}

export interface TitlesModel {
  /** The usage's model; undefined when it did not resolve (the generator then records 'disabled'). */
  model: string | undefined;
  pricing: { inputPer1M: number; outputPer1M: number } | undefined;
  maxTokens: number;
}

export interface DryRunDeps {
  files: AsyncIterable<{ key: string; raw: string }>;
  model: TitlesModel;
  /** One model call, already behind the spend meter (meteredGenerate); throws when the meter refuses it. */
  generate: (prompt: string) => Promise<{ text: string; model?: string }>;
  /** True once the meter refused a call: the run stops and lists the rest as not attempted. */
  meterStopped: () => boolean;
  meter: SpendReading;
  ticket: string;
  store: string;
  now?: () => Date;
  limit?: number;
}

const bump = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1; };

type One = { kind: 'entry'; entry: TitlesPlanEntry } | { kind: 'listed'; listed: ListedEntry };

async function planOne(deps: DryRunDeps, f: { key: string; raw: string }, t: TitleTarget, measure: RoundMeasure): Promise<One> {
  const keySha256 = sha256(f.key);
  let detail: string | undefined;
  let reply: string | undefined;
  const res = await runRoundTitles({
    topic: t.topic, transcript: t.transcript, model: deps.model.model, pricing: deps.model.pricing, maxTokens: deps.model.maxTokens,
    generate: async (prompt) => { const r = await deps.generate(prompt); reply = r.text; return r; }, warn: (_op, err) => { detail ??= scrubDetail(err); }, ...(deps.now ? { now: deps.now } : {}),
  });
  const attempt = res.round_titles_attempt;
  if (reply !== undefined) measureReply(measure, reply, roundCycles(t.transcript).map(r => r.round), res.round_titles?.items.length ?? 0);
  if (attempt.outcome !== 'stored' || !res.round_titles) {
    return { kind: 'listed', listed: { keySha256, communityId: t.communityId, outcome: attempt.outcome, reason: attempt.reason ?? attempt.outcome, rounds: t.rounds, ...(detail ? { detail } : {}) } };
  }
  const after = applyRoundTitles(f.raw, res.round_titles, attempt);
  if (!onlyRoundTitlesChanged(f.raw, after)) return { kind: 'listed', listed: { keySha256, communityId: t.communityId, outcome: 'error', reason: 'the change is more than the round titles', rounds: t.rounds } };
  return { kind: 'entry', entry: {
    keySha256, sha256Before: sha256(f.raw), sha256After: sha256(after), bindingSha256: titlesHashOf(res.round_titles),
    communityId: t.communityId, sourceType: t.sourceType, retryOfFailed: t.retryOfFailed, roundTitles: res.round_titles, attempt,
  } };
}

export async function dryRun(deps: DryRunDeps): Promise<TitlesPlan> {
  const entries: TitlesPlanEntry[] = [];
  const listed: ListedEntry[] = [];
  const skipCounts: Record<string, number> = {};
  const counts: Record<string, number> = {};
  const targets = { fresh: 0, retryOfFailed: 0 };
  const measure = emptyMeasure();
  let attempted = 0;
  let stoppedEarly: string | undefined;
  for await (const f of deps.files) {
    const c = classify(f.key, f.raw);
    if (c.kind === 'skip') { bump(skipCounts, c.reason); continue; }
    targets[c.target.retryOfFailed ? 'retryOfFailed' : 'fresh']++;
    if (stoppedEarly !== undefined || (deps.limit !== undefined && attempted >= deps.limit)) { bump(skipCounts, 'not_attempted'); continue; }
    attempted++;
    const one = await planOne(deps, f, c.target, measure);
    if (one.kind === 'entry') { entries.push(one.entry); bump(counts, `${c.target.sourceType}:stored`); } else { listed.push(one.listed); bump(counts, `${c.target.sourceType}:${one.listed.outcome}`); }
    if (deps.meterStopped()) stoppedEarly = `the $${deps.meter.cap.toFixed(2)} round-titles share would be passed by the next call: the rest were not attempted`;
  }
  assertAiSpendWithinCap(deps.meter, 'round titles dry run');
  return {
    ticket: deps.ticket, store: deps.store, entries, listed, skipCounts, counts, targets, measure, aiCalls: deps.meter.callCount, aiSpendUsd: deps.meter.spent,
    ...(stoppedEarly ? { stoppedEarly } : {}), planSha256: planHashOf(entries),
  };
}

/** The lines the dry run prints (counts only; no title, id or topic). */
export function summaryLines(plan: TitlesPlan, meter: SpendReading): string[] {
  const lines = [
    aiSpendLine(meter), `planSha256 ${plan.planSha256}`, `writes ${plan.entries.length}`,
    `targets: first-time ${plan.targets.fresh}, re-run of a failed attempt ${plan.targets.retryOfFailed}`, `listed, not written: ${plan.listed.length}`,
  ];
  const m = plan.measure;
  lines.push(`rounds: total ${m.roundsTotal}, kept ${m.kept}, dropped ${m.dropped} (over the ${m.cap}-character cap ${m.droppedBy.overCap}, missing from the reply ${m.droppedBy.missing}, reply unreadable ${m.droppedBy.unparsed}, other ${m.droppedBy.other})`);
  lines.push(`model title lengths before the cap (length:count): ${Object.keys(m.rawLengths).map(Number).sort((a, b) => a - b).map(k => `${k}:${m.rawLengths[String(k)]}`).join(' ')}`);
  for (const k of Object.keys(plan.counts).sort()) lines.push(`${k} ${plan.counts[k]}`);
  for (const k of Object.keys(plan.skipCounts).sort()) lines.push(`skipped ${k} ${plan.skipCounts[k]}`);
  if (plan.stoppedEarly) lines.push(`STOPPED EARLY: ${plan.stoppedEarly}`);
  return lines;
}

// ── Apply ──

export interface ApplyDeps {
  plan: TitlesPlan;
  expectSha256: string;
  frozenSha256: string;
  go: string;
  exclude?: readonly string[];
  /** A canary: apply only these entries of the plan (full key hashes). */
  only?: readonly string[];
  files: AsyncIterable<{ key: string; raw: string }>;
  /** Writes `next` over the item only if it still equals `expectedRaw` (compare and swap); false on a conflict. */
  write: (key: string, expectedRaw: string, next: string) => Promise<boolean>;
  backups: BackupDir;
  meter: SpendReading;
}

/** An entry's titles must be the ones the plan hash binds, short, and for rounds this very debate has (an edited plan file or a changed transcript fails here). */
export function assertEntryBindsTitles(e: TitlesPlanEntry, current: string): void {
  if (titlesHashOf(e.roundTitles) !== e.bindingSha256) fail('apply: the planned titles do not match the signed hash');
  const parsed = parseRoundTrippable(current);
  const transcript = parsed && Array.isArray(parsed.data.transcript) ? parsed.data.transcript as RoundTitleEntry[] : null;
  if (!transcript) fail('apply: the item has no transcript');
  const starts = new Map(roundCycles(transcript).map(r => [r.entryId, r.round]));
  for (const i of e.roundTitles.items) {
    if (typeof i.title !== 'string' || i.title === '' || i.title.length > ROUND_TITLE_MAX_CHARS) fail('apply: a planned round title is empty or over the length limit');
    if (starts.get(i.entry_id) !== i.round) fail('apply: a planned round is not a round of this debate\'s transcript');
  }
}

export async function apply(deps: ApplyDeps): Promise<CoreApplyResult> {
  assertNoAiSpend(deps.meter, 'round titles apply (before)');
  const res = await applyEntries<TitlesPlanEntry>({
    entries: deps.plan.entries, planSha256: deps.plan.planSha256, expectSha256: deps.expectSha256, frozenSha256: deps.frozenSha256, go: deps.go,
    ...(deps.exclude ? { exclude: deps.exclude } : {}), ...(deps.only ? { only: deps.only } : {}), files: deps.files, write: deps.write, backups: deps.backups,
    prepare: async (e, current) => {
      assertEntryBindsTitles(e, current);
      const next = applyRoundTitles(current, e.roundTitles, e.attempt);
      if (!onlyRoundTitlesChanged(current, next)) fail('apply: the change is more than the round titles');
      return next;
    },
  });
  assertNoAiSpend(deps.meter, 'round titles apply (after)');
  return res;
}
