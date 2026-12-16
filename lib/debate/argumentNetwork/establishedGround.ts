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
 * The label is deterministic: the first 5 content words of the point (function words, auxiliaries and pronouns dropped), unique within the debate; no node id appears
 * in the visible text. KNOWN LIMIT: support and attack edges come from the move annotations, whose accuracy is unmeasured; the t/2342 relations replace them once on main.
 */

import { POVER_INFO, type SpeakerId } from '../types.js';
import { effectiveCamp } from './utils.js';

export const ESTABLISHED_GROUND_LIMIT = 15;
const LABEL_MAX_WORDS = 5;
const LABEL_MIN_WORDS = 2;
/**
 * Words that carry no content for a label (function words, auxiliaries and modals, pronouns, determiners, quantifiers and discourse words), so a label is made of the
 * point's own nouns, verbs and adjectives. A label is a HANDLE the debaters cite, not a summary.
 */
const FUNCTION_WORDS = new Set(('that this these those with from into over under about after before while when where which whom whose what than then also only just very such same ' +
  'any every each both either neither some many most more less much other another their there them they theirs its our ours your yours his her hers him she ' +
  'have has had having been being were was are will would should could shall might must does did done doing can cannot not but and nor for yet because since though ' +
  'although unless until whether however therefore thus hence indeed rather still even ever never once already again further instead likewise meanwhile otherwise ' +
  'upon within without across against between among through during toward towards onto per via own like unlike so').split(' '));

export interface GroundNode { id: string; text: string; speaker: string; steelman_of?: string; canonical_proposition?: string }
export interface GroundEdge { source: string; target: string; type: string }
export interface GroundPoint { id: string; label: string; camps: string[]; lastSupport: number }
export interface EstablishedGround { points: GroundPoint[]; dropped: number }

const orderOf = (id: string): number => { const m = /(\d+)$/.exec(id); return m ? Number(m[1]) : -1; };

/** 3-letter nouns that often carry a point (Comp-Linguist p/183#246), kept although short. */
const SHORT_CONTENT_WORDS = new Set(['law', 'tax', 'cap', 'ban', 'war', 'fee', 'gap', 'bug', 'act', 'pay', 'age', 'kill', 'fund']);
/** Short words that may appear in capitals at the start of a sentence and are not acronyms. */
const SHORT_FUNCTION_WORDS = new Set(['the', 'and', 'for', 'but', 'are', 'was', 'not', 'has', 'had', 'can', 'its', 'our', 'his', 'her', 'she', 'him', 'you', 'who', 'how', 'why', 'any', 'all', 'may', 'did', 'yet', 'nor', 'per', 'via', 'too', 'few', 'own']);

function isContentWord(w: string): boolean {
  const lower = w.toLowerCase();
  if (FUNCTION_WORDS.has(lower) || SHORT_FUNCTION_WORDS.has(lower)) return false;
  // An all-capitals token of 2+ letters (AI, EU, US, GDPR) is an acronym and carries the point; so do a few short nouns.
  return w.length >= 4 || /^[A-Z]{2,}$/.test(w) || SHORT_CONTENT_WORDS.has(lower);
}

/** The content words of one sentence, in order, kept as written: words of 4 or more letters, acronyms and a few short nouns, that are not function words (an opener like 'In empirical practice' leaves 'empirical practice'). */
function contentWords(sentence: string): string[] {
  return (sentence.match(/[A-Za-z][A-Za-z'-]*/g) ?? []).filter(isContentWord);
}

/**
 * The label of a point: its first 5 content words in order (the first sentence; the second as well when the first has fewer than 2). So a label NAMES what the point
 * is about ('independent body paid public funds', 'firm drags feet owed data'), where a cut of the first clause named nothing ('In empirical practice',
 * 'Recent copyright lawsuits ... demonstrate'; Comp-Linguist p/183#244). Telegraphic on purpose: it is a handle to cite in a clause, not a summary.
 * Empty when the text has no content word.
 */
export function groundLabel(text: string): string {
  const sentences = text.trim().split(/(?<=[.!?])\s+/);
  const words = contentWords(sentences[0] ?? '');
  if (words.length < LABEL_MIN_WORDS) words.push(...contentWords(sentences[1] ?? ''));
  return words.slice(0, LABEL_MAX_WORDS).join(' ');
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
    'Each line gives a few key words that mark a point; refer to the point in your own words, using those words as a handle. Spend your words on what you add or change. You may reopen a point only by saying what changed.',
    ...ground.points.map(p => `- ${p.label} (${p.camps.map(campName).join(', ')})`),
  ].join('\n');
}
