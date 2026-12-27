// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3563: reads the model's answer and checks it by code. A failed check is recorded for the reviewer, never repaired.
 */

import { encompassesEntries, EDIT_WEIGHING, type EmbedTexts } from '../editWeighing.js';
import { parseAIJson } from '../helpers.js';
import { getGlobalRecorder } from '../../flight-recorder/index.js';
import { REVIEW_STEP_DID, type ReviewCheckFinding, type ReviewedItem, type ReviewNewIdea, type ReviewStep } from './types.js';

/** A proposed new idea this similar to one the camp already has is reported (all-MiniLM-L6-v2 cosine). Stipulated. */
export const NEAR_COPY_SIMILARITY = 0.85;

export type ParsedReply = Pick<ReviewedItem,
  'summary' | 'proposal' | 'answers' | 'restored' | 'added_new' | 'new_ideas' | 'confidence' | 'could_not_tell'> & {
    judgements: Map<number, Pick<ReviewStep, 'reason_earns_it' | 'problem' | 'did'>>;
  };

type Raw = Record<string, unknown>;

const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const oneOf = <T extends string>(allowed: readonly T[], v: unknown): T | null => allowed.find(a => a === v) ?? null;

/** Says what of the model's answer was not used, with enough of it to see what it was. */
export function warnUnused(message: string, discarded: unknown): void {
  const whole = typeof discarded === 'string' ? discarded : JSON.stringify(discarded) ?? String(discarded);
  const sample = whole.length > 600 ? `${whole.slice(0, 300)} … ${whole.slice(-300)}` : whole;
  console.warn(`WARN [reflection-review] ${message}: ${sample}`);
  getGlobalRecorder()?.record({ type: 'system.error', component: 'reflection-review', level: 'warn', message, data: { discarded: sample } });
}

/** The entries of an array field that have every required string; anything else is left out, with a warning. */
function rows(value: unknown, required: readonly string[]): Raw[] {
  if (value === undefined || value === null) return [];
  const all: unknown[] = Array.isArray(value) ? value : [value];
  const usable = all.filter((v): v is Raw => Array.isArray(value) && isObject(v) && required.every(k => text(v[k]) !== null));
  if (usable.length < all.length) warnUnused(`left out entries without ${required.join(' and ')}`, all.filter(v => !usable.includes(v as Raw)));
  return usable;
}

function confidenceOf(value: unknown): ParsedReply['confidence'] {
  const known = oneOf(['high', 'medium', 'low'] as const, value);
  if (!known) warnUnused("no usable confidence; recorded as 'low'", value);
  return known ?? 'low';
}

function didOf(value: unknown): Pick<ReviewStep, 'did'> {
  if (value === undefined) return {};
  const did = oneOf(REVIEW_STEP_DID, value);
  if (did) return { did };
  warnUnused("left out a 'did' that is none of the four values", value);
  return {};
}

function judgementsOf(value: unknown): ParsedReply['judgements'] {
  const found: ParsedReply['judgements'] = new Map();
  for (const step of Array.isArray(value) ? value.filter(isObject) : []) {
    if (typeof step.wording !== 'number') continue;
    found.set(step.wording, { reason_earns_it: oneOf(['yes', 'no', 'unclear'] as const, step.reason_earns_it), problem: text(step.problem), ...didOf(step.did) });
  }
  return found;
}

function proposalOf(raw: Raw): ParsedReply['proposal'] | null {
  if (raw.proposal === 'no_change') return { kind: 'no_change' };
  const label = text(raw.label);
  const description = text(raw.description);
  return raw.proposal === 'new_text' && label && description ? { kind: 'new_text', label, description } : null;
}

const fromWording = (v: unknown): number | null => (typeof v === 'number' ? v : null);

function listsOf(raw: Raw): Pick<ParsedReply, 'answers' | 'restored' | 'added_new' | 'new_ideas'> {
  return {
    answers: rows(raw.answers, ['problem', 'how_the_proposal_deals_with_it']).map(a => ({ problem: text(a.problem)!, how_the_proposal_deals_with_it: text(a.how_the_proposal_deals_with_it)! })),
    restored: rows(raw.restored, ['entry']).map(r => ({ entry: text(r.entry)!, from_wording: fromWording(r.from_wording) ?? 0 })),
    added_new: rows(raw.added_new, ['entry']).map(a => ({ entry: text(a.entry)!, why: text(a.why) ?? '' })),
    new_ideas: rows(raw.new_items, ['label', 'description']).map(n => ({ label: text(n.label)!, description: text(n.description)!, from_wording: fromWording(n.from_wording) })),
  };
}

