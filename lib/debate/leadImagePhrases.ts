// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Lead image phrases (t/2364, PI D-188): when the title queries find no image, ONE capped model call writes 3 concrete, photographable search phrases
 * for the debate title; the pick then searches Openverse with them under the same ranking and licence rules. No phrase finds nothing = no-match, never
 * a single-term fallback.
 *
 * Pure of I/O: the model call, the model id and its prices are injected (the caller reads them from the registry; usage `debate.lead-image-query`).
 * One attempt, no retry, never throws. A refusal (no model, no price, cost over the cap) calls nothing.
 */

import { leadImagePhrasesPrompt } from './prompts/leadImagePhrases.js';
import { parseJsonRobust } from './helpers.js';
import { redactFieldValue } from '../flight-recorder/redact.js';
import { PERSON_WORDS } from './leadImagePick.js';

/** The registry usage id the call runs on (ai-usages.json): flash-lite, no fallback. */
export const LEAD_IMAGE_QUERY_USAGE_ID = 'debate.lead-image-query';
/** The most one debate's phrase call may cost, in US dollars: 0.1 cent (PI D-188). */
export const LEAD_IMAGE_QUERY_MAX_COST_USD = 0.001;
export const LEAD_IMAGE_QUERY_TIMEOUT_MS = 15_000;
export const MAX_PHRASES = 3;
const PHRASE_MAX_CHARS = 40;
const PHRASE_MAX_WORDS = 4;

export type LeadImagePhrasesOutcome = 'ok' | 'disabled' | 'skipped' | 'failed';
export interface LeadImagePhrasesResult {
  phrases: string[];
  outcome: LeadImagePhrasesOutcome;
  /** A code for a non-ok outcome: 'no-model', 'no-price', 'cost-over-cap', 'call-failed', 'timeout', 'no-usable-phrase'. */
  reason?: string;
  /** The model that served the call (when one did), for the caller's spend accounting. */
  model?: string;
}

export interface LeadImagePhrasesInput {
  title: string;
  model: string | undefined;
  pricing: { inputPer1M: number; outputPer1M: number } | undefined;
  maxTokens: number;
  generate: (prompt: string) => Promise<string | { text: string; model?: string }>;
  warn: (operation: string, error: unknown, recovery: string) => void;
  timeoutMs?: number;
}

/**
 * A reply phrase made fit to search with, or null. The model writes phrases in normal case, so a capital letter marks a proper noun (a person's, firm's or
 * place's name) and the phrase is REFUSED; the survivors are plain lower-case words, 1 to 4 words, at most 40 characters, with no word from the person list.
 * This is a word-list control, not name detection: a lower-case name the model wrote in lower case would pass, which is why the prompt asks for normal case.
 */
export function cleanLeadImagePhrase(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const p = raw.replace(/\s+/g, ' ').trim();
  if (p.length < 3 || p.length > PHRASE_MAX_CHARS) return null;
  if (!/^[a-z0-9]+(?:[ -][a-z0-9]+)*$/.test(p)) return null;
  const words = p.split(/[ -]/);
  if (words.length > PHRASE_MAX_WORDS || words.some(w => PERSON_WORDS.has(w))) return null;
  return p;
}

/** The estimated cost in USD of a call of `promptChars` characters that spends all of `maxTokens`: 4 characters per input token. */
export function estimateLeadImagePhrasesCost(promptChars: number, maxTokens: number, pricing: { inputPer1M: number; outputPer1M: number }): number {
  return (Math.ceil(promptChars / 4) * pricing.inputPer1M + maxTokens * pricing.outputPer1M) / 1_000_000;
}

