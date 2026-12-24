// t/469: pure data model for the per-statement HOW view (Layout A, docs/ux/debate-statement-how.md).
// No React. Every field is read from the statement's own record or its argument network; nothing
// is synthesised. The plan stage is read only as a fallback for a community copy (withPlanStage, t/3082).

import type { ArgumentNetworkNode, ArgumentNetworkEdge, TranscriptEntry } from '../../types/debate';

export interface StatementHowItem {
  id: string; // the attacking or supporting node id
  text: string;
  kind: 'attacks' | 'supports';
  speaker?: 'accelerationist' | 'safetyist' | 'skeptic'; // the attacker's POV speaker; absent for other speakers
  /** t/1315: the transcript entry (statement) that holds this node, only when it is in the loaded transcript
   *  (the rule the synthesis transcript links use); absent means the id renders as plain text. */
  entryId?: string;
  /** t/1343: the attack edge's type (rebut, undercut, undermine), when the edge carries one. */
  attackType?: 'rebut' | 'undercut' | 'undermine';
}

/** t/1343: the claim's attacks and supports in display order. A claim that both supports and attacks this target
 *  (a concede-and-pivot move, t/1342#2) has its two cards next to each other in reading order, the concession
 *  (supports) then the pivot (attacks), where the attack would stand; the other supports follow the attacks. */
export function orderItems(attacks: StatementHowItem[], supports: StatementHowItem[]): StatementHowItem[] {
  const out: StatementHowItem[] = [];
  const paired = new Set<string>();
  for (const a of attacks) {
    const s = supports.find(x => x.id === a.id && !paired.has(x.id));
    if (s) { out.push(s); paired.add(s.id); }
    out.push(a);
  }
  for (const s of supports) if (!paired.has(s.id)) out.push(s);
  return out;
}

/** t/1343: true for an attacks card whose claim also supports the same target (the card right before it). */
export function isConcedeThenAttack(items: StatementHowItem[], i: number): boolean {
  const prev = items[i - 1];
  return items[i]?.kind === 'attacks' && prev?.kind === 'supports' && prev.id === items[i].id;
}

const POV_SPEAKERS = new Set(['accelerationist', 'safetyist', 'skeptic']);

/** The POV speaker of the entry that owns a node, or undefined for anything else (incl. 'system'). */
function povSpeakerOf(nodeId: string, nodes: ArgumentNetworkNode[], transcript: TranscriptEntry[]): StatementHowItem['speaker'] {
  const node = nodes.find(n => n.id === nodeId);
  const speaker = transcript.find(e => e.id === node?.source_entry_id)?.speaker as string | undefined;
  return speaker && POV_SPEAKERS.has(speaker) ? (speaker as StatementHowItem['speaker']) : undefined;
}

export interface StatementHowClaim {
  index: number; // 1-based, matches the C{n} badge
  node: ArgumentNetworkNode;
  attacks: StatementHowItem[];
  supports: StatementHowItem[];
}

export interface StatementHowMove {
  move: string;
  target?: string; // an argument-network id, when the move names one
  detail?: string;
}

export interface StatementHowAssumption {
  assumption: string;
  if_wrong?: string;
}

export interface StatementHowModel {
  claims: StatementHowClaim[];
  attackCount: number;
  supportCount: number;
  focus?: string;
  moves: StatementHowMove[];
  assumptions: StatementHowAssumption[];
  anticipated: string[];
}

/** The first `limit` items, and how many are left behind "Show N more" (per claim). */
export function collapseItems<T>(items: T[], limit = 3): { shown: T[]; hidden: number } {
  return { shown: items.slice(0, limit), hidden: Math.max(0, items.length - limit) };
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() !== '' ? v : undefined;
}

