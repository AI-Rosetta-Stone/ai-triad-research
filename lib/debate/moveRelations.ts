// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Statement relations (t/2342, t/2341 A; Comp-Linguist p/183#230): for each prior point a statement uses, HOW it uses it: adopt, refine (what changed) or
 * dispute, or it declares a new point. The relation is DERIVED from the dialectical move the plan already names, so there is one set of moves, not a second
 * vocabulary; but it has its OWN table, because the edge classification (`MOVE_EDGE_MAP`) calls DISTINGUISH an attack and the two vocabularies must be
 * allowed to differ.
 *
 * A statement whose moves name no prior point has NO `relations` (untagged). Untagged is not 'new': 'new' only when the statement declares a new point, so the
 * restatement check (t/2343) can read untagged-or-new statements whose text overlaps a prior point.
 */

import { resolveMoveName } from './turnValidator/moves.js';

export type MoveRelation = 'adopt' | 'refine' | 'dispute' | 'new';

/** One prior point a statement uses: `ref` (an argument-network node id; absent for 'new'), the relation, and `delta` (one sentence; present for refine and dispute). */
export interface StatementRelation {
  ref?: string;
  relation: MoveRelation;
  delta?: string;
  /** The canonical move the relation was read from. */
  move: string;
}

/**
 * STIPULATED reading of the move names (Comp-Linguist p/183#230), not a measurement. Each move yields the relations listed: a move that accepts a claim and
 * limits where it holds (DISTINGUISH) or adds to it (EXTEND) REFINES it; only CONCEDE and INTEGRATE adopt it as it stands; the five attack moves dispute it;
 * CONCEDE AND PIVOT adopts the prior point and declares a new one; SPECIFY declares a new point.
 */
export const MOVE_RELATION_MAP: Readonly<Record<string, readonly MoveRelation[]>> = {
  'CONCEDE': ['adopt'],
  'INTEGRATE': ['adopt'],
  'EXTEND': ['refine'],
  'DISTINGUISH': ['refine'],
  'COUNTEREXAMPLE': ['dispute'],
  'UNDERCUT': ['dispute'],
  'EMPIRICAL CHALLENGE': ['dispute'],
  'BURDEN SHIFT': ['dispute'],
  'REFRAME': ['dispute'],
  'CONCEDE AND PIVOT': ['adopt', 'new'],
  'SPECIFY': ['new'],
};

const DELTA_MAX_CHARS = 240;

interface MoveLike { move: string; target?: string; detail?: string }

type Warn = (message: string) => void;

/** One relation of one move, or null (with a WARN) when it cannot be kept. */
function relationOf(relation: MoveRelation, move: string, m: MoveLike, delta: string, validRefs: ReadonlySet<string> | undefined, warn: Warn): StatementRelation | null {
  if (relation === 'new') return { relation, ...(delta ? { delta } : {}), move };
  const ref = m.target?.trim();
  if (!ref || !validRefs?.has(ref)) { warn(`Relations: dropped ${relation} for ${move}: the target ${ref ? `'${ref}' is not a known id` : 'is missing'}`); return null; }
  if (relation !== 'adopt' && !delta) { warn(`Relations: dropped ${relation} of ${ref} for ${move}: it has no delta`); return null; }
  return { ref, relation, ...(delta ? { delta } : {}), move };
}

/**
 * The relations a statement's planned moves declare. A relation that points at a prior point needs a `ref` that is a REAL id (in `validRefs`): an invalid or
 * missing one is dropped with a WARN, never guessed. refine and dispute need a delta (the move's own one-sentence detail): without one they are dropped with a
 * WARN. Returns undefined when nothing survives (untagged).
 */
export function deriveStatementRelations(moves: readonly (string | MoveLike)[], validRefs: ReadonlySet<string> | undefined, warn: Warn = () => undefined): StatementRelation[] | undefined {
  const out: StatementRelation[] = [];
  for (const m of moves) {
    if (typeof m === 'string') continue;
    const move = resolveMoveName(m.move);
    const delta = (m.detail ?? '').replace(/\s+/g, ' ').trim().slice(0, DELTA_MAX_CHARS);
    for (const relation of MOVE_RELATION_MAP[move] ?? []) {
      const r = relationOf(relation, move, m, delta, validRefs, warn);
      if (r) out.push(r);
    }
  }
  return out.length > 0 ? out : undefined;
}

/**
 * {@link deriveStatementRelations} for the turn pipeline (t/2436): the relations are derived on every statement (the data is cheap and always wanted), but a statement
 * whose moves drop several relations logs ONE line, not one per relation, so a debate with all the options off does not flood the console.
 */
export function relationsWithOneWarn(moves: readonly (string | MoveLike)[], validRefs: ReadonlySet<string> | undefined, log: Warn = message => console.warn(`[pipeline] ${message}`)): StatementRelation[] | undefined {
  const dropped: string[] = [];
  const relations = deriveStatementRelations(moves, validRefs, message => dropped.push(message));
  if (dropped.length > 0) log(dropped.length === 1 ? dropped[0] : `${dropped[0]} (and ${dropped.length - 1} more relation${dropped.length === 2 ? '' : 's'} dropped on this statement)`);
  return relations;
}