function phrasesFrom(text: string): string[] {
  let parsed: { phrases?: unknown } | null = null;
  try { parsed = parseJsonRobust(text) as { phrases?: unknown } | null; } catch { /* an unparsable reply has no phrases: the caller records its head */ }
  const list = Array.isArray(parsed?.phrases) ? parsed.phrases as unknown[] : [];
  const out: string[] = [];
  for (const raw of list) {
    const p = cleanLeadImagePhrase(raw);
    if (p && !out.includes(p)) out.push(p);
    if (out.length === MAX_PHRASES) break;
  }
  return out;
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`lead image phrases call timed out after ${ms} ms`)), ms); });
  try { return await Promise.race([work, limit]); } finally { if (timer) clearTimeout(timer); }
}

const scrubbed = (err: unknown): Error => new Error(redactFieldValue('apiKey', String((err as Error)?.message ?? err)));

type Refusal = { outcome: LeadImagePhrasesOutcome; reason: string; why: Error; recovery: string };

/** A reason not to call: no model, no usable price, or an estimated cost over the cap; null when the call may go ahead. */
function refusalBefore(input: LeadImagePhrasesInput, promptChars: number): Refusal | null {
  if (!input.model) return { outcome: 'disabled', reason: 'no-model', why: new Error(`the ${LEAD_IMAGE_QUERY_USAGE_ID} usage did not resolve to a model`), recovery: 'disabled: no other model is used' };
  if (!input.pricing) return { outcome: 'skipped', reason: 'no-price', why: new Error(`no price for ${input.model}`), recovery: 'skipped: the cost cannot be checked' };
  const cost = estimateLeadImagePhrasesCost(promptChars, input.maxTokens, input.pricing);
  if (!Number.isFinite(cost) || cost < 0) return { outcome: 'skipped', reason: 'no-price', why: new Error(`the cost estimate for ${input.model} is not a usable number`), recovery: 'skipped: the cost cannot be checked' };
  if (cost > LEAD_IMAGE_QUERY_MAX_COST_USD) return { outcome: 'skipped', reason: 'cost-over-cap', why: new Error(`estimated cost $${cost.toFixed(5)} is over the $${LEAD_IMAGE_QUERY_MAX_COST_USD} cap`), recovery: 'skipped: no call made' };
  return null;
}

/** Ask the model for the debate's phrases. Never throws; `phrases` is empty unless the outcome is 'ok'. */
export async function runLeadImagePhrases(rawInput: LeadImagePhrasesInput): Promise<LeadImagePhrasesResult> {
  const input = { ...rawInput, warn: (op: string, err: unknown, recovery: string) => { try { rawInput.warn(op, err, recovery); } catch { /* telemetry: silent by design */ } } };
  const fail = (outcome: LeadImagePhrasesOutcome, reason: string, why: Error, recovery: string): LeadImagePhrasesResult => {
    input.warn('Lead image phrases', why, recovery);
    return { phrases: [], outcome, reason };
  };
  const prompt = leadImagePhrasesPrompt(input.title);
  const refused = refusalBefore(input, prompt.length);
  if (refused) return fail(refused.outcome, refused.reason, refused.why, refused.recovery);
  let reply: string | { text: string; model?: string };
  try {
    reply = await withTimeout(input.generate(prompt), input.timeoutMs ?? LEAD_IMAGE_QUERY_TIMEOUT_MS);
  } catch (err) {
    const timedOut = /timed out/.test(String((err as Error)?.message ?? err));
    return fail('failed', timedOut ? 'timeout' : 'call-failed', scrubbed(err), 'failed: no phrase query, the pick stays no-match');
  }
  const text = (typeof reply === 'string' ? reply : reply?.text) ?? '';
  const model = (typeof reply === 'string' ? undefined : reply?.model) ?? input.model;
  const phrases = phrasesFrom(text);
  if (phrases.length === 0) {
    const r = fail('failed', 'no-usable-phrase', new Error(`no usable phrase in the reply (head: ${redactFieldValue('apiKey', text.slice(0, 200))})`), 'failed: no phrase query, the pick stays no-match');
    return { ...r, model };
  }
  return { phrases, outcome: 'ok', model };
}
