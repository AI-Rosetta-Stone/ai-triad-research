// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The "Aligned" tab's one selection function (t/2509, t/2510; HLD engineering/tech-lead/design/aligned-tab-hld.md section 3): where a BDI item agrees with other camps' items.
 * Pure: no I/O, no node: import, no import from lib/debate. The REST route, the Electron IPC handler and any other surface call this one function, so they cannot disagree.
 *
 * v1 alignment is an APPROVED `SUPPORTS` edge between this item and another BDI item, in either direction; the score is the edge's `confidence`, the "how" is its
 * `rationale`. Embedding similarity is not alignment (two opposed claims on one topic score high) and is not used here.
 */

import { getGlobalRecorder } from '../flight-recorder/index.js';
import { BUILTIN_AI_CONTEXT } from '../topic/browser.js';
import type { TopicContext } from '../topic/browser.js';

/** The fields of an edge this function reads. lib/debate's `Edge` is assignable to it. */
export interface AlignedEdge { source: string; target: string; type: string; confidence: number; rationale?: string; status: string }

/** What the caller knows about a node: the label and the BDI category. */
export interface AlignedNode { label: string; category: string }

/**
 * minScore is 0.90, not the HLD's first 0.75 (TL, t/2510; Comp-Linguist's read of real rows, t/2515): rows at 0.75 are often 'contributes to', not agreement, and rows at
 * 0.90 and above read as agreement in 83% of cases. The caps are unchanged.
 */
export const ALIGNED_DEFAULTS = { minScore: 0.9, maxCross: 8, maxSame: 3 } as const;

/**
 * THE source switch (PI D-199 (c), TL p/35#568): what counts as agreement, and how much. Given one record of `edges`, returns its agreement score in 0..1, or undefined when the
 * record is not agreement. The default reads an approved SUPPORTS edge's `confidence`; the validated agreement set (Comp-Linguist's judge) replaces it with a function that
 * returns the judge's score, and nothing else in alignedItems changes. `minScore`, the caps, direction, mutual pairs and the same-camp group are applied to whatever it returns.
 */
export type AlignedAgreement = (record: AlignedEdge) => number | undefined;

/** The v1 source: an approved SUPPORTS edge is agreement, and its confidence is the score. */
export const supportsAgreement: AlignedAgreement = (e) =>
  e.type === 'SUPPORTS' && e.status === 'approved' && typeof e.confidence === 'number' && Number.isFinite(e.confidence) ? e.confidence : undefined;

export interface AlignedOptions {
  /** The agreement source. Default: `supportsAgreement`. */
  agreement?: AlignedAgreement;
  /** A row needs a score `>= minScore`. Default 0.90 (t/2515). */
  minScore?: number;
  /** At most this many cross-camp rows. Default 8; 0 is allowed. */
  maxCross?: number;
  /** At most this many same-camp rows, shown last. Default 3; 0 hides the group. */
  maxSame?: number;
  /** Decides what a BDI node is and which camp an id belongs to. Default: the built-in AI context. */
  context?: TopicContext;
  /** Called once per node id that is BDI-shaped but missing from `nodeIndex`. Default: a WARN to the flight recorder. */
  warn?: (message: string) => void;
}

export interface AlignedRow {
  /** The OTHER node's id. */
  id: string;
  label: string;
  /** The other node's camp key (for example 'safetyist'), from the context. */
  pov: string;
  category: string;
  /** The winning edge's confidence, as stored. */
  score: number;
  /** Edges exist in both directions (then `direction` is 'both'). */
  mutual: boolean;
  /** 'out': nodeId to id. 'in': id to nodeId. */
  direction: 'out' | 'in' | 'both';
  /** The winning (higher-confidence) edge's rationale; null when it has none. */
  rationale: string | null;
  /** True only for the trailing same-camp group. */
  sameCamp: boolean;
}

function report(opts: AlignedOptions, message: string): void {
  if (opts.warn) opts.warn(message);
  else getGlobalRecorder()?.record({ type: 'system.error', component: 'aligned', level: 'warn', message });
}

/** A finite, non-negative number, else the default; an option that was given but unusable falls back with one WARN naming it. */
function bound(opts: AlignedOptions, name: 'minScore' | 'maxCross' | 'maxSame'): number {
  const value = opts[name];
  if (value === undefined) return ALIGNED_DEFAULTS[name];
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  report(opts, `Aligned: option ${name} (${String(value)}) is not a finite non-negative number; the default ${ALIGNED_DEFAULTS[name]} is used`);
  return ALIGNED_DEFAULTS[name];
}

