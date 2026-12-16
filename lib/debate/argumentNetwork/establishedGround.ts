// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Established ground (t/2343, t/2341 B; Comp-Linguist p/183#234). The prompt already says "do not restate", but its block lists only OTHER camps' claims, capped,
 * cited by speaker name: ground that several camps share, and a camp's own earlier points, never reach it. This block lists ground the camps have ACCEPTED.
 *
 * All rules are deterministic, no model call. A point is established ground when
 *   (a) at least TWO different camps each support or adopt it in separate statements (a support edge, which an INTEGRATE or a CONCEDE builds; the camp that
 *       stated it counts as one, so the stater plus one other camp's support is enough), and
 *   (b) no LATER statement by any camp disputes it (an attack edge whose source is later than the last support removes it: a disputed point is not ground).
 * One camp restating its own point is NOT ground. Order: more camps first, then most recent; limit 15, the number dropped by the limit is reported.
 * The label is deterministic: the point's own text cut at its first clause or 8 words (never ending on a stop word), unique within the debate; no node id appears
 * in the visible text. KNOWN LIMIT: support and attack edges come from the move annotations, whose accuracy is unmeasured; the t/2342 relations replace them once on main.
 */

import { POVER_INFO, type SpeakerId } from '../types.js';
import { effectiveCamp } from './utils.js';

export const ESTABLISHED_GROUND_LIMIT = 15;
const LABEL_MAX_WORDS = 8;
/** A label never ends on one of these (Comp-Linguist p/183#236: a cut at 8 words must not leave '...that can stop the'). */
const TRAILING_STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'to', 'and', 'or', 'that', 'which', 'who', 'for', 'in', 'on', 'with', 'by', 'at', 'is', 'are', 'be', 'as']);

export interface GroundNode { id: string; text: string; speaker: string; steelman_of?: string; canonical_proposition?: string }
export interface GroundEdge { source: string; target: string; type: string }
export interface GroundPoint { id: string; label: string; camps: string[]; lastSupport: number }
export interface EstablishedGround { points: GroundPoint[]; dropped: number }

const orderOf = (id: string): number => { const m = /(\d+)$/.exec(id); return m ? Number(m[1]) : -1; };

/** The point's text cut at its first clause break or at 8 words, whichever comes first, without trailing punctuation. */
export function groundLabel(text: string): string {
  const firstClause = text.trim().split(/[,;:.!?—–(]/)[0] ?? '';
  const words = firstClause.trim().split(/\s+/).filter(Boolean).slice(0, LABEL_MAX_WORDS);
  while (words.length > 1 && TRAILING_STOP_WORDS.has(words[words.length - 1].toLowerCase())) words.pop();
  return words.join(' ').replace(/[\s"'”’)]+$/, '');
}

/** The ground the camps have accepted so far, strongest first. Nodes and edges are the argument network's; `revoice_of` edges are ignored. */
export function findEstablishedGround(nodes: readonly GroundNode[], edges: readonly GroundEdge[], limit: number = ESTABLISHED_GROUND_LIMIT): EstablishedGround {
  const camp = new Map(nodes.map(n => [n.id, effectiveCamp(n)]));
  const found: { node: GroundNode; camps: Set<string>; lastSupport: number }[] = [];
  for (const node of nodes) {
    const own = camp.get(node.id)!;
    const camps = new Set([own]);
    let lastSupport = -1;
    for (const e of edges) {
      if (e.type !== 'supports' || e.target !== node.id) continue;
      const c = camp.get(e.source);
      if (!c || c === own) continue;
      camps.add(c);
      lastSupport = Math.max(lastSupport, orderOf(e.source));
    }
    if (camps.size < 2) continue;
    const disputed = edges.some(e => e.type === 'attacks' && e.target === node.id && orderOf(e.source) > lastSupport);
    if (!disputed) found.push({ node, camps, lastSupport });
  }
  found.sort((a, b) => b.camps.size - a.camps.size || b.lastSupport - a.lastSupport);
  const used = new Set<string>();
  const points = found.slice(0, limit).map(({ node, camps, lastSupport }) => {
    const base = groundLabel(node.canonical_proposition || node.text) || 'an accepted point';
    let label = base;
    for (let n = 2; used.has(label); n++) label = `${base} (${n})`;
    used.add(label);
    return { id: node.id, label, camps: [...camps].sort(), lastSupport };
  });
  return { points, dropped: Math.max(0, found.length - points.length) };
}

const campName = (c: string): string => POVER_INFO[c as Exclude<SpeakerId, 'user'>]?.label ?? c;

/** The prompt block, or '' when no ground has been accepted yet. The text names each point by its label and the camps that hold it; no node id. */
export function formatEstablishedGround(ground: EstablishedGround): string {
  if (ground.points.length === 0) return '';
  return [
    '',
    '=== GROUND SEVERAL CAMPS HAVE ACCEPTED SO FAR ===',
    'Refer to these points by their labels in a clause; spend your words on what you add or change. You may reopen a point only by saying what changed.',
    ...ground.points.map(p => `- ${p.label} (${p.camps.map(campName).join(', ')})`),
  ].join('\n');
}
