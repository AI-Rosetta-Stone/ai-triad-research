// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Faithfulness judge (claim-extraction spec r5, step 6; t/1267, W4 of t/1263).
 *
 * Pure of any provider: the model call and the repair call are injected, so unit tests spend nothing and the pilot
 * (t/1269) wires the real judge model. What lives here:
 *  - the Appendix A judge prompt, hashed (the hash is a cache-key part);
 *  - batching by source window (claims sharing evidence share one prompt);
 *  - a cache keyed by (claim hash, judge model, prompt hash);
 *  - strict verdict parsing: `accept`, or `fail` with exactly one label and a reason of at most 20 words;
 *  - the one repair loop: fail, one repair call, step-5 re-check, one more judge call, a second failure is `rejected`.
 */

import { createHash } from 'node:crypto';

export const FAIL_LABELS = [
  'unsupported',
  'strength_changed',
  'missing_qualification',
  'wrong_attribution',
  'wrong_referent',
  'wrong_number_or_date',
  'wrong_polarity',
] as const;
export type FailLabel = (typeof FAIL_LABELS)[number];

export const MAX_REASON_WORDS = 20;

/** Appendix A, "Faithfulness judge (step 6, system)", verbatim. */
export const JUDGE_SYSTEM_PROMPT = [
  'You receive claims, the evidence each cites, text marked `referent_context` that may be used only to identify who or what is meant, and optional flags from automatic checks. For each claim, decide whether the evidence supports exactly what it says.',
  '',
  'Check, in order: who or what it is about; the relation and how strongly it is stated; polarity and the scope of any negation; quantities with their population and unit; dates; conditions and exceptions; who is said to hold the view. A referent taken from `referent_context` counts as supported. A predicate taken from it does not. Legitimate paraphrase is fine ("a requirement to disclose" and "must disclose" say the same thing). A qualification is missing only if leaving it out changes what the claim applies to, how strong it is, or whether it is true. Treat flags as hints, not findings.',
  '',
  'For each claim return `accept`, or `fail` with exactly one label (`unsupported`, `strength_changed`, `missing_qualification`, `wrong_attribution`, `wrong_referent`, `wrong_number_or_date`, `wrong_polarity`) and a reason of at most 20 words that quotes the deciding words.',
].join('\n');

/** The wire format the judge is asked to return. Part of the prompt, so part of the prompt hash. */
export const JUDGE_FORMAT_SUFFIX = [
  '',
  'Return JSON only: {"verdicts":[{"n":<claim number>,"v":"accept"} or {"n":<claim number>,"v":"fail","label":"<label>","reason":"<reason>"}]}, one entry per claim, in order.',
].join('\n');

export const JUDGE_PROMPT = JUDGE_SYSTEM_PROMPT + JUDGE_FORMAT_SUFFIX;

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

export const JUDGE_PROMPT_HASH = sha256(JUDGE_PROMPT);

/** One piece of cited text. `referent` marks referent context: usable only to identify who or what is meant. */
export interface EvidenceItem {
  id: string;
  text: string;
  referent?: boolean;
}

/** What the judge needs of a claim. W1's record type maps onto this; `windowId` is the batching key. */
export interface JudgeClaim {
  proposition: string;
  evidence: EvidenceItem[];
  /** Step 5 flags, handed to the judge as hints. Not part of the claim hash (they do not change the claim). */
  flags?: string[];
  /** The source window the claim came from; claims with one windowId share a prompt. */
  windowId: string;
}

/** Hash of what makes the claim the claim: proposition and its evidence (id, text, referent tag), in order. */
export function claimHash(c: JudgeClaim): string {
  return sha256(JSON.stringify([c.proposition, c.evidence.map((e) => [e.id, e.text, e.referent === true])]));
}

export type JudgeVerdict = { verdict: 'accept' } | { verdict: 'fail'; label: FailLabel; reason: string };

export interface JudgeRequest {
  model: string;
  system: string;
  user: string;
}
/** Returns the model's raw text. Throwing counts as a failed call. */
export type JudgeCall = (req: JudgeRequest) => Promise<string>;

export interface JudgeCache {
  get(key: string): JudgeVerdict | undefined;
  set(key: string, v: JudgeVerdict): void;
}

export function createMemoryJudgeCache(): JudgeCache & { size(): number } {
  const m = new Map<string, JudgeVerdict>();
  return { get: (k) => m.get(k), set: (k, v) => void m.set(k, v), size: () => m.size };
}

/** Everything that decides a verdict goes in the key (CL A10): the claim, the model, the system prompt hash, and a
 *  `variant` for the rest (user-message template, the claim's flags, the call parameters). */
