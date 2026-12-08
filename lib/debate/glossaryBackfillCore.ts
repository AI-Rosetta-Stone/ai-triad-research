// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Glossary backfill core (t/1535; design lib/debate/design/t1535-glossary-backfill.md, SO t/1535#4).
 * Pure and injectable: no network and no repo paths here, so the cap, retry, insertion and digest rules are testable.
 * The CLI (glossaryBackfillCli.ts) wires the real model call and the data directory.
 */

import { createHash } from 'node:crypto';
import { validateDebateGlossary, type DebateGlossary } from './debateGlossary.js';
import { detectBillingFailure, isBillingFailureError } from './billingFailure.js';

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

/** The one hash form of the freeze (`hash_form: lf-normalised-utf8`): CRLF read as LF, so a Windows working tree, a clean LF clone and the committed blob (index form under text=auto) agree. */
export const HASH_FORM = 'lf-normalised-utf8';
export const lfSha = (text: string): string => sha256(text.replace(/\r\n/g, '\n'));

// ── Top-level scan and insertion (condition 1) ───────────────

export interface TopLevelScan {
  /** Top-level keys of the document's root object. */
  keys: Set<string>;
  /** Index of the root object's closing brace. */
  closeIndex: number;
}

export type ScanResult = { ok: true; scan: TopLevelScan } | { ok: false; reason: string };

/** String- and escape-aware scan of a JSON document whose root is one object. Not a regex on text. */
const WS = ' \t\r\n';

function skipWhitespace(text: string, from: number): number {
  let i = from;
  while (i < text.length && WS.includes(text[i])) i++;
  return i;
}

/** Index of the closing quote of the string that opens at `start`, or -1 when it never closes. */
function endOfString(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
  return i < text.length ? i : -1;
}

/** The key whose string spans [start, end], when a colon follows it; null when it is a value; undefined when unreadable. */
function keyIfFollowedByColon(text: string, start: number, end: number): string | null | undefined {
  if (text[skipWhitespace(text, end + 1)] !== ':') return null;
  try { return JSON.parse(text.slice(start, end + 1)) as string; } catch { return undefined; }
}

/** The string that opens at `start`: where it ends and, when it sits where a top-level key can, the key it names (else null). */
function readString(text: string, start: number, keyPosition: boolean): { end: number; key: string | null } | { reason: string } {
  const end = endOfString(text, start);
  if (end < 0) return { reason: 'unterminated string' };
  if (!keyPosition) return { end, key: null };
  const key = keyIfFollowedByColon(text, start, end);
  return key === undefined ? { reason: 'unreadable key' } : { end, key };
}

export function scanTopLevel(text: string): ScanResult {
  let i = skipWhitespace(text, 0);
  if (text[i] !== '{') return { ok: false, reason: 'the root is not an object' };
  let depth = 0;
  let prevSig = '';
  const keys = new Set<string>();
  for (; i < text.length; i++) {
    const c = text[i];
    if (WS.includes(c)) continue;
    if (c === '"') {
      const s = readString(text, i, depth === 1 && (prevSig === '{' || prevSig === ','));
      if ('reason' in s) return { ok: false, reason: s.reason };
      if (s.key !== null) keys.add(s.key);
      i = s.end;
      prevSig = '"';
      continue;
    }
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') depth--;
    if (depth === 0) {
      if (skipWhitespace(text, i + 1) < text.length) return { ok: false, reason: 'trailing content after the root object' };
      return { ok: true, scan: { keys, closeIndex: i } };
    }
    prevSig = c;
  }
  return { ok: false, reason: 'the root object is not closed' };
}

export type InsertResult = { ok: true; text: string } | { ok: false; status: 'mixed_eol' | 'already_has_glossary' | 'unscannable'; reason: string };

/** Index just after the last non-whitespace byte before `closeIndex`. */
function insertionPoint(text: string, closeIndex: number): number {
  let p = closeIndex;
  while (p > 0 && ' \t\r\n'.includes(text[p - 1])) p--;
  return p;
}

/** Line ending of a document: 'lf', 'crlf' (every newline is CRLF, no lone CR) or 'mixed'. */
export function lineEnding(text: string): 'lf' | 'crlf' | 'mixed' {
  const crlf = (text.match(/\r\n/g) ?? []).length;
  const lf = (text.match(/\n/g) ?? []).length;
  const cr = (text.match(/\r/g) ?? []).length;
  if (crlf === 0 && cr === 0) return 'lf';
  return crlf === lf && cr === crlf ? 'crlf' : 'mixed';
}

