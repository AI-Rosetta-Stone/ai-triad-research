// t/2923 item 2: one paragraph-1 instruction per draft turn, chosen in code by priority (Main CL, t/2923#5), instead of up to six
// always-on instructions competing for the opening sentence (t/2841 review, contradiction 1). Priority:
//   1. 'self'       a directive aimed at this debater with a required pattern: the pattern owns paragraph 1. The audience "lead with"
//                   sentence and the concluding verdict-and-concessions text are not emitted.
//   2. 'directed'   a directive aimed at another seat, or aimed at this debater with no pattern: the directive still owns the first
//                   sentence; a concluding turn gives its verdict after it.
//   3. 'concluding' the one-sentence verdict first, then the concessions.
//   4. 'default'    the audience's own "lead with" sentence.

export type OpeningCell = 'self' | 'directed' | 'concluding' | 'default';

interface Directive { move: string; isTargeted: boolean; directResponsePattern?: string }

export function openingCell(input: { phase?: string; pendingIntervention?: Directive }): OpeningCell {
  const pi = input.pendingIntervention;
  if (pi) return pi.isTargeted && pi.directResponsePattern ? 'self' : 'directed';
  return input.phase === 'concluding' ? 'concluding' : 'default';
}

/** Moves whose required pattern already says how long paragraph 1 (or the statement) is; no 2-3 sentence limit is added to them. */
const OWN_LENGTH_MOVES: ReadonlySet<string> = new Set(['PIN', 'PROBE', 'COMPRESS', 'COMMIT', 'SEQUENCE', 'REDIRECT']);

/** Whether the "paragraph 1 is 2-3 sentences" instruction applies to a directive aimed at this debater. */
export function limitsParagraphOne(pi?: Directive): boolean {
  if (!pi?.isTargeted) return false;
  return !(pi.directResponsePattern && OWN_LENGTH_MOVES.has(pi.move));
}

/** The concluding turn's assignment line for this cell; '' when a directive pattern owns the opening. */
export function concludingAssignment(cell: OpeningCell, verdictFirst: string, verdictAfter: string): string {
  if (cell === 'self') return '';
  return cell === 'directed' ? verdictAfter : verdictFirst;
}
