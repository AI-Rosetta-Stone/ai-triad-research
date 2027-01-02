// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4021: what a debate list row says about a draft test. Counts only: this is written into the list's index file,
// so no draft text, title or name may enter it. Browser-safe.

import { getGlobalRecorder } from '../../flight-recorder/index.js';
import type { TranscriptEntry } from '../types/session.js';
import { heardNoObjection } from './noObjection.js';
import type { DraftPart, DraftTest } from './types.js';

export interface DraftListSummary {
  /** Passages in the draft. */
  total: number;
  /** Passages set to be tested. */
  agenda: number;
  /** Of those, how many were debated and have their list. */
  read: number;
  /** A run has begun on some passage, so the draft was sent, even if none is read yet. */
  started: boolean;
  /** Every critic was heard and none objected (`heardNoObjection`). An empty list alone does not mean this. */
  clear: boolean;
  /** Listed problems and wording notes, and how many of them the author has answered. */
  problems: number;
  decided: number;
  /** Answers that changed the text, not tested since. */
  untested: number;
}

const wasRead = (part: DraftPart): boolean => part.state === 'done' && Array.isArray(part.problems);

function count(draft: DraftTest, camps: readonly string[], transcript: readonly TranscriptEntry[]): DraftListSummary {
  const parts = draft.parts;
  const inAgenda = new Set(draft.agenda);
  const rows = parts.flatMap(part => (part.problems ?? []).map(problem => ({ part, problem })));
  return {
    total: parts.length,
    agenda: inAgenda.size,
    read: parts.filter(part => inAgenda.has(part.id) && wasRead(part)).length,
    started: parts.some(part => part.state !== 'not_started'),
    clear: heardNoObjection(draft, camps, transcript),
    problems: rows.length,
    decided: rows.filter(r => r.problem.answer?.kind).length,
    untested: rows.filter(r => r.problem.answer?.kind === 'changed' && r.part.debated_text !== r.part.text).length,
  };
}

/** Undefined when the debate is not a draft test, or its saved draft can't be counted: the row is listed without it. */
export function draftListSummary(debate: Record<string, unknown>): DraftListSummary | undefined {
  const draftTest = debate.draft_test;
  if (draftTest === undefined || draftTest === null) return undefined;
  try {
    const draft = draftTest as DraftTest;
    if (!Array.isArray(draft.parts) || !Array.isArray(draft.agenda)) throw new TypeError('draft_test has no parts or agenda list');
    const camps = (debate.active_povers as string[]).filter(id => id !== 'user');
    return count(draft, camps, debate.transcript as TranscriptEntry[]);
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'draftListSummary', level: 'warn',
      message: 'draft_test is not countable; the debate is listed without its draft counts',
      error: { name: (err as Error).name, message: (err as Error).message, stack: (err as Error).stack },
    });
    return undefined;
  }
}
