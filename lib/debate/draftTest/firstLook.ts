// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// The first look at a whole draft (t/3791): one call per viewpoint, saying for each part whether it objects, sets a
// condition or neither. It orders the agenda and feeds the preview; it never skips a part. Browser-safe.

import { parseAIJson } from '../helpers.js';
import { draftFirstLookPrompt } from '../prompts/draftTest.js';
import { initialAgenda } from './agenda.js';
import { ATTEMPTS, type RunPartDeps } from './runPart.js';
import type { DraftPart, DraftSortAnswer, DraftTest } from './types.js';

export type FirstLookDeps = Pick<RunPartDeps, 'camps' | 'ask' | 'grounding' | 'signal'>;

export interface FirstLookResult {
  test: DraftTest;
  /** Viewpoints that gave no usable answer. They are absent from every part's `sort`, never counted as 'none'. */
  unanswered: string[];
}

type Answers = Map<string, { answer: DraftSortAnswer; need?: string }>;
type Row = Record<string, unknown>;

const ANSWERS: readonly string[] = ['objection', 'condition', 'none'];
const numberOf = (part: DraftPart): string => part.id.replace(/^P/, '');
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The answers by part id, or why the reply cannot be used. The reason is logged, so it never carries words of the draft. */
function parseFirstLook(raw: string, parts: readonly DraftPart[]): Answers | string {
  const json = parseAIJson<Row>(raw, { privatePayload: true });
  if (!json || !Array.isArray(json.parts)) return 'not a JSON object with a list of parts';
  const rows = (json.parts as unknown[]).filter((r): r is Row => !!r && typeof r === 'object');
  const answers: Answers = new Map();
  for (const part of parts) {
    const row = rows.find(r => String(r.part).replace(/^P/i, '') === numberOf(part));
    const answer = text(row?.answer);
    if (!ANSWERS.includes(answer)) return `no answer on part ${numberOf(part)}`;
    const need = text(row?.need);
    if (answer !== 'none' && !need) return `an objection or a condition on part ${numberOf(part)} with nothing on what it needs`;
    answers.set(part.id, { answer: answer as DraftSortAnswer, ...(answer !== 'none' ? { need } : {}) });
  }
  return answers;
}

/** One viewpoint's call, asked once more if the reply cannot be used. Nothing when it gave none, or the run was stopped. */
async function askCamp(test: DraftTest, camp: RunPartDeps['camps'][number], deps: FirstLookDeps): Promise<Answers | undefined> {
  const draft = test.parts.map(p => p.text).join('\n\n');
  const prompt = draftFirstLookPrompt({
    viewpoint: camp.viewpoint, soul: camp.soul, grounding: await deps.grounding(camp.id, draft),
    numberedParts: test.parts.map(p => `PART ${numberOf(p)}\n${p.text}`).join('\n\n'),
  });
  for (let attempt = 1; attempt <= ATTEMPTS && !deps.signal?.aborted; attempt++) {
    let why: string;
    try {
      const parsed = parseFirstLook(await deps.ask(prompt, camp.id), test.parts);
      if (typeof parsed !== 'string') return parsed;
      why = parsed;
    } catch (err) {
      // The error's name only: its message can quote the request, which holds the draft.
      why = `the AI call failed (${err instanceof Error ? err.name : 'unknown error'})`;
    }
    console.warn(`[draftTest] WARN: first look, ${camp.id}, attempt ${attempt}: ${why}`);
  }
  return undefined;
}

/** The part with this run's answers, replacing any from before. */
function sorted(part: DraftPart, byCamp: readonly [string, Answers][]): DraftPart {
  const sort: Record<string, DraftSortAnswer> = {};
  const needs: Record<string, string> = {};
  for (const [camp, answers] of byCamp) {
    const { answer, need } = answers.get(part.id)!;
    sort[camp] = answer;
    if (need) needs[camp] = need;
  }
  const next: DraftPart = { ...part, sort, sort_needs: needs };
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
  for (const camp of deps.camps) {
    if (deps.signal?.aborted) break;
    const answers = await askCamp(test, camp, deps);
    if (answers) byCamp.push([camp.id, answers]);
    else unanswered.push(camp.id);
  }
  if (deps.signal?.aborted || byCamp.length === 0) return { test, unanswered };
  const parts = test.parts.map(p => sorted(p, byCamp));
  return { test: { ...test, parts, agenda: initialAgenda(parts).filter(id => test.agenda.includes(id)) }, unanswered };
}
