// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// What the author typed on a problem card reaches no AI (t/3790#4). Exports keep it: the author's replies are part of the document they hand on. Browser-safe.
// Before a Test my draft debate can be shared, every share copy goes through this (t/3800).

import type { DebateSession } from '../types/session.js';
import type { DraftPart, DraftProblem } from './types.js';

function problemForAi(problem: DraftProblem): DraftProblem {
  const { answer, priority: _priority, owner: _owner, who, kind, ...rest } = problem;
  const out: DraftProblem = { ...rest };
  if (answer) out.answer = { kind: answer.kind, ...(answer.fix_id !== undefined ? { fix_id: answer.fix_id } : {}) };
  if (who && !who.edited) out.who = who;
  if (kind && !kind.edited) out.kind = kind;
  return out;
}

function partForAi(part: DraftPart): DraftPart {
  return {
    ...part,
    ...(part.problems ? { problems: part.problems.map(problemForAi) } : {}),
    ...(part.earlier ? { earlier: part.earlier.map(e => ({ ...e, problems: e.problems.map(problemForAi) })) } : {}),
  };
}

/** The saved calls are left out: their prompts hold the draft as it was each time, with what the author changed (t/3990). */
function withoutCalls<T extends Pick<DebateSession, 'diagnostics'>>(session: T): T {
  if (!session.diagnostics) return session;
  const { draft_calls: _calls, draft_prompt_blocks: _blocks, ...diagnostics } = session.diagnostics;
  return { ...session, diagnostics };
}

/** The session as an AI may read it: a copy when it holds a draft test, the same object otherwise. */
export function withoutAuthorWords<T extends Pick<DebateSession, 'draft_test' | 'diagnostics'>>(session: T): T {
  const draft = session.draft_test;
  if (!draft) return session;
  // The change record is the author's own sentences, before and after: none of it goes (t/3962#5).
  const { changes: _changes, ...test } = draft;
  return { ...withoutCalls(session), draft_test: { ...test, parts: draft.parts.map(partForAi) } };
}
