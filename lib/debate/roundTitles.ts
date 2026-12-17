// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Round titles (t/2252, PI D-176a, t/2288): ONE cheap model call per debate writes a short title for each speaker cycle ("Round N"), stored
 * on `session.round_titles`. The cycles come from `roundCycles` (the outline's own rule, t/2253), so the outline and the titles cannot disagree.
 *
 * Pure of I/O and browser-safe: the model call is injected, and so are the model id and its prices (the caller reads them from the registry:
 * a model's properties never come from its id). One attempt, no retry, never throws. Every outcome is recorded in `round_titles_attempt`
 * so a caller can tell "done", "refused" and "failed" apart and never asks twice (`roundTitlesDue`).
 *
 * Outcomes: 'stored' (at least one usable title), 'no-rounds' (nothing to title), 'disabled' (the model could not be resolved: no other
 * model is used, no fallback), 'skipped' (the estimated cost is over the cap, or cannot be priced), 'failed' (the call threw, timed out, or
 * the reply had no usable title). A 'failed' attempt is final here: nothing in this module retries it (a later backfill, t/2291, decides that explicitly). A round without a usable title is left out of `items`; the views then show their plain "Round N".
 */

import { roundCycles, type RoundEntry } from './roundCycles.js';
import { roundTitlesPrompt, type RoundDigest } from './prompts/roundTitles.js';
import { endsOnConnective } from './debateTitle.js';
import { parseJsonRobust } from './helpers.js';
import { redactFieldValue } from '../flight-recorder/redact.js';

export interface RoundTitleItem {
  /** The id of the round's FIRST transcript entry (`roundCycles(...).entryId`): the key a view looks a title up by. */
  entry_id: string;
  /** The outline's round number (1-based). */
  round: number;
  title: string;
}

export interface RoundTitles {
  /** The model that wrote them (the serving model when the call reports it, else the model named for the call). */
  model: string;
  generated_at: string;
  items: RoundTitleItem[];
}

export type RoundTitlesOutcome = 'stored' | 'no-rounds' | 'disabled' | 'skipped' | 'failed';

export interface RoundTitlesAttempt {
  at: string;
  outcome: RoundTitlesOutcome;
  /** A short code for a non-stored outcome: 'no-model', 'cost-over-cap', 'no-price', 'call-failed', 'timeout', 'no-usable-title'. */
  reason?: string;
}

/** The most one debate's round titles may cost, in US dollars (TL t/2252#2: 1 cent). */
export const ROUND_TITLES_MAX_COST_USD = 0.01;
/** The call's own limit; past it the attempt is 'failed' ('timeout'). */
export const ROUND_TITLES_TIMEOUT_MS = 30_000;
/** A round title over this many characters is dropped, not cut. The prompt ASKS for 45; the cap is 48 because the v2 measurement (t/2396: 23 rounds, the model wrote up to 50) loses 8.7% of rounds at 48 against 21.7% at 45, and TL's rule is the smallest cap that loses 10% or fewer. The dangling titles of dry run 3 were 54 to 58 characters. */
export const ROUND_TITLE_MAX_CHARS = 48;
/** The words of each statement that go to the model. */
export const ROUND_DIGEST_STATEMENT_CHARS = 280;

/** The transcript fields this module reads (a TranscriptEntry has them). */
export interface RoundTitleEntry extends RoundEntry {
  content?: string;
}

export interface RoundTitlesInput {
  topic: string;
  transcript: readonly RoundTitleEntry[];
  /** The model the usage resolved to, or undefined when it could not be resolved (then nothing is called: 'disabled'). */
  model: string | undefined;
  /** The registry's prices for that model, USD per 1M tokens; undefined when it has none (then 'skipped': cost cannot be checked). */
  pricing: { inputPer1M: number; outputPer1M: number } | undefined;
  /** The output cap the call will use (the usage's maxTokens): priced as if it were all spent. */
  maxTokens: number;
  /** One model call: prompt in, text (or text plus the serving model) out. */
  generate: (prompt: string) => Promise<string | { text: string; model?: string }>;
  warn: (operation: string, error: unknown, recovery: string) => void;
  now?: () => Date;
  timeoutMs?: number;
}

export interface RoundTitlesResult {
  round_titles?: RoundTitles;
  /** Always present: the fields a caller writes are exactly `round_titles` (when present) and `round_titles_attempt`. */
  round_titles_attempt: RoundTitlesAttempt;
}

/** The registry usage id the call runs on (ai-usages.json); the caller resolves its model, maxTokens and the model's prices from the registry. */
export const ROUND_TITLES_USAGE_ID = 'debate.round-titles';

/** What a caller needs from a STORED debate to run the pass, or null when nothing is due (no synthesis, or titles or an attempt already recorded). The one rule for desktop and hosted. */
export function roundTitlesInput(debate: { id: string; topic?: { final?: string }; transcript: readonly RoundTitleEntry[]; round_titles?: unknown; round_titles_attempt?: unknown }): { debateId: string; topic: string; transcript: readonly RoundTitleEntry[] } | null {
  if (!roundTitlesDue(debate)) return null;
  return { debateId: debate.id, topic: debate.topic?.final ?? '', transcript: debate.transcript };
}

/** The tokens a spend gate should reserve for the call on this transcript: the prompt at 4 characters a token, and the whole output cap. */
export function roundTitlesTokenEstimate(topic: string, transcript: readonly RoundTitleEntry[], maxTokens: number): { inputTokens: number; outputTokens: number } {
  const { digests } = roundDigests(transcript);
  return { inputTokens: Math.ceil(roundTitlesPrompt(topic, digests).length / 4), outputTokens: maxTokens };
}

/** True when a debate should have its round titles asked for: it has a concluding entry, and neither titles nor an attempt are recorded. */
export function roundTitlesDue(session: { transcript: readonly { type: string }[]; round_titles?: unknown; round_titles_attempt?: unknown }): boolean {
  if (session.round_titles || session.round_titles_attempt) return false;
  return session.transcript.some(e => e.type === 'concluding');
}

const PLAIN_PROBLEM = /<[^>]*>|[`*\r\n]|\bhttps?:\/\/|\bwww\./i;

/** A reply title made fit to store: trimmed, plain, within the cap. null when nothing usable is left (an over-long title is dropped, never cut). */
export function cleanRoundTitle(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let t = raw.replace(/\s+/g, ' ').trim().replace(/^["'“‘]+|["'”’]+$/g, '').replace(/^round\s+\d+\s*[:.\-–—]\s*/i, '').replace(/\.$/, '').trim();
  if (PLAIN_PROBLEM.test(t)) return null;
  // A cut at the cap can leave a dangling phrase no word list can tell from a noun ('against open-ended', 'for Financial'): an over-long title is dropped, and the round shows none (t/2396).
  if (t.length > ROUND_TITLE_MAX_CHARS) return null;
  if (t.length < 3 || endsOnConnective(t)) return null;
  return t;
}

/** The digest of each round: the first words of every statement in it, with its speaker. */
export function roundDigests(transcript: readonly RoundTitleEntry[]): { digests: RoundDigest[]; starts: ReturnType<typeof roundCycles> } {
  const starts = roundCycles(transcript);
  const byId = new Map(transcript.map(e => [e.id, e]));
  const digests = starts.map(r => ({
    round: r.round,
    lines: r.entryIds.map(id => {
      const e = byId.get(id);
      const words = (e?.content ?? '').replace(/\s+/g, ' ').trim().slice(0, ROUND_DIGEST_STATEMENT_CHARS);
      return `${e?.speaker ?? 'Speaker'}: ${words}`;
    }),
  }));
  return { digests, starts };
}

/** The estimated cost in USD of a call of `promptChars` characters that spends all of `maxTokens`: 4 characters per input token. */
export function estimateRoundTitlesCost(promptChars: number, maxTokens: number, pricing: { inputPer1M: number; outputPer1M: number }): number {
  return (Math.ceil(promptChars / 4) * pricing.inputPer1M + maxTokens * pricing.outputPer1M) / 1_000_000;
}

/** The items a reply gives, in round order: one per round the reply titled with a usable title. */
function itemsFrom(reply: string, starts: ReturnType<typeof roundCycles>): RoundTitleItem[] {
  let parsed: { titles?: unknown } | unknown[] | null = null;
  try { parsed = parseJsonRobust(reply) as { titles?: unknown } | unknown[] | null; } catch { /* an unparsable reply has no titles: the caller records the reply head with the failed attempt */ }
  // The reply is asked as {"titles": [...]}, but the model also answers a bare top-level array of the same entries (3 of the 8 'no-usable-title' debates of t/2291 dry run 3, t/2396): both are read.
  const raw = Array.isArray(parsed) ? parsed : (parsed as { titles?: unknown } | null)?.titles;
  const list = Array.isArray(raw) ? raw as { round?: unknown; title?: unknown }[] : [];
  const items: RoundTitleItem[] = [];
  for (const start of starts) {
    const hit = list.find(x => x && typeof x === 'object' && Number(x.round) === start.round);
    const title = cleanRoundTitle(hit?.title);
    if (title) items.push({ entry_id: start.entryId, round: start.round, title });
  }
  return items;
}

/** One call with a limit; the timer is always cleared. */
async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`round titles call timed out after ${ms} ms`)), ms); });
  try { return await Promise.race([work, limit]); } finally { if (timer) clearTimeout(timer); }
}

/** A refusal to call, with its WARN, or null when the call may go ahead: no model, no price, or an estimated cost over the cap. */
function refusalBefore(input: RoundTitlesInput, promptChars: number): { outcome: RoundTitlesOutcome; reason: string; why: Error; recovery: string } | null {
  if (!input.model) return { outcome: 'disabled', reason: 'no-model', why: new Error('the debate.round-titles usage did not resolve to a model'), recovery: 'disabled: no other model is used' };
  if (!input.pricing) return { outcome: 'skipped', reason: 'no-price', why: new Error(`no price for ${input.model}`), recovery: 'skipped: the cost cannot be checked' };
  const cost = estimateRoundTitlesCost(promptChars, input.maxTokens, input.pricing);
  // A NaN, infinite or negative estimate is a price that cannot be trusted: no call (t/2339, TL p/32#789). `cost <= cap` alone lets a negative one through.
  if (!Number.isFinite(cost) || cost < 0) return { outcome: 'skipped', reason: 'no-price', why: new Error(`the cost estimate for ${input.model} is not a usable number`), recovery: 'skipped: the cost cannot be checked' };
  if (cost <= ROUND_TITLES_MAX_COST_USD) return null;
  return { outcome: 'skipped', reason: 'cost-over-cap', why: new Error(`estimated cost $${cost.toFixed(4)} is over the $${ROUND_TITLES_MAX_COST_USD} cap`), recovery: 'skipped: no call made' };
}

/** The error as a logger may see it: a provider's text can echo part of the caller's key (Security, t/2339), so keys, bearer tokens and long tokens are redacted from the message. */
function scrubbed(err: unknown): Error {
  const e = new Error(redactFieldValue('apiKey', String((err as Error)?.message ?? err)));
  const name = (err as Error)?.name;
  if (name && name !== 'Error') e.name = name;
  return e;
}

/** The one call, with its limit: the reply, or the failure reason. */
async function callOnce(input: RoundTitlesInput, prompt: string): Promise<{ reply: string | { text: string; model?: string } } | { reason: 'timeout' | 'call-failed'; err: unknown }> {
  try {
    return { reply: await withTimeout(input.generate(prompt), input.timeoutMs ?? ROUND_TITLES_TIMEOUT_MS) };
  } catch (err) {
    return { reason: /timed out/.test(String((err as Error)?.message ?? err)) ? 'timeout' : 'call-failed', err };
  }
}

/** Generate the round titles of a finished debate. Never throws; the result always carries the attempt record. */
export async function runRoundTitles(rawInput: RoundTitlesInput): Promise<RoundTitlesResult> {
  // A logger that throws must not break 'never throws': every warn goes through this guard.
  const input: RoundTitlesInput = { ...rawInput, warn: (op, err, recovery) => { try { rawInput.warn(op, err, recovery); } catch { /* telemetry — silent by design */ } } };
  const at = (input.now ?? (() => new Date()))().toISOString();
  const attempt = (outcome: RoundTitlesOutcome, reason?: string): RoundTitlesResult => ({ round_titles_attempt: { at, outcome, ...(reason ? { reason } : {}) } });
  const { digests, starts } = roundDigests(input.transcript);
  const prompt = roundTitlesPrompt(input.topic, digests);
  // No model is refused before anything else; nothing to title is no-rounds before price and cost are looked at.
  const refused = !input.model || starts.length > 0 ? refusalBefore(input, prompt.length) : null;
  if (refused) {
    input.warn('Round titles', refused.why, refused.recovery);
    return attempt(refused.outcome, refused.reason);
  }
  if (starts.length === 0) return attempt('no-rounds');
  const called = await callOnce(input, prompt);
  if ('err' in called) {
    input.warn('Round titles', scrubbed(called.err), 'failed: the debate keeps its plain round headings');
    return attempt('failed', called.reason);
  }
  const reply = called.reply;
  const text = (typeof reply === 'string' ? reply : reply?.text) ?? '';
  const model = (typeof reply === 'string' ? undefined : reply?.model) ?? input.model;
  const items = itemsFrom(text, starts);
  if (items.length === 0) {
    input.warn('Round titles', new Error(`no usable title in the reply (head: ${text.slice(0, 200)})`), 'failed: the debate keeps its plain round headings');
    return attempt('failed', 'no-usable-title');
  }
  // A round that lost its title (dropped as over the cap, markup, a dangling end, or absent from the reply) shows its plain heading; counted at WARN so a prompt regression cannot hide there (Comp-Linguist p/183#280).
  if (items.length < starts.length) {
    input.warn('Round titles', new Error(`${starts.length - items.length} of ${starts.length} rounds have no usable title`), 'stored: those rounds keep their plain headings');
  }
  return { round_titles: { model: model as string, generated_at: at, items }, round_titles_attempt: { at, outcome: 'stored' } };
}
