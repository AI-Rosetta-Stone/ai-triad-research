// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// One-term AI draft for the desktop "Define this term" editor (t/1530, HLD t1524 §3.5 step 3).
// The draft itself is Debate Engine's one shared implementation, lib/debate/glossaryPass.draftGlossaryTerm
// (t/1527, TL ruling): same prompt, same grounding rules, same validator as the server. This file adapts it
// to the desktop transport: it never throws inside the lib, so "no draft" becomes an ActionableError here and
// the editor tells the admin to write the definition by hand. `generate` and `warn` are injected (the IPC
// handler supplies the synthesis.glossary usage id), so this file has no Electron import.

import { ActionableError } from '../../../lib/debate/errors.js';
import { draftGlossaryTerm } from '../../../lib/debate/glossaryPass.js';
import type { TranscriptEntry } from '../../../lib/debate/types.js';
import type { GlossaryDraftRequest, GlossaryDraftResult } from './debateGlossaryTypes.js';

export interface DraftDeps {
  /** One model call on the synthesis.glossary usage id: prompt in, raw text out. */
  generate: (prompt: string) => Promise<string>;
  /** Model name recorded as the draft's provenance (the usage id's model). */
  model: string;
  warn: (operation: string, error: unknown, recovery: string) => void;
}

/** The text of the concluding entries (where the synthesis's coined terms get defined), so a term selected there counts as present. */
export function synthesisTextOf(transcript: readonly TranscriptEntry[]): string {
  return transcript
    .filter((e) => e.type === 'concluding')
    .map((e) => String(e.content ?? ''))
    .join('\n\n');
}

/** At most this many turn hints: the lib sends them to the model, so an unbounded list is a prompt-size lever. */
export const MAX_DRAFT_TURN_HINTS = 20;

function refuseDraftRequest(problem: string): never {
  throw new ActionableError({
    goal: 'Draft a glossary definition',
    problem,
    location: 'glossaryDraft',
    nextSteps: ['Select the term in the transcript again and retry'],
  });
}

/** The IPC request comes from the renderer: refuse a malformed one before any model call (t/1565). */
export function checkDraftRequest(req: unknown, transcriptLength: number): GlossaryDraftRequest {
  if (typeof req !== 'object' || req === null) refuseDraftRequest('the draft request must be an object');
  const r = req as Partial<GlossaryDraftRequest>;
  if (typeof r.debateId !== 'string' || r.debateId === '') refuseDraftRequest('debateId must be a non-empty string');
  if (typeof r.term !== 'string' || r.term.trim() === '' || r.term.length > 80) refuseDraftRequest('term must be a string of 1-80 characters');
  if (r.turns !== undefined) {
    if (!Array.isArray(r.turns) || r.turns.length > MAX_DRAFT_TURN_HINTS) refuseDraftRequest(`turns must be an array of at most ${MAX_DRAFT_TURN_HINTS} transcript indexes`);
    const bad = r.turns.find((n) => !Number.isInteger(n) || n < 0 || n >= transcriptLength);
    if (bad !== undefined) refuseDraftRequest(`turns has ${String(bad)}, which is not a transcript index in 0-${transcriptLength - 1}`);
  }
  return r as GlossaryDraftRequest;
}

export async function draftTermForDebate(
  transcript: readonly TranscriptEntry[],
  req: GlossaryDraftRequest,
  deps: DraftDeps,
): Promise<GlossaryDraftResult> {
  checkDraftRequest(req, transcript.length);
  const draft = await draftGlossaryTerm({
    transcript,
    synthesis: synthesisTextOf(transcript),
    term: typeof req.term === 'string' ? req.term : '',
    turnHint: req.turns,
    model: deps.model,
    generate: deps.generate,
    warn: deps.warn,
  });
  if (!draft) {
    throw new ActionableError({
      goal: 'Draft a glossary definition',
      problem: `No draft could be made for "${String(req.term ?? '').slice(0, 80)}" (the reason is in the log)`,
      location: 'glossaryDraft',
      nextSteps: ['Write the definition by hand, or select the term as it appears in the transcript and try again'],
    });
  }
  return draft;
}