/** Null when the answer cannot be read: not JSON, no steps, no proposal or no summary. The caller retries once. */
export function parseReviewReply(reply: string): ParsedReply | null {
  const raw = parseAIJson<unknown>(reply);
  if (!isObject(raw) || !Array.isArray(raw.steps)) return null;
  const summary = text(raw.summary);
  const proposal = proposalOf(raw);
  if (!summary || !proposal) return null;
  return {
    summary,
    proposal,
    judgements: judgementsOf(raw.steps),
    ...listsOf(raw),
    confidence: confidenceOf(raw.confidence),
    could_not_tell: text(raw.what_i_could_not_tell),
  };
}

const THREE_LINES = /^An? (Belief|Desire|Intention) within .+ discourse that .+\nEncompasses: .+\nExcludes: .+$/;

function formFindings(description: string, on: string): ReviewCheckFinding[] {
  return THREE_LINES.test(description.trim())
    ? []
    : [{ check: 'three_line_form', on, detail: 'The text is not in the three-line form.' }];
}

function restoredFindings(restored: ParsedReply['restored'], steps: readonly ReviewStep[]): ReviewCheckFinding[] {
  return restored
    .filter(r => !steps.find(s => s.wording === r.from_wording)?.description.toLowerCase().includes(r.entry.toLowerCase()))
    .map(r => ({ check: 'restored_entry_not_in_wording', on: 'proposal', detail: `"${r.entry}" is not in wording ${r.from_wording}.` }));
}

function cosine(a: readonly number[], b: readonly number[]): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    aa += a[i] * a[i];
    bb += b[i] * b[i];
  }
  return aa === 0 || bb === 0 ? 0 : dot / Math.sqrt(aa * bb);
}

/** Proposed entries that match no entry of any saved wording. */
async function inventedFindings(parsed: ParsedReply, steps: readonly ReviewStep[], embed: EmbedTexts): Promise<ReviewCheckFinding[]> {
  if (parsed.proposal.kind !== 'new_text') return [];
  const proposed = encompassesEntries(parsed.proposal.description);
  const earlier = [...new Set(steps.flatMap(s => encompassesEntries(s.description)))];
  if (proposed.length === 0 || earlier.length === 0) return [];
  const vectors = await embed([...proposed, ...earlier]);
  const known = vectors.slice(proposed.length);
  const listed = new Set(parsed.added_new.map(a => a.entry.toLowerCase()));
  return proposed
    .filter((_, i) => !known.some(v => cosine(vectors[i], v) >= EDIT_WEIGHING.ENTRY_KEPT_SIMILARITY))
    .map(entry => ({
      check: 'entry_in_no_earlier_wording', on: 'proposal',
      detail: `"${entry}" is new, not from any earlier version${listed.has(entry.toLowerCase()) ? '' : ', and the model did not list it as added'}.`,
    }));
}

export interface ExistingIdea {
  id: string;
  text: string;
}

async function nearCopyFindings(ideas: readonly ReviewNewIdea[], existing: readonly ExistingIdea[], embed: EmbedTexts): Promise<ReviewCheckFinding[]> {
  if (ideas.length === 0 || existing.length === 0) return [];
  const vectors = await embed([...ideas.map(i => `${i.label}\n${i.description}`), ...existing.map(e => e.text)]);
  const known = vectors.slice(ideas.length);
  return ideas.flatMap((_, i) => {
    const scores = known.map(v => cosine(vectors[i], v));
    const best = scores.indexOf(Math.max(...scores));
    return scores[best] >= NEAR_COPY_SIMILARITY
      ? [{ check: 'new_idea_near_copy' as const, on: `new_ideas[${i}]`, detail: `Very close to ${existing[best].id}, which the camp already has.` }]
      : [];
  });
}

export async function checkReply(parsed: ParsedReply, steps: readonly ReviewStep[], currentDescription: string, existing: readonly ExistingIdea[], embed: EmbedTexts): Promise<ReviewCheckFinding[]> {
  const unchecked: ReviewCheckFinding[] = encompassesEntries(currentDescription).length > 0
    ? []
    : [{ check: 'scope_not_checked', on: 'proposal', detail: 'The idea has no "Encompasses" list, so its scope was not checked.' }];
  return [
    ...unchecked,
    ...(parsed.proposal.kind === 'new_text' ? formFindings(parsed.proposal.description, 'proposal') : []),
    ...parsed.new_ideas.flatMap((idea, i) => formFindings(idea.description, `new_ideas[${i}]`)),
    ...restoredFindings(parsed.restored, steps),
    ...await inventedFindings(parsed, steps, embed),
    ...await nearCopyFindings(parsed.new_ideas, existing, embed),
  ];
}
