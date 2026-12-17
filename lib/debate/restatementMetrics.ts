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

import { POVER_INFO } from './types.js';

export const RESTATEMENT_COSINE = 0.6;
const MIN_SENTENCE_WORDS = 6;
const NON_CAMP = new Set(['user', 'system', 'moderator']);
const STOP = new Set('the a an of to and in is are be that this it as for on with by or not but at from we they their our can will would should if than then so any all one two more most also has have had been was were which who what when where into over out up no do does'.split(' '));
/** CL's marker regex: a camp name, or 'already', 'as <few words> said/noted/argued', 'agree'. */
const CAMP_NAMES = Object.keys(POVER_INFO).filter(id => id !== 'user').join('|');
const ATTRIBUTION = new RegExp(`(${CAMP_NAMES})|\\b(already|as .{0,30} (said|noted|argued)|agree)`, 'i');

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

/** Sentences of at least 6 words, with markdown links reduced to their text. */
export function restatementSentences(content: string): string[] {
  const plain = content.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  return plain.split(/(?<=[.!?])\s+/).map(s => s.trim()).filter(s => s.split(/\s+/).filter(Boolean).length >= MIN_SENTENCE_WORDS);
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

/** The close cross-camp pairs and the rates of a transcript (statements and openings of camps only). */
export function restatementMetrics(transcript: readonly RestatementEntry[]): RestatementMetrics {
  const all: Sent[] = [];
  transcript.forEach((e, turn) => {
    if ((e.type !== 'statement' && e.type !== 'opening') || NON_CAMP.has(e.speaker) || !e.content || e.metadata?.difference_check === true) return;
    const ss = restatementSentences(e.content);
    ss.forEach((text, k) => all.push({ turn, camp: e.speaker, text, prev: k > 0 ? ss[k - 1] : '', v: vec(text) }));
  });
  let pairs = 0, unattributed = 0;
  for (let i = 0; i < all.length; i++) {
    for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j];
      if (a.camp === b.camp || b.turn <= a.turn || cosine(a.v, b.v) < RESTATEMENT_COSINE) continue;
      pairs++;
      if (!ATTRIBUTION.test(`${b.prev} ${b.text}`)) unattributed++;
    }
  }
  const per100 = (n: number): number => (all.length === 0 ? 0 : (100 * n) / all.length);
  return { sentences: all.length, pairs, unattributedPairs: unattributed, cross_camp_restatement_rate: per100(pairs), unattributed_restatement_rate: per100(unattributed) };
}
