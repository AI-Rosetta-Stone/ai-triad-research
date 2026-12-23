// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Restatement metrics (t/2345, t/2341 D; Comp-Linguist owns the interpretation). A port of CL's read-only measure `research/comp-linguist/analyses/t2340/dup.py`:
 *   - cross_camp_restatement_rate = close cross-camp sentence pairs per 100 sentences, where a pair is a sentence of one camp and a LATER-turn sentence of another
 *     camp whose content-word cosine is at least 0.6;
 *   - unattributed_restatement_rate = those pairs whose later sentence (or the one before it) carries no attribution marker (a camp name, 'already', 'as X said',
 *     'agree').
 * STIPULATED and CRUDE: bag-of-words cosine, a 0.6 cut and a marker regex, none validated on a labelled sample. NOTHING may gate on it before that validation
 * (Comp-Linguist, t/2345#1); this module only measures. No model call, no I/O. Sentences are those of at least 6 words.
 * Parity with dup.py, checked by hand on debate 220842bf: 645 sentences, 35 pairs, 17 unattributed (5.43 per 100), the same counts the script prints.
 */

export const RESTATEMENT_COSINE = 0.6;
const MIN_SENTENCE_WORDS = 6;
const NON_CAMP = new Set(['user', 'system', 'moderator']);
const STOP = new Set('the a an of to and in is are be that this it as for on with by or not but at from we they their our can will would should if than then so any all one two more most also has have had been was were which who what when where into over out up no do does'.split(' '));
/** CL's marker regex: a camp name of the debate's topic (t/2879), or 'already', 'as <few words> said/noted/argued', 'agree'. */
function attributionMarker(campKeys: readonly string[]): RegExp {
  const names = campKeys.map(k => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const camps = names === '' ? '' : `(${names})|`;   // no camps: no name alternative, never an empty group that matches everything
  return new RegExp(`${camps}\\b(already|as .{0,30} (said|noted|argued)|agree)`, 'i');
}

/** `metadata.difference_check` marks an answer to the difference-check question (t/2346): it restates by design, so the measure skips it (Comp-Linguist p/183#252). */
export interface RestatementEntry { speaker: string; type: string; content?: string; metadata?: Record<string, unknown> }
export interface RestatementMetrics {
  sentences: number;
  pairs: number;
  unattributedPairs: number;
  /** Close cross-camp pairs per 100 sentences; 0 with no sentences. */
  cross_camp_restatement_rate: number;
  unattributed_restatement_rate: number;
}

/** Words before a full stop that is NOT a sentence end: a citation or title abbreviation ('Authors Guild v. Anthropic', 'No. 5', 'et al.'). The refined measure only. */
const CITATION_ABBREVIATION = /(?:^|\s)(?:v|vs|No|Nos|Sec|Art|Inc|Corp|Co|Ltd|Dr|Mr|Ms|Mrs|St|cf|al|e\.g|i\.e|U\.S|U\.S\.C|C\.F\.R)$/i;

/** Sentences of at least 6 words, with markdown links reduced to their text. `refined` does not split after a citation abbreviation. */
export function restatementSentences(content: string, refined = false): string[] {
  const plain = content.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  const parts: string[] = [];
  for (const piece of plain.split(/(?<=[.!?])\s+/)) {
    const last = parts.length - 1;
    if (refined && last >= 0 && CITATION_ABBREVIATION.test(parts[last].replace(/\.$/, ''))) parts[last] = `${parts[last]} ${piece}`;
    else parts.push(piece);
  }
  return parts.map(s => s.trim()).filter(s => s.split(/\s+/).filter(Boolean).length >= MIN_SENTENCE_WORDS);
}

const NEGATION = /\b(?:not|no|never|cannot|without|neither|nor|none|nothing)\b|n't\b/i;
/** A number, web address, or case/statute citation a sentence carries: two sentences that share one cite the same source or figure, which is not a restatement (Comp-Linguist p/183#283). */
function citationTokens(sentence: string): Set<string> {
  const out = new Set<string>();
  for (const m of sentence.matchAll(/\bhttps?:\/\/\S+|\b\d[\d,.]*\d\b|\b[A-Z][\w&'-]* v\.? [A-Z][\w&'-]*|\b\d+ U\.S\.C\.?(?: § ?\d+)?|§ ?\d+[\w.-]*/g)) out.add(m[0].toLowerCase());
  return out;
}
/** The refined measure skips a close pair that shares a citation token, or in which exactly one side carries a negation. */
function skippedByRefinement(a: string, b: string): boolean {
  if (NEGATION.test(a) !== NEGATION.test(b)) return true;
  const ta = citationTokens(a);
  for (const t of citationTokens(b)) if (ta.has(t)) return true;
  return false;
}

function vec(sentence: string): Map<string, number> {
  const v = new Map<string, number>();
  for (const w of sentence.toLowerCase().match(/[a-z']+/g) ?? []) if (w.length > 2 && !STOP.has(w)) v.set(w, (v.get(w) ?? 0) + 1);
  return v;
}

function cosine(a: Map<string, number>, b: Map<string, number>): number {
  let num = 0, na = 0, nb = 0;
  for (const [k, x] of a) { num += x * (b.get(k) ?? 0); na += x * x; }
  for (const x of b.values()) nb += x * x;
  return na === 0 || nb === 0 ? 0 : num / (Math.sqrt(na) * Math.sqrt(nb));
}

interface Sent { turn: number; camp: string; text: string; prev: string; v: Map<string, number> }

export interface RestatementPair { earlier: string; later: string; earlierCamp: string; laterCamp: string; cosine: number; attributed: boolean }

/** Sentence positions by content word (t/2436): a pair with cosine above 0 shares at least one word, so only sentences that share one are ever compared. */
function wordIndex(all: readonly Sent[]): Map<string, number[]> {
  const index = new Map<string, number[]>();
  all.forEach((s, i) => { for (const w of s.v.keys()) { const at = index.get(w); if (at) at.push(i); else index.set(w, [i]); } });
  return index;
}

/** The positions after `i` of the sentences that share a content word with sentence `s`, in ascending order (the order the full scan visited them). */
function laterSharing(s: Sent, i: number, index: ReadonlyMap<string, number[]>): number[] {
  const later = new Set<number>();
  for (const w of s.v.keys()) for (const j of index.get(w) ?? []) if (j > i) later.add(j);
  return [...later].sort((x, y) => x - y);
}

function counted(transcript: readonly RestatementEntry[], campKeys: readonly string[], refined: boolean): { sentences: number; found: RestatementPair[] } {
  const marker = attributionMarker(campKeys);
  const all: Sent[] = [];
  transcript.forEach((e, turn) => {
    if ((e.type !== 'statement' && e.type !== 'opening') || NON_CAMP.has(e.speaker) || !e.content || e.metadata?.difference_check === true) return;
    const ss = restatementSentences(e.content, refined);
    ss.forEach((text, k) => all.push({ turn, camp: e.speaker, text, prev: k > 0 ? ss[k - 1] : '', v: vec(text) }));
  });
  const found: RestatementPair[] = [];
  const index = wordIndex(all);
  for (let i = 0; i < all.length; i++) {
    for (const j of laterSharing(all[i], i, index)) {
      const a = all[i], b = all[j];
      if (a.camp === b.camp || b.turn <= a.turn) continue;
      const cos = cosine(a.v, b.v);
      if (cos < RESTATEMENT_COSINE) continue;
      if (refined && skippedByRefinement(a.text, b.text)) continue;
      found.push({ earlier: a.text, later: b.text, earlierCamp: a.camp, laterCamp: b.camp, cosine: cos, attributed: marker.test(`${b.prev} ${b.text}`) });
    }
  }
  return { sentences: all.length, found };
}

/**
 * The close cross-camp pairs and the rates of a transcript (statements and openings of camps only). The default is the PARITY measure (dup.py, 220842bf: 645 sentences, 35 pairs).
 * `refined` is Comp-Linguist's cheap improvement (p/183#283): no split after a citation abbreviation, and a pair is skipped when both sentences share a number, web address or case/statute
 * citation, or when exactly one carries a negation. It is still an INDICATOR ONLY (about half the flagged pairs were real restatement on CL's 24-pair read): never a gate.
 */
export function restatementMetrics(transcript: readonly RestatementEntry[], campKeys: readonly string[], opts: { refined?: boolean } = {}): RestatementMetrics {
  const { sentences, found } = counted(transcript, campKeys, opts.refined === true);
  const unattributed = found.filter(p => !p.attributed).length;
  const per100 = (n: number): number => (sentences === 0 ? 0 : (100 * n) / sentences);
  return { sentences, pairs: found.length, unattributedPairs: unattributed, cross_camp_restatement_rate: per100(found.length), unattributed_restatement_rate: per100(unattributed) };
}

/** The pairs behind a rate, for a human to read (the sample Comp-Linguist labels). */
export function restatementPairs(transcript: readonly RestatementEntry[], campKeys: readonly string[], opts: { refined?: boolean } = {}): RestatementPair[] {
  return counted(transcript, campKeys, opts.refined === true).found;
}
