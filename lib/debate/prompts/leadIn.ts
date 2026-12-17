// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2342 (t/2341 A), the lead-in half: when the plan uses an earlier point, the draft is told to open with a short sentence that says HOW it
// uses it and names the point in words (never an id). Off unless the debate option `statementLeadIn` is on. Text reviewed by Comp-Linguist
// (p/183#261-#264).

import { POVER_INFO } from '../poverInfo.js';
import { MOVE_RELATION_MAP, type MoveRelation } from '../moveRelations.js';
import { resolveMoveName } from '../turnValidator/moves.js';

/** An argument-network node a plan can target, as the lead-in needs it. `order` is its position in the network (later = more recent). */
export interface LeadInNode { speaker: string; text: string; order: number }
export type LeadInNodes = Readonly<Record<string, LeadInNode>>;

/** At most this many lead-ins. */
export const LEAD_IN_MAX = 2;
/** Words of the earlier point quoted in the block. */
export const LEAD_IN_QUOTE_WORDS = 12;

/** Which two are kept when a plan has more: the disagreement first, since it is what the reader most needs to see (Comp-Linguist p/183#262). */
const PRIORITY: Readonly<Record<string, number>> = { dispute: 0, refine: 1, adopt: 2 };

interface PlannedMove { move?: string; target?: string }

export interface LeadInLine {
  relation: Exclude<MoveRelation, 'new'>;
  target: string;
  own: boolean;
  line: string;
}

const quote = (text: string): string => {
  const ws = text.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  const shown = ws.slice(0, LEAD_IN_QUOTE_WORDS).join(' ').replace(/[.,;:\s]+$/, '');
  return ws.length > LEAD_IN_QUOTE_WORDS ? `${shown}...` : shown;
};

const campOf = (speaker: string): string => (POVER_INFO as Record<string, { label: string } | undefined>)[speaker]?.label ?? speaker;

function lineFor(relation: Exclude<MoveRelation, 'new'>, own: boolean, node: LeadInNode): string | null {
  const q = `"${quote(node.text)}"`;
  if (own) {
    // A dispute of the speaker's own point is a self-correction; it gets no lead-in (Comp-Linguist p/183#264).
    if (relation === 'dispute') return null;
    return `- Build on your own earlier point ${q}: start "Building on my point that ..."`;
  }
  const camp = campOf(node.speaker);
  if (relation === 'adopt') return `- Adopt the ${camp}'s point ${q}: start "Adopting the ${camp}'s point that ..."`;
  if (relation === 'refine') return `- Refine the ${camp}'s point ${q}: start "Refining the ${camp}'s point that ..., by ..." (say what you change)`;
  return `- Dispute the ${camp}'s point ${q}: start "Disputing the ${camp}'s point that ..., because ..." (say why)`;
}

/** The plan's `planned_moves`, or none when the plan is not JSON. */
function plannedMoves(planJson: string): PlannedMove[] {
  try {
    const parsed = JSON.parse(planJson) as { planned_moves?: unknown };
    return Array.isArray(parsed?.planned_moves) ? (parsed.planned_moves as PlannedMove[]) : [];
  } catch {
    return [];
  }
}

/** The lines one move yields: one per non-'new' relation of the move, when its target is a known node. */
function linesOfMove(m: PlannedMove, nodes: LeadInNodes, speaker: string): (LeadInLine & { order: number })[] {
  const target = m.target?.trim();
  const node = target ? nodes[target] : undefined;
  if (!m.move || !target || !node) return [];
  const out: (LeadInLine & { order: number })[] = [];
  for (const relation of MOVE_RELATION_MAP[resolveMoveName(m.move)] ?? []) {
    if (relation === 'new') continue;
    const own = node.speaker === speaker;
    const line = lineFor(relation, own, node);
    if (line) out.push({ relation, target, own, line, order: node.order });
  }
  return out;
}

/** Every qualifying move of the plan, in the order they are kept: dispute, refine, adopt; the more recent target first within a relation. */
export function leadInLines(planJson: string, nodes: LeadInNodes | undefined, speaker: string): LeadInLine[] {
  if (!nodes) return [];
  const found: (LeadInLine & { order: number })[] = [];
  const seen = new Set<string>();
  for (const m of plannedMoves(planJson)) {
    for (const candidate of linesOfMove(m, nodes, speaker)) {
      const key = `${candidate.relation}:${candidate.target}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(candidate);
    }
  }
  return found
    .sort((a, b) => PRIORITY[a.relation] - PRIORITY[b.relation] || b.order - a.order)
    .slice(0, LEAD_IN_MAX)
    .map(({ order: _order, ...rest }) => rest);
}

/** The draft-prompt block, or '' when no move of the plan qualifies. */
export function buildLeadInBlock(planJson: string, nodes: LeadInNodes | undefined, speaker: string): string {
  const lines = leadInLines(planJson, nodes, speaker);
  if (lines.length === 0) return '';
  return `
=== LEAD-IN: HOW YOU USE EARLIER POINTS ===
Your plan uses earlier points. Start your statement with one short sentence for each point below (two at most) that says how you use it and names the point in plain words. Never write an id such as AN-4. Then spend the rest of the statement on what you add; do not argue the point again.
${lines.map(l => l.line).join('\n')}
`;
}
