// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The first look at a whole draft (t/3791): one call per viewpoint, saying for each part whether it objects, sets a
// condition or neither. It orders the agenda and feeds the preview; it never skips a part. Browser-safe.

import { parseAIJson } from '../helpers.js';
import { draftFirstLookPrompt } from '../prompts/draftTest.js';
import { initialAgenda } from './agenda.js';
import { startCall } from './callLog.js';
import { ATTEMPTS, type RunPartDeps } from './runPart.js';
import type { DraftPart, DraftSortAnswer, DraftTest } from './types.js';

export type FirstLookDeps = Pick<RunPartDeps, 'camps' | 'ask' | 'grounding' | 'taxonomy' | 'signal' | 'record'>;

export interface FirstLookResult {
  test: DraftTest;
  /** Viewpoints that gave no usable answer. They are absent from every part's `sort`, never counted as 'none'. */
  unanswered: string[];
  /** Parts a viewpoint that did answer left out, by viewpoint. Also absent from `sort`. */
  missing: Record<string, string[]>;
}

type Answers = Map<string, { answer: DraftSortAnswer; need?: string }>;
type Row = Record<string, unknown>;

const ANSWERS: readonly string[] = ['objection', 'condition', 'none'];
/**
 * The reply answers every part, so its length limit follows the number of parts: an objection with its need is about 100
 * tokens, and a model's thinking counts against the same limit. Never below what a short draft would be allowed anyway.
 */
export const firstLookMaxTokens = (parts: number): number => Math.max(16_384, 1_000 + 150 * parts);

/** The part a row answers, as a number: `1`, `1.`, `P1` or the prompt's own `PART 1`. */
const namedPart = (v: unknown): string | undefined => /^\s*(?:part\s*|p)?(\d+)\.?\s*$/i.exec(String(v))?.[1];
const numberOf = (part: DraftPart): string => part.id.replace(/^P/, '');
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

interface Parsed {
  /** By part id, for the parts the reply answers properly. */
  answers: Answers;
  /** Why it should be asked for again. Logged, so it never carries words of the draft. */
  fault?: string;
}

/** One part's answer, or nothing: no row, an unknown answer, or an objection or condition with no need. */
function readAnswer(row: Row | undefined): { answer: DraftSortAnswer; need?: string } | undefined {
  const answer = text(row?.answer);
  if (!ANSWERS.includes(answer)) return undefined;
  if (answer === 'none') return { answer };
  const need = text(row?.need);
  return need ? { answer: answer as DraftSortAnswer, need } : undefined;
}

function parseFirstLook(raw: string, parts: readonly DraftPart[]): Parsed {
  const json = parseAIJson<Row>(raw, { privatePayload: true });
  if (!json || !Array.isArray(json.parts)) return { answers: new Map(), fault: 'not a JSON object with a list of parts' };
  const rows = (json.parts as unknown[]).filter((r): r is Row => !!r && typeof r === 'object');
  const answers: Answers = new Map();
  for (const part of parts) {
    const answer = readAnswer(rows.find(r => namedPart(r.part) === numberOf(part)));
    if (answer) answers.set(part.id, answer);
  }
  const short = parts.length - answers.size;
  return { answers, ...(short > 0 ? { fault: `no usable answer on ${short} of ${parts.length} parts` } : {}) };
}

/**
 * One viewpoint's call, asked once more if any part lacks an answer; the two replies are put together. Empty when it gave
 * none, or the run was stopped.
 */
async function askCamp(test: DraftTest, camp: RunPartDeps['camps'][number], deps: FirstLookDeps): Promise<Answers> {
  const draft = test.parts.map(p => p.text).join('\n\n');
  const prompt = draftFirstLookPrompt({
    viewpoint: camp.viewpoint, soul: camp.soul, grounding: deps.taxonomy ? await deps.grounding(camp.id, draft) : '',
    numberedParts: test.parts.map(p => `PART ${numberOf(p)}\n${p.text}`).join('\n\n'),
  });
  let answers: Answers = new Map();
  for (let attempt = 1; attempt <= ATTEMPTS && !deps.signal?.aborted; attempt++) {
    let why: string;
    let raw: string | undefined;
    const ended = startCall(deps.record, { step: 'first_look', camp: camp.id, try: attempt, prompt });
    try {
      raw = await deps.ask(prompt, camp.id, firstLookMaxTokens(test.parts.length));
      const parsed = parseFirstLook(raw, test.parts);
      answers = new Map([...answers, ...parsed.answers]);
      if (!parsed.fault || answers.size === test.parts.length) {
        await ended({ answer: raw, ...(parsed.fault ? { unused: parsed.fault } : {}) });
        return answers;
      }
      why = parsed.fault;
    } catch (err) {
      // The error's name only: its message can quote the request, which holds the draft.
      why = `the AI call failed (${err instanceof Error ? err.name : 'unknown error'})`;
    }
    await ended({ ...(raw === undefined ? {} : { answer: raw }), unused: why });
    console.warn(`[draftTest] WARN: first look, ${camp.id}, attempt ${attempt}: ${why}`);
  }
  return answers;
}

/** The part with this run's answers, replacing any from before. */
function sorted(part: DraftPart, byCamp: readonly [string, Answers][]): DraftPart {
  const sort: Record<string, DraftSortAnswer> = {};
  const needs: Record<string, string> = {};
  for (const [camp, answers] of byCamp) {
    const found = answers.get(part.id);
    if (!found) continue;
    const { answer, need } = found;
    sort[camp] = answer;
    if (need) needs[camp] = need;
  }
  const next: DraftPart = { ...part, sort, sort_needs: needs };
  if (Object.keys(sort).length === 0) delete next.sort;
  if (Object.keys(needs).length === 0) delete next.sort_needs;
  return next;
}

/**
 * Reads the whole draft once per viewpoint. A stopped run, or one where no viewpoint answered, leaves the test as it
 * was. Parts the author took off the agenda stay off it; the rest are put in the order the answers give.
 */
export async function draftFirstLook(test: DraftTest, deps: FirstLookDeps): Promise<FirstLookResult> {
  const byCamp: [string, Answers][] = [];
  const unanswered: string[] = [];
  const missing: Record<string, string[]> = {};
  for (const camp of deps.camps) {
    if (deps.signal?.aborted) break;
    const answers = await askCamp(test, camp, deps);
    if (answers.size === 0) { unanswered.push(camp.id); continue; }
    byCamp.push([camp.id, answers]);
    const left = test.parts.filter(p => !answers.has(p.id)).map(p => p.id);
    if (left.length > 0) missing[camp.id] = left;
  }
  if (deps.signal?.aborted || byCamp.length === 0) return { test, unanswered, missing };
  const parts = test.parts.map(p => sorted(p, byCamp));
  return { test: { ...test, first_look_ideas: deps.taxonomy, parts, agenda: initialAgenda(parts).filter(id => test.agenda.includes(id)) }, unanswered, missing };
}