/**
 * Insert the glossary as the last top-level key and change nothing else. A file that is CRLF throughout (the Windows
 * working tree under `* text=auto`; the index holds LF) gets the block with CRLF, so it stays consistent. Mixed line
 * endings, an existing key and unscannable text are refused, never guessed.
 */
export function insertGlossary(old: string, glossary: DebateGlossary): InsertResult {
  const eol = lineEnding(old);
  if (eol === 'mixed') return { ok: false, status: 'mixed_eol', reason: 'the file mixes line endings; not guessed' };
  const s = scanTopLevel(old);
  if (!s.ok) return { ok: false, status: 'unscannable', reason: s.reason };
  if (s.scan.keys.has('glossary')) return { ok: false, status: 'already_has_glossary', reason: 'a top-level glossary key exists' };
  const p = insertionPoint(old, s.scan.closeIndex);
  const nl = eol === 'crlf' ? '\r\n' : '\n';
  const block = JSON.stringify(glossary, null, 2).split('\n').join(`${nl}  `);
  return { ok: true, text: `${old.slice(0, p)},${nl}  "glossary": ${block}${old.slice(p)}` };
}

export interface InsertionCheck { ok: boolean; problems: string[] }

/** Proves `next` is `old` plus exactly one inserted top-level glossary key (design §3 condition 5). */
export function verifyInsertion(old: string, next: string, transcriptLength?: number): InsertionCheck {
  const problems: string[] = [];
  const so = scanTopLevel(old);
  if (!so.ok) return { ok: false, problems: [`old is unscannable: ${so.reason}`] };
  const p = insertionPoint(old, so.scan.closeIndex);
  const head = old.slice(0, p);
  const tail = old.slice(p);
  if (!next.startsWith(head)) problems.push('the new text does not start with the old text up to the insertion point');
  if (!next.endsWith(tail)) problems.push('the new text does not end with the old tail (whitespace, closing brace and anything after)');
  let a: Record<string, unknown> = {};
  let b: Record<string, unknown> = {};
  try { a = JSON.parse(old) as Record<string, unknown>; b = JSON.parse(next) as Record<string, unknown>; } catch (e) { problems.push(`unparseable: ${String(e)}`); }
  if (problems.length === 0) {
    const { glossary, ...rest } = b;
    if (JSON.stringify(rest) !== JSON.stringify(a)) problems.push('the parsed documents differ beyond the glossary key');
    const v = validateDebateGlossary(glossary, transcriptLength === undefined ? {} : { transcriptLength });
    if (!v.ok) problems.push(`glossary invalid: ${v.issues.slice(0, 3).map(i => `${i.field} ${i.message}`).join('; ')}`);
  }
  return { ok: problems.length === 0, problems };
}

// ── Price table keyed by date (condition 3) ──────────────────

export interface Price { inPer1M: number; outPer1M: number; cachedPer1M: number }
interface PriceStep extends Price { from: string }

/** ai-models.json "_pricing_provenance": the gemini-3.6-flash promo ends 2026-12-31 and doubles on 2027-01-01. */
const PRICE_TABLE: Record<string, PriceStep[]> = {
  'gemini-3.6-flash': [
    { from: '2026-01-01', inPer1M: 0.75, outPer1M: 3.75, cachedPer1M: 0.075 },
    { from: '2027-01-01', inPer1M: 1.5, outPer1M: 7.5, cachedPer1M: 0.15 },
  ],
};

export function priceFor(model: string, isoDate: string): Price {
  const steps = PRICE_TABLE[model];
  if (!steps) throw new Error(`No price for model "${model}" in the backfill price table; add it before running`);
  const day = isoDate.slice(0, 10);
  const step = [...steps].reverse().find(s => s.from <= day);
  if (!step) throw new Error(`No price for ${model} on ${day}`);
  return step;
}

export interface UsageTokens { promptTokens?: number; completionTokens?: number; cachedTokens?: number; totalTokens?: number }

export function costUsd(usage: UsageTokens, price: Price): number {
  const prompt = usage.promptTokens ?? 0;
  const cached = Math.min(usage.cachedTokens ?? 0, prompt);
  let out = usage.completionTokens ?? 0;
  if (usage.totalTokens && usage.totalTokens > prompt + out) out = usage.totalTokens - prompt; // thinking tokens bill as output
  return ((prompt - cached) * price.inPer1M + cached * price.cachedPer1M + out * price.outPer1M) / 1e6;
}

// ── Ledger (conditions 1-2) ──────────────────────────────────

export type LedgerOutcome = 'ok' | 'failed' | 'no_terms' | 'refused' | 'skipped_cap' | 'aborted' | 'superseded';