export function buildStatementHow(entry: TranscriptEntry, nodes: ArgumentNetworkNode[], edges: ArgumentNetworkEdge[], transcript: TranscriptEntry[] = []): StatementHowModel {
  const entryNodes = nodes.filter(n => n.source_entry_id === entry.id);
  const textOf = new Map(nodes.map(n => [n.id, n.text ?? '']));
  const loaded = new Set(transcript.map(e => e.id));
  const entryOf = (id: string) => {
    const src = nodes.find(n => n.id === id)?.source_entry_id;
    return src && loaded.has(src) ? src : undefined;
  };
  const claims: StatementHowClaim[] = entryNodes.map((node, i) => {
    const incoming = edges.filter(e => e.target === node.id);
    const item = (e: ArgumentNetworkEdge): StatementHowItem => ({ id: e.source, text: textOf.get(e.source) ?? '', kind: e.type as 'attacks' | 'supports', speaker: povSpeakerOf(e.source, nodes, transcript), entryId: entryOf(e.source),
      ...(e.type === 'attacks' && e.attack_type ? { attackType: e.attack_type } : {}) });
    return {
      index: i + 1,
      node,
      attacks: incoming.filter(e => e.type === 'attacks').map(item),
      supports: incoming.filter(e => e.type === 'supports').map(item),
    };
  });
  const meta = (entry.metadata ?? {}) as Record<string, unknown>;
  const moves = Array.isArray(meta.move_types)
    ? (meta.move_types as Record<string, unknown>[])
      .map(m => ({ move: asString(m.move) ?? '', target: asString(m.target), detail: asString(m.detail) }))
      .filter(m => m.move !== '')
    : [];
  const assumptions = Array.isArray(meta.key_assumptions)
    ? (meta.key_assumptions as Record<string, unknown>[])
      .map(a => ({ assumption: asString(a.assumption) ?? '', if_wrong: asString(a.if_wrong) }))
      .filter(a => a.assumption !== '')
    : [];
  const anticipated = Array.isArray(meta.anticipated_responses)
    ? (meta.anticipated_responses as unknown[]).map(asString).filter((s): s is string => s !== undefined)
    : [];
  return {
    claims,
    attackCount: claims.reduce((n, c) => n + c.attacks.length, 0),
    supportCount: claims.reduce((n, c) => n + c.supports.length, 0),
    focus: asString(meta.focus_point),
    moves,
    assumptions,
    anticipated,
  };
}

/** t/3082: a community copy drops plan metadata but keeps the plan stage in its published diagnostics. Fills the focus, moves and anticipated
 *  responses from that stage when the statement's own metadata gave none. Assumptions are not in the plan stage. */
export function withPlanStage(model: StatementHowModel, stages: unknown): StatementHowModel {
  if (!Array.isArray(stages)) return model;
  const plan = (stages as { stage?: string; work_product?: Record<string, unknown> }[]).filter(s => s?.stage === 'plan').at(-1)?.work_product;
  if (!plan) return model;
  const moves = Array.isArray(plan.planned_moves)
    ? (plan.planned_moves as Record<string, unknown>[]).map(m => ({ move: asString(m.move) ?? '', target: asString(m.target), detail: asString(m.detail) })).filter(m => m.move !== '')
    : [];
  const anticipated = Array.isArray(plan.anticipated_responses)
    ? (plan.anticipated_responses as unknown[]).map(asString).filter((s): s is string => s !== undefined)
    : [];
  return {
    ...model,
    focus: model.focus ?? asString(plan.strategic_goal),
    moves: model.moves.length > 0 ? model.moves : moves,
    anticipated: model.anticipated.length > 0 ? model.anticipated : anticipated,
  };
}

/** The counts line, with zero terms left out: "2 claims · 5 attacks · 1 support". */
export function statementCounts(m: StatementHowModel): string {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  return [
    m.claims.length > 0 && plural(m.claims.length, 'claim'),
    m.attackCount > 0 && plural(m.attackCount, 'attack'),
    m.supportCount > 0 && plural(m.supportCount, 'support'),
  ].filter(Boolean).join(' · ');
}

/** The debate fields the HOW view reads, looked up for one statement. */
export function readDebateHow(debate: { argument_network?: { nodes: ArgumentNetworkNode[]; edges: ArgumentNetworkEdge[] } } | null | undefined) {
  return { nodes: debate?.argument_network?.nodes, edges: debate?.argument_network?.edges ?? [] };
}