/** What the qualifying edges between `nodeId` and one other node say, per direction (the best edge each way). */
interface Pair { id: string; outScore: number; outRationale: string | null; inScore: number; inRationale: string | null }

function campKeyOf(context: TopicContext, id: string): string | undefined {
  const camp = context.campOfNodeId(id);
  return camp === undefined || camp === 'situations' ? undefined : camp.key;
}

function byScoreThenLabel(a: AlignedRow, b: AlignedRow): number {
  return b.score - a.score || a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
}

/** The record's agreement score when it clears the floor, else undefined. A source that returns a non-finite number is not agreement. */
function scoreOf(e: AlignedEdge, agreement: AlignedAgreement, minScore: number): number | undefined {
  const score = agreement(e);
  return typeof score === 'number' && Number.isFinite(score) && score >= minScore ? score : undefined;
}

/** One entry per other BDI node with at least one qualifying edge to or from `nodeId`; the best edge in each direction is kept. */
function pairsOf(nodeId: string, edges: readonly AlignedEdge[], agreement: AlignedAgreement, minScore: number, context: TopicContext): Map<string, Pair> {
  const pairs = new Map<string, Pair>();
  for (const e of edges) {
    const agrees = scoreOf(e, agreement, minScore);
    if (agrees === undefined) continue;
    const out = e.source === nodeId;
    if (!out && e.target !== nodeId) continue;
    const other = out ? e.target : e.source;
    if (other === nodeId || campKeyOf(context, other) === undefined) continue;
    const pair = pairs.get(other) ?? { id: other, outScore: -1, outRationale: null, inScore: -1, inRationale: null };
    const score = out ? pair.outScore : pair.inScore;
    if (agrees > score) {
      if (out) { pair.outScore = agrees; pair.outRationale = e.rationale || null; } else { pair.inScore = agrees; pair.inRationale = e.rationale || null; }
    }
    pairs.set(other, pair);
  }
  return pairs;
}

/** The row for a pair: the higher confidence wins (a tie goes to the outgoing edge), `mutual` when both directions qualified. */
function rowOf(pair: Pair, node: AlignedNode, pov: string, ownCamp: string): AlignedRow {
  const out = pair.outScore >= 0;
  const inn = pair.inScore >= 0;
  const useOut = out && (!inn || pair.outScore >= pair.inScore);
  return {
    id: pair.id,
    label: node.label,
    pov,
    category: node.category,
    score: useOut ? pair.outScore : pair.inScore,
    mutual: out && inn,
    direction: out && inn ? 'both' : out ? 'out' : 'in',
    rationale: useOut ? pair.outRationale : pair.inRationale,
    sameCamp: pov === ownCamp,
  };
}

export function alignedItems(
  nodeId: string,
  edges: readonly AlignedEdge[],
  nodeIndex: ReadonlyMap<string, AlignedNode>,
  opts: AlignedOptions = {},
): AlignedRow[] {
  const context = opts.context ?? BUILTIN_AI_CONTEXT;
  const ownCamp = campKeyOf(context, nodeId);
  if (ownCamp === undefined) return [];
  const minScore = bound(opts, 'minScore');
  const maxCross = Math.floor(bound(opts, 'maxCross'));
  const maxSame = Math.floor(bound(opts, 'maxSame'));

  const cross: AlignedRow[] = [];
  const same: AlignedRow[] = [];
  for (const pair of pairsOf(nodeId, edges, opts.agreement ?? supportsAgreement, minScore, context).values()) {
    const node = nodeIndex.get(pair.id);
    if (!node) {
      report(opts, `Aligned: ${pair.id} has an approved SUPPORTS edge with ${nodeId} but is not in the taxonomy; its row is skipped`); // once: one pair per id
      continue;
    }
    const row = rowOf(pair, node, campKeyOf(context, pair.id) as string, ownCamp);
    (row.sameCamp ? same : cross).push(row);
  }
  return [...cross.sort(byScoreThenLabel).slice(0, maxCross), ...same.sort(byScoreThenLabel).slice(0, maxSame)];
}