export interface LedgerLine {
  file: string;
  ts: string;
  outcome: LedgerOutcome;
  /** True for a line that spent a model call (counts as an attempt). */
  attempt: boolean;
  costUsd: number;
  inTokens?: number;
  outTokens?: number;
  model?: string;
  entries?: number;
  dropped?: number;
  reason?: string;
}

export const MAX_ATTEMPTS = 2;

export interface LedgerStore {
  read(): LedgerLine[];
  append(line: LedgerLine): void;
}

export function memoryLedger(initial: LedgerLine[] = []): LedgerStore & { lines: LedgerLine[] } {
  const lines = [...initial];
  return { lines, read: () => [...lines], append: l => { lines.push(l); } };
}

export function ledgerSummary(lines: readonly LedgerLine[]): { spent: number; attempts: Map<string, number>; done: Set<string> } {
  const attempts = new Map<string, number>();
  const done = new Set<string>();
  let spent = 0;
  for (const l of lines) {
    spent += l.costUsd;
    if (l.attempt) attempts.set(l.file, (attempts.get(l.file) ?? 0) + 1);
    if (l.outcome === 'ok' || l.outcome === 'no_terms') done.add(l.file);
    if (l.outcome === 'superseded') done.delete(l.file); // the debate changed after the freeze: its earlier outcome no longer counts
  }
  return { spent, attempts, done };
}

// ── The run ──────────────────────────────────────────────────

export interface BackfillTarget {
  file: string;
  text: string;
  /** Characters the model will read (the transcript); the file is mostly other data. Defaults to the file length. */
  promptChars?: number;
}

export interface PassOutcome {
  glossary: DebateGlossary | undefined;
  /** Terms the pass dropped as ungrounded. */
  dropped: number;
  model?: string;
  usage: UsageTokens;
  transcriptLength: number;
}

export interface RunBackfillInput {
  targets: readonly BackfillTarget[];
  model: string;
  capUsd: number;
  now: () => Date;
  ledger: LedgerStore;
  /** Runs the glossary pass for one debate. May throw; tokens spent before a throw go in `usageOnError`. */
  runPass: (target: BackfillTarget) => Promise<PassOutcome>;
  /** Called with the staged text of each completed debate. */
  stage: (file: string, text: string) => void;
  /** Worst-case output tokens of one call (the usage id's maxTokens) and a chars-per-token floor for the prompt estimate. */
  maxOutputTokens: number;
  charsPerToken?: number;
  /** Prompt characters beyond the transcript (instructions); added to the worst-case estimate. */
  promptOverheadChars?: number;
}

export interface BackfillItem {
  file: string;
  status: LedgerOutcome | 'already_done' | 'max_attempts' | 'not_run';
  inputSha: string;
  outputSha?: string;
  dropped?: number;
  entries?: number;
}

export interface BackfillResult {
  items: BackfillItem[];
  spentUsd: number;
  stoppedByCap: boolean;
  /** Set when the run aborted: a systemic failure (billing, auth, no key) or the circuit breaker. */
  abortedReason?: string;
}

function worstCaseCost(target: BackfillTarget, input: RunBackfillInput, price: Price): number {
  const cpt = input.charsPerToken ?? 3;
  const promptTokens = Math.ceil(((target.promptChars ?? target.text.length) + (input.promptOverheadChars ?? 8000)) / cpt);
  return costUsd({ promptTokens, completionTokens: input.maxOutputTokens }, price);
}

/**
 * Typical-case estimate for the targets not yet done, priced at the rate of `now`. The run refuses to start when it
 * exceeds the cap (a run that would cross the 2027-01-01 price step is therefore refused unless the cap was raised).
 */
export function estimateRemaining(input: { targets: readonly BackfillTarget[]; model: string; now: () => Date; ledger: LedgerStore; typicalOutputTokens: number; charsPerToken?: number; promptOverheadChars?: number }): number {
  const price = priceFor(input.model, input.now().toISOString());
  const { done } = ledgerSummary(input.ledger.read());
  const cpt = input.charsPerToken ?? 3;
  return input.targets.filter(t => !done.has(t.file)).reduce((sum, t) => {
    const promptTokens = Math.ceil(((t.promptChars ?? t.text.length) + (input.promptOverheadChars ?? 8000)) / cpt);
    return sum + costUsd({ promptTokens, completionTokens: input.typicalOutputTokens }, price);
  }, 0);
}

