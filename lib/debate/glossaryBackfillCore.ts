// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Glossary backfill core (t/1535; design lib/debate/design/t1535-glossary-backfill.md, SO t/1535#4).
 * Pure and injectable: no network and no repo paths here, so the cap, retry, insertion and digest rules are testable.
 * The CLI (glossaryBackfillCli.ts) wires the real model call and the data directory.
 */

import { createHash } from 'node:crypto';
import { validateDebateGlossary, type DebateGlossary } from './debateGlossary.js';

export const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

// ── Top-level scan and insertion (condition 1) ───────────────

export interface TopLevelScan {
  /** Top-level keys of the document's root object. */
  keys: Set<string>;
  /** Index of the root object's closing brace. */
  closeIndex: number;
}

export type ScanResult = { ok: true; scan: TopLevelScan } | { ok: false; reason: string };

/** String- and escape-aware scan of a JSON document whose root is one object. Not a regex on text. */
export function scanTopLevel(text: string): ScanResult {
  let i = 0;
  const n = text.length;
  const skipWs = () => { while (i < n && ' \t\r\n'.includes(text[i])) i++; };
  skipWs();
  if (text[i] !== '{') return { ok: false, reason: 'the root is not an object' };
  let depth = 0;
  let prevSig = '';
  const keys = new Set<string>();
  let closeIndex = -1;
  for (; i < n; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i;
      i++;
      while (i < n && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      if (i >= n) return { ok: false, reason: 'unterminated string' };
      if (depth === 1 && (prevSig === '{' || prevSig === ',')) {
        let j = i + 1;
        while (j < n && ' \t\r\n'.includes(text[j])) j++;
        if (text[j] === ':') {
          try { keys.add(JSON.parse(text.slice(start, i + 1)) as string); } catch { return { ok: false, reason: 'unreadable key' }; }
        }
      }
      prevSig = '"';
      continue;
    }
    if (' \t\r\n'.includes(c)) continue;
    if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) { closeIndex = i; i++; break; }
    }
    prevSig = c;
  }
  if (closeIndex < 0) return { ok: false, reason: 'the root object is not closed' };
  skipWs();
  if (i < n) return { ok: false, reason: 'trailing content after the root object' };
  return { ok: true, scan: { keys, closeIndex } };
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

export type LedgerOutcome = 'ok' | 'failed' | 'no_terms' | 'refused' | 'skipped_cap';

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
  status: LedgerOutcome | 'already_done' | 'max_attempts';
  inputSha: string;
  outputSha?: string;
  dropped?: number;
  entries?: number;
}

export interface BackfillResult {
  items: BackfillItem[];
  spentUsd: number;
  stoppedByCap: boolean;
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

export async function runBackfill(input: RunBackfillInput): Promise<BackfillResult> {
  const items: BackfillItem[] = [];
  let stoppedByCap = false;
  for (const target of [...input.targets].sort((a, b) => a.file.localeCompare(b.file))) {
    const inputSha = sha256(target.text);
    const summary = ledgerSummary(input.ledger.read());
    if (summary.done.has(target.file)) { items.push({ file: target.file, status: 'already_done', inputSha }); continue; }
    if ((summary.attempts.get(target.file) ?? 0) >= MAX_ATTEMPTS) { items.push({ file: target.file, status: 'max_attempts', inputSha }); continue; }
    if (stoppedByCap) {
      items.push({ file: target.file, status: 'skipped_cap', inputSha });
      continue;
    }
    const at = input.now();
    const price = priceFor(input.model, at.toISOString());
    const worst = worstCaseCost(target, input, price);
    if (summary.spent + worst > input.capUsd) {
      stoppedByCap = true;
      input.ledger.append({ file: target.file, ts: at.toISOString(), outcome: 'skipped_cap', attempt: false, costUsd: 0, reason: `spent ${summary.spent.toFixed(4)} + worst case ${worst.toFixed(4)} would exceed the cap ${input.capUsd}` });
      items.push({ file: target.file, status: 'skipped_cap', inputSha });
      continue;
    }
    // Refuse before the call when the file cannot take the insertion.
    const probe = insertGlossary(target.text, { schema_version: 1, debate_id: 'probe', entries: [] });
    if (!probe.ok) {
      input.ledger.append({ file: target.file, ts: at.toISOString(), outcome: 'refused', attempt: false, costUsd: 0, reason: `${probe.status}: ${probe.reason}` });
      items.push({ file: target.file, status: 'refused', inputSha });
      continue;
    }
    let outcome: PassOutcome | undefined;
    let failure: string | undefined;
    try { outcome = await input.runPass(target); } catch (err) { failure = String(err instanceof Error ? err.message : err).slice(0, 300); }
    const usage = outcome?.usage ?? {};
    const spent = costUsd(usage, priceFor(input.model, input.now().toISOString()));
    const base = { file: target.file, ts: input.now().toISOString(), attempt: true, costUsd: spent, inTokens: usage.promptTokens, outTokens: usage.completionTokens, model: outcome?.model ?? input.model };
    if (!outcome || failure) {
      input.ledger.append({ ...base, outcome: 'failed', reason: failure ?? 'no outcome' });
      items.push({ file: target.file, status: 'failed', inputSha });
      continue;
    }
    if (!outcome.glossary || outcome.glossary.entries.length === 0) {
      input.ledger.append({ ...base, outcome: 'no_terms', entries: 0, dropped: outcome.dropped });
      items.push({ file: target.file, status: 'no_terms', inputSha, dropped: outcome.dropped, entries: 0 });
      continue;
    }
    const ins = insertGlossary(target.text, outcome.glossary);
    const check = ins.ok ? verifyInsertion(target.text, ins.text, outcome.transcriptLength) : { ok: false, problems: [ins.reason] };
    if (!ins.ok || !check.ok) {
      input.ledger.append({ ...base, outcome: 'failed', reason: `insertion check failed: ${check.problems.join(' | ').slice(0, 300)}` });
      items.push({ file: target.file, status: 'failed', inputSha });
      continue;
    }
    input.stage(target.file, ins.text);
    input.ledger.append({ ...base, outcome: 'ok', entries: outcome.glossary.entries.length, dropped: outcome.dropped });
    items.push({ file: target.file, status: 'ok', inputSha, outputSha: sha256(ins.text), dropped: outcome.dropped, entries: outcome.glossary.entries.length });
  }
  return { items, spentUsd: ledgerSummary(input.ledger.read()).spent, stoppedByCap };
}

// ── Freeze record, digest, sample (condition 3, 5) ───────────

/** sha256 over the sorted `file:inputSha:outputSha` lines of the completed (status ok) debates only. */
export function freezeDigest(items: readonly BackfillItem[]): string {
  const lines = items.filter(i => i.status === 'ok' && i.outputSha).map(i => `${i.file}:${i.inputSha}:${i.outputSha}`).sort();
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
