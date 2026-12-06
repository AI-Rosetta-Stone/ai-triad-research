// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Containment phrase matcher (resolver v2, t/1401; TL t/1408 conditions, CL t/1401#4).
 *
 * Specified from what the dictionary says a characteristic phrase IS (dictionary/README.md: "Phrases that signal this
 * sense in context"), not from any validation result: a phrase signals a sense when the phrase itself occurs in the
 * context. So a phrase matches when its words occur CONTIGUOUSLY in the context, word for word, lowercased, at word
 * boundaries, where a word and its plain inflection (a plural, -ing or -ed form) count as the same word. This replaces
 * the v1 rule (token-sort ratio of a short phrase against the whole sentence), which scores a phrase inside a long
 * context low by construction. v1 stays selectable.
 *
 * A sense is settled by phrase when EXACTLY ONE sense has a matching phrase. Two senses with matches, or none, go on to
 * the next stage.
 */

const WORD = /[\p{L}\p{N}]+/gu;

/** Lowercased words of a text; a hyphen or any other non-letter, non-digit character separates words. */
export function words(text: string): string[] {
  return (text.normalize('NFC').toLowerCase().match(WORD) ?? []);
}

/**
 * A deliberately light, deterministic stem: it folds a plural or an -ing/-ed form onto its base, and nothing else.
 * It does not try to be linguistics (no irregular forms, no derivational suffixes): two words are 'the same word' only
 * when this folds them to the same string.
 */
export function stem(word: string): string {
  const w = word;
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 5 && w.endsWith('ing')) return w.slice(0, -3);
  if (w.length > 4 && w.endsWith('ed')) return w.slice(0, -2);
  if (w.length > 4 && w.endsWith('es')) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

const stems = (text: string): string[] => words(text).map(stem);

/** True when the phrase's words occur contiguously, in order, in the context (inflection-tolerant). */
export function containsPhrase(phrase: string, context: string): boolean {
  const p = stems(phrase);
  if (p.length === 0) return false;
  const c = stems(context);
  for (let i = 0; i + p.length <= c.length; i++) {
    let k = 0;
    while (k < p.length && c[i + k] === p[k]) k++;
    if (k === p.length) return true;
  }
  return false;
}

/** The phrases of a sense that the context contains, in dictionary order. */
export function matchingPhrases(phrases: readonly string[], context: string): string[] {
  return phrases.filter((ph) => containsPhrase(ph, context));
}

export interface ContainmentVerdict {
  /** The one sense with a matching phrase, or null (no sense, or more than one). */
  sense: string | null;
  /** Matching-phrase count per sense (every candidate appears). */
  matches: Record<string, string[]>;
}

/** Settle by containment: exactly one sense with a matching phrase. */
export function resolveByContainment(candidates: readonly { canonical_form: string; characteristic_phrases: readonly string[] }[], context: string): ContainmentVerdict {
  const matches: Record<string, string[]> = {};
  for (const c of candidates) matches[c.canonical_form] = matchingPhrases(c.characteristic_phrases, context);
  const hit = Object.entries(matches).filter(([, m]) => m.length > 0);
  return { sense: hit.length === 1 ? hit[0][0] : null, matches };
}