/** A failed pass that still spent tokens (a call that returned, then failed to parse): carries them so the ledger counts the spend. */
export class PassFailure extends Error {
  /** `systemic`: the failure is not about this debate (billing, auth, no key), so the run must stop and no attempt is spent. */
  constructor(message: string, readonly usage: UsageTokens, readonly systemic = false) { super(message); this.name = 'PassFailure'; }
}

/** Consecutive failed calls after which the run stops (a broken endpoint or prompt, not a bad debate). */
export const CIRCUIT_BREAKER_FAILURES = 5;

const SYSTEMIC_RE = /\b(401|402|403)\b|api[ _-]?key|unauthori[sz]ed|forbidden|permission denied|insufficient (credit|quota)|billing|quota exceeded|credits? (are )?(depleted|exhausted)/i;

/** True for a failure that no retry on another debate can fix: billing (402), a bad or missing key, an auth refusal. */
export function isSystemicFailure(err: unknown): boolean {
  if (isBillingFailureError(err) || detectBillingFailure(err)) return true;
  return SYSTEMIC_RE.test(String(err instanceof Error ? err.message : err));
}

type Ctx = { input: RunBackfillInput; target: BackfillTarget; inputSha: string };

function record(ctx: Ctx, line: Omit<LedgerLine, 'file' | 'ts'>, item: Omit<BackfillItem, 'file' | 'inputSha'>): BackfillItem {
  ctx.input.ledger.append({ file: ctx.target.file, ts: ctx.input.now().toISOString(), ...line });
  return { file: ctx.target.file, inputSha: ctx.inputSha, ...item };
}

/** The ledger line and item for a pass that threw: a systemic failure spends no attempt and aborts; any other is one failed attempt. */
function recordThrown(ctx: Ctx, err: unknown): BackfillItem {
  const failure = String(err instanceof Error ? err.message : err).slice(0, 300);
  const usage = err instanceof PassFailure ? err.usage : {};
  const systemic = err instanceof PassFailure ? err.systemic : isSystemicFailure(err);
  const base = { costUsd: costUsd(usage, priceFor(ctx.input.model, ctx.input.now().toISOString())), inTokens: usage.promptTokens, outTokens: usage.completionTokens, model: ctx.input.model };
  return systemic
    ? record(ctx, { ...base, outcome: 'aborted', attempt: false, reason: failure }, { status: 'aborted' })
    : record(ctx, { ...base, outcome: 'failed', attempt: true, reason: failure }, { status: 'failed' });
}

/** One model attempt for one debate: call the pass, insert the key, check it, stage it, record it. */
async function attemptOne(ctx: Ctx): Promise<BackfillItem> {
  const { input, target } = ctx;
  let outcome: PassOutcome;
  try { outcome = await input.runPass(target); } catch (err) { return recordThrown(ctx, err); }
  const usage = outcome.usage;
  const base = { attempt: true, costUsd: costUsd(usage, priceFor(input.model, input.now().toISOString())), inTokens: usage.promptTokens, outTokens: usage.completionTokens, model: outcome.model ?? input.model };
  const glossary = outcome.glossary;
  if (!glossary || glossary.entries.length === 0) {
    return record(ctx, { ...base, outcome: 'no_terms', entries: 0, dropped: outcome.dropped }, { status: 'no_terms', dropped: outcome.dropped, entries: 0 });
  }
  const ins = insertGlossary(target.text, glossary);
  const problems = ins.ok ? verifyInsertion(target.text, ins.text, outcome.transcriptLength).problems : [ins.reason];
  if (!ins.ok || problems.length > 0) {
    return record(ctx, { ...base, outcome: 'failed', reason: `insertion check failed: ${problems.join(' | ').slice(0, 300)}` }, { status: 'failed' });
  }
  input.stage(target.file, ins.text);
  return record(ctx, { ...base, outcome: 'ok', entries: glossary.entries.length, dropped: outcome.dropped },
    { status: 'ok', outputSha: lfSha(ins.text), dropped: outcome.dropped, entries: glossary.entries.length });
}