export function cacheKey(hash: string, model: string, promptHash: string = JUDGE_PROMPT_HASH, variant = ''): string {
  return variant === '' ? `${hash}|${model}|${promptHash}` : `${hash}|${model}|${promptHash}|${variant}`;
}

/** The user message for one batch: numbered claims, each with its evidence and flags. */
export function buildJudgeUserMessage(claims: readonly JudgeClaim[]): string {
  return claims
    .map((c, i) => {
      const lines = [`Claim ${i + 1}: ${c.proposition}`];
      for (const e of c.evidence) lines.push(`${e.referent ? 'referent_context ' : 'evidence '}[${e.id}] ${e.text}`);
      if (c.flags && c.flags.length > 0) lines.push(`flags: ${c.flags.join(', ')}`);
      return lines.join('\n');
    })
    .join('\n\n');
}

/** Hash of the user-message template: the message built for a fixed sample claim, so any change to the layout (the
 *  labels, the order, how flags are shown) changes the hash and therefore every cache key. */
export const TEMPLATE_SAMPLE_CLAIM: JudgeClaim = {
  proposition: 'P',
  windowId: 'w',
  flags: ['f'],
  evidence: [{ id: 's1', text: 'E' }, { id: 's0', text: 'R', referent: true }],
};
export const USER_TEMPLATE_HASH = sha256(buildJudgeUserMessage([TEMPLATE_SAMPLE_CLAIM]));

/** The part of the key beyond claim, model and system prompt: user template, this claim's flags (shown to the judge
 *  but not in the claim hash), and the call parameters. */
export function keyVariant(c: JudgeClaim, callParams: Record<string, unknown> | undefined, templateHash: string = USER_TEMPLATE_HASH): string {
  return sha256(JSON.stringify([templateHash, [...(c.flags ?? [])].sort(), callParams ?? null]));
}

function capWords(reason: string): string {
  const words = reason.trim().split(/\s+/).filter((w) => w !== '');
  return words.length <= MAX_REASON_WORDS ? words.join(' ') : words.slice(0, MAX_REASON_WORDS).join(' ');
}

interface RawEntry { n?: unknown; v?: unknown; label?: unknown; reason?: unknown }

/** One entry's verdict, or undefined when it is not a valid accept/fail. */
function entryVerdict(o: RawEntry): JudgeVerdict | undefined {
  if (o.v === 'accept') return { verdict: 'accept' };
  if (o.v !== 'fail' || typeof o.label !== 'string' || !(FAIL_LABELS as readonly string[]).includes(o.label)) return undefined;
  return { verdict: 'fail', label: o.label as FailLabel, reason: typeof o.reason === 'string' ? capWords(o.reason) : '' };
}

/** The index just past the JSON value that starts at `start` (an opening `{` or `[`), skipping brackets inside strings;
 *  -1 when it never closes. */
function endOfValue(raw: string, start: number): number {
  const stack: string[] = [];
  let inString = false;
  for (let i = start; i < raw.length; i++) {
    const c = raw[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i + 1;
    }
  }
  return -1;
}

/** Every top-level JSON object or array in the text, in order, however much prose, fencing or trailing text surrounds
 *  them. A brace or bracket inside a string (a reason that quotes `}` or `]`), or text after the value that holds a
 *  brace, does not move where a value ends (the old first-`{`-to-last-`}` slice did). */
function* jsonValues(raw: string): Generator<unknown> {
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] !== '{' && raw[i] !== '[') continue;
    const end = endOfValue(raw, i);
    if (end < 0) continue;
    try {
      yield JSON.parse(raw.slice(i, end));
      i = end - 1;
    } catch {
      // not JSON after all (prose with brackets): keep scanning from the next character
    }
  }
}

const isEntry = (x: unknown): boolean => typeof x === 'object' && x !== null && !Array.isArray(x) && 'n' in x;

/** The entries the model returned: the wrapped form {"verdicts":[...]} (what the prompt asks for), or a bare top-level
 *  array of the same entries (t/1474: the model sometimes drops the wrapper). `unwrapped` says which one it was. */
function parseVerdictList(raw: string): { list: unknown[]; unwrapped: boolean } {
  for (const v of jsonValues(raw)) {
    const wrapped = (v as { verdicts?: unknown } | null)?.verdicts;
    if (!Array.isArray(v) && Array.isArray(wrapped)) return { list: wrapped, unwrapped: false };
    if (Array.isArray(v) && v.some(isEntry)) return { list: v, unwrapped: true };
  }
  return { list: [], unwrapped: false };
}

/** How many responses were read from a bare array (the wrapper dropped) since the process started (t/1474). */
let unwrappedAccepted = 0;
export const unwrappedArrayCount = (): number => unwrappedAccepted;

/** Parse the model text for a batch of `count` claims. A claim whose entry is missing or invalid is absent from the
 *  result (the caller re-asks). A reason over 20 words is cut to 20, not rejected. Never throws. A bare top-level array
 *  of entries is read like the wrapped form (same per-entry validation, matched by n); `onUnwrapped` is called once for a
 *  response that was an array and yielded at least one valid entry. */
export function parseJudgeResponse(raw: string, count: number, onUnwrapped?: () => void): Map<number, JudgeVerdict> {
  const out = new Map<number, JudgeVerdict>();
  const { list, unwrapped } = parseVerdictList(raw);
  for (const item of list) {
    const o = (item ?? {}) as RawEntry;
    const n = o.n;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > count || out.has(n)) continue;
    const v = entryVerdict(o);
    if (v) out.set(n, v);
  }
  if (unwrapped && out.size > 0) onUnwrapped?.();
  return out;
}

/** Group claims by `windowId` (first-seen order), splitting a group larger than `maxPerBatch`. Indexes into `claims`. */
export function batchByWindow(claims: readonly JudgeClaim[], maxPerBatch = 20): number[][] {
  const byWindow = new Map<string, number[]>();
  claims.forEach((c, i) => {
    const g = byWindow.get(c.windowId);
    if (g) g.push(i);
    else byWindow.set(c.windowId, [i]);
  });
  const batches: number[][] = [];
  for (const idx of byWindow.values()) for (let k = 0; k < idx.length; k += maxPerBatch) batches.push(idx.slice(k, k + maxPerBatch));
  return batches;
}

export interface JudgeDeps {
  model: string;
  call: JudgeCall;
  cache?: JudgeCache;
  maxPerBatch?: number;
  /** The hash of the prompt in use, part of every cache key (default: this module's JUDGE_PROMPT_HASH). A changed
   *  prompt must miss the cache; tests override it to prove that. */
  promptHash?: string;
  /** The model call's parameters (temperature, jsonMode, maxTokens, ...). Part of every cache key, so a verdict
   *  produced under other parameters is never reused. */
  callParams?: Record<string, unknown>;
  /** Where WARN lines go (default console.warn). Every path that gives up on a call or a response logs one. */
  warn?: (line: string) => void;
  /** Checked before every call (batch and re-ask). When it returns true the run stops: the claims not yet judged
   *  come back as `error` with reason `stopped`, and results already cached stay cached. For a spend cap. */
  shouldStop?: () => boolean;
  /** Called after every batch, so a caller can persist the cache and partial results as it goes. */
  onBatch?: () => void;
  /** Called with the full raw reply whenever a call returned fewer usable verdicts than claims, so the cause can be
   *  found from the real text (t/1474). Never changes a verdict. */
  onUnusable?: (info: { raw: string; count: number; usable: number; model: string }) => void;
}

/** The reason on an outcome that was not judged because `shouldStop` said so. */
export const STOPPED_REASON = 'stopped before this call (shouldStop)';

const RAW_PREFIX_CHARS = 200;

/** One entry per input claim: a verdict (`cached` says whether it came from the cache), or `error` when the model
 *  gave no usable verdict after one re-ask. Errors are never cached. */
export type JudgeOutcome = (JudgeVerdict & { cached: boolean }) | { verdict: 'error'; reason: string };

/** Judge claims: cache first, then one call per window batch; entries the model skipped or garbled are re-asked once
 *  (as their own batch). Returns outcomes aligned with `claims`. */