/** Everything decided before a model call: already done, out of attempts, over the cap, or a file that cannot take the key. */
function skipReason(ctx: Ctx, summary: ReturnType<typeof ledgerSummary>, capStopped: boolean): { item: BackfillItem; capStop?: boolean } | undefined {
  const { input, target } = ctx;
  const plain = (status: BackfillItem['status']): { item: BackfillItem } => ({ item: { file: target.file, inputSha: ctx.inputSha, status } });
  if (summary.done.has(target.file)) return plain('already_done');
  if (capStopped) return plain('skipped_cap');
  if ((summary.attempts.get(target.file) ?? 0) >= MAX_ATTEMPTS) return plain('max_attempts');
  const worst = worstCaseCost(target, input, priceFor(input.model, input.now().toISOString()));
  if (summary.spent + worst > input.capUsd) {
    const reason = `spent ${summary.spent.toFixed(4)} + worst case ${worst.toFixed(4)} would exceed the cap ${input.capUsd}`;
    return { item: record(ctx, { outcome: 'skipped_cap', attempt: false, costUsd: 0, reason }, { status: 'skipped_cap' }), capStop: true };
  }
  const probe = insertGlossary(target.text, { schema_version: 1, debate_id: 'probe', entries: [] });
  if (!probe.ok) return { item: record(ctx, { outcome: 'refused', attempt: false, costUsd: 0, reason: `${probe.status}: ${probe.reason}` }, { status: 'refused' }) };
  return undefined;
}

export async function runBackfill(input: RunBackfillInput): Promise<BackfillResult> {
  const items: BackfillItem[] = [];
  let stoppedByCap = false;
  let abortedReason: string | undefined;
  let consecutiveFailures = 0;
  for (const target of [...input.targets].sort((a, b) => a.file.localeCompare(b.file))) {
    const ctx: Ctx = { input, target, inputSha: lfSha(target.text) };
    if (abortedReason) { items.push({ file: target.file, inputSha: ctx.inputSha, status: 'not_run' }); continue; }
    const skip = skipReason(ctx, ledgerSummary(input.ledger.read()), stoppedByCap);
    if (skip?.capStop) stoppedByCap = true;
    const item = skip ? skip.item : await attemptOne(ctx);
    items.push(item);
    if (skip) continue;
    consecutiveFailures = item.status === 'failed' ? consecutiveFailures + 1 : 0;
    if (item.status === 'aborted') abortedReason = `systemic failure on ${target.file}; no attempt spent. See the ledger`;
    else if (consecutiveFailures >= CIRCUIT_BREAKER_FAILURES) abortedReason = `${CIRCUIT_BREAKER_FAILURES} consecutive failed calls (last on ${target.file}); circuit breaker`;
  }
  return { items, spentUsd: ledgerSummary(input.ledger.read()).spent, stoppedByCap, ...(abortedReason ? { abortedReason } : {}) };
}

// ── Freeze record, digest, sample (condition 3, 5) ───────────

/**
 * A later run over the same freeze reports finished debates as `already_done` without their output sha. Carry the earlier
 * completed item forward (same input sha only), so the digest never shrinks and apply still writes them.
 * An `already_done` with no earlier completed item stays as it is and is listed in `lost`.
 */
export function carryForward(items: readonly BackfillItem[], previous: readonly BackfillItem[]): { items: BackfillItem[]; lost: string[] } {
  const prev = new Map(previous.filter(p => (p.status === 'ok' && p.outputSha) || p.status === 'no_terms').map(p => [p.file, p]));
  const lost: string[] = [];
  const out = items.map(i => {
    if (i.status !== 'already_done') return i;
    const p = prev.get(i.file);
    if (p && p.inputSha === i.inputSha) return p;
    lost.push(i.file);
    return i;
  });
  return { items: out, lost };
}

/** sha256 over the sorted `file:inputSha:outputSha` lines of the completed (status ok) debates only. */
export function freezeDigest(items: readonly BackfillItem[], excluded: readonly string[] = []): string {
  const lines = items.filter(i => i.status === 'ok' && i.outputSha && !excluded.includes(i.file)).map(i => `${i.file}:${i.inputSha}:${i.outputSha}`).sort();
  return sha256(lines.join('\n'));
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Fidelity sample: `size` seeded-random completed debates, the named known cases, and the `worst` highest dropped share. */
export function pickFidelitySample(items: readonly BackfillItem[], seed: number, opts: { size?: number; worst?: number; include?: readonly string[] } = {}): string[] {
  const ok = items.filter(i => i.status === 'ok').sort((a, b) => a.file.localeCompare(b.file));
  const rng = mulberry32(seed);
  const pool = [...ok];
  for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
  const picked = new Set(pool.slice(0, opts.size ?? 12).map(i => i.file));
  for (const frag of opts.include ?? []) for (const i of ok) if (i.file.includes(frag)) picked.add(i.file);
  const share = (i: BackfillItem) => (i.dropped ?? 0) / Math.max(1, (i.dropped ?? 0) + (i.entries ?? 0));
  [...ok].sort((a, b) => share(b) - share(a) || a.file.localeCompare(b.file)).slice(0, opts.worst ?? 3).filter(i => share(i) > 0).forEach(i => picked.add(i.file));
  return [...picked].sort();
}