export async function judgeClaims(claims: readonly JudgeClaim[], deps: JudgeDeps): Promise<JudgeOutcome[]> {
  const out: (JudgeOutcome | undefined)[] = new Array(claims.length).fill(undefined);
  const keys = claims.map((c) => cacheKey(claimHash(c), deps.model, deps.promptHash, keyVariant(c, deps.callParams)));
  const pending: number[] = [];
  claims.forEach((_c, i) => {
    const hit = deps.cache?.get(keys[i]);
    if (hit) out[i] = { ...hit, cached: true };
    else pending.push(i);
  });

  const ask = async (idx: number[]): Promise<number[]> => {
    const batch = idx.map((i) => claims[i]);
    const warn = deps.warn ?? ((line: string) => console.warn(line));
    let raw = '';
    try {
      raw = await deps.call({ model: deps.model, system: JUDGE_PROMPT, user: buildJudgeUserMessage(batch) });
    } catch (e) {
      warn(`WARN claimJudge: judge call threw for a batch of ${batch.length} (model ${deps.model}): ${(e as Error).message}`);
      return idx;
    }
    const parsed = parseJudgeResponse(raw, batch.length, () => {
      unwrappedAccepted += 1;
      warn(`WARN claimJudge: read a bare JSON array instead of {"verdicts":[...]} (model ${deps.model}); ${unwrappedAccepted} such responses so far this process`);
    });
    if (parsed.size < batch.length) {
      deps.onUnusable?.({ raw, count: batch.length, usable: parsed.size, model: deps.model });
      warn(`WARN claimJudge: ${batch.length - parsed.size} of ${batch.length} verdicts unusable (model ${deps.model}); response starts: ${JSON.stringify(raw.slice(0, RAW_PREFIX_CHARS))}`);
    }
    const missed: number[] = [];
    idx.forEach((ci, k) => {
      const v = parsed.get(k + 1);
      if (!v) {
        missed.push(ci);
        return;
      }
      deps.cache?.set(keys[ci], v);
      out[ci] = { ...v, cached: false };
    });
    return missed;
  };

  const sub = pending.map((i) => claims[i]);
  const batches = batchByWindow(sub, deps.maxPerBatch ?? 20).map((b) => b.map((k) => pending[k]));
  // The re-ask below is one batch of every skipped claim, across windows, and is not split by maxPerBatch: fine at
  // pilot scale, revisit before a corpus run.
  const missedAll: number[] = [];
  const stopRest = (idx: number[]): void => {
    for (const ci of idx) if (!out[ci]) out[ci] = { verdict: 'error', reason: STOPPED_REASON };
  };
  for (const b of batches) {
    if (deps.shouldStop?.()) {
      stopRest(b);
      continue;
    }
    missedAll.push(...(await ask(b)));
    deps.onBatch?.();
  }
  if (missedAll.length > 0 && deps.shouldStop?.()) stopRest(missedAll);
  else if (missedAll.length > 0) {
    for (const ci of await ask(missedAll)) out[ci] = { verdict: 'error', reason: 'no usable verdict after one re-ask' };
    deps.onBatch?.();
  }
  return out as JudgeOutcome[];
}

/** Repair call: given a failed claim, return a corrected claim or `drop`. */
export type RepairCall = (claim: JudgeClaim, label: FailLabel, reason: string) => Promise<JudgeClaim | 'drop'>;

export interface RepairDeps extends JudgeDeps {
  repair: RepairCall;
  /** Step 5 re-check of a repaired claim (hard checks). Return false to reject it without a second judge call. */
  recheck?: (claim: JudgeClaim) => boolean;
}

export type FinalStatus =
  | { status: 'accepted'; claim: JudgeClaim; repaired: boolean }
  | { status: 'rejected'; claim: JudgeClaim; reason: string; label?: FailLabel }
  | { status: 'error'; claim: JudgeClaim; reason: string };

/** Spec step 6 end to end: judge; on `fail`, one repair call, the step-5 re-check, one more judge call; a second
 *  failure sets `rejected`. A judge `error` (no usable verdict) stays `error`: it is not a rejection of the claim. */
export async function judgeWithRepair(claims: readonly JudgeClaim[], deps: RepairDeps): Promise<FinalStatus[]> {
  const first = await judgeClaims(claims, deps);
  const result: (FinalStatus | undefined)[] = new Array(claims.length).fill(undefined);
  const repaired: { i: number; claim: JudgeClaim }[] = [];

  for (let i = 0; i < claims.length; i++) {
    const o = first[i];
    const claim = claims[i];
    if (o.verdict === 'accept') result[i] = { status: 'accepted', claim, repaired: false };
    else if (o.verdict === 'error') result[i] = { status: 'error', claim, reason: o.reason };
    else {
      let fixed: JudgeClaim | 'drop';
      try {
        fixed = await deps.repair(claim, o.label, o.reason);
      } catch (e) {
        result[i] = { status: 'error', claim, reason: `repair call failed: ${(e as Error).message}` };
        continue;
      }
      if (fixed === 'drop') result[i] = { status: 'rejected', claim, label: o.label, reason: `dropped by repair: ${o.reason}` };
      else if (deps.recheck && !deps.recheck(fixed)) result[i] = { status: 'rejected', claim: fixed, label: o.label, reason: 'repaired claim failed the step 5 re-check' };
      else repaired.push({ i, claim: fixed });
    }
  }

  if (repaired.length > 0) {
    const second = await judgeClaims(repaired.map((r) => r.claim), deps);
    repaired.forEach((r, k) => {
      const o = second[k];
      if (o.verdict === 'accept') result[r.i] = { status: 'accepted', claim: r.claim, repaired: true };
      else if (o.verdict === 'error') result[r.i] = { status: 'error', claim: r.claim, reason: o.reason };
      else result[r.i] = { status: 'rejected', claim: r.claim, label: o.label, reason: o.reason };
    });
  }
  return result as FinalStatus[];
}
