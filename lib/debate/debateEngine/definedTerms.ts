// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2344 (define each term once per debate): find the terms earlier statements already defined, by a narrow
// rule with no model call (Comp-Linguist p/183#256), and list them for the next draft prompt.

import type { DebateEngineInternals } from './internals.js';
import { POVER_INFO, type TranscriptEntry } from '../types.js';

/** Most terms listed in the prompt; most recently defined first. */
export const DEFINED_TERMS_LIMIT = 10;
/** Words of a definition shown in the list. */
export const DEFINITION_WORDS_SHOWN = 12;
const MIN_DEFINITION_WORDS = 3;
const MAX_TERM_WORDS = 4;
/** A subject longer than this before 'means' is a claim ('Allowing labs to self-certify means ...'), not a defined term. */
const MAX_SUBJECT_WORDS = 6;
/** Two definitions of one term count as the same sense at or above this word overlap. */
const SAME_SENSE_OVERLAP = 0.5;

export interface FoundDefinition {
  /** Normalised (lower case) term. */
  term: string;
  /** The term as written, for display. */
  display: string;
  speaker: string;
  /** Index of the transcript entry. */
  entryIndex: number;
  /** First DEFINITION_WORDS_SHOWN words of the definition. */
  definition: string;
}

/** A term holding any of these is a pronoun phrase ('none of this', 'it also'), not a defined name. */
const NOT_A_TERM = new Set(['this', 'that', 'these', 'those', 'it', 'they', 'them', 'which', 'what', 'who', 'there', 'here', 'he', 'she', 'we', 'i', 'you', 'none', 'nothing', 'everything', 'either', 'neither', 'whichever', 'whatever', 'another', 'all', 'both', 'each', 'some', 'any', 'also', 'just', 'only', 'doing', 'allowing', 'having']);
/** An unquoted 'X means' subject holding one of these is a clause, not a name ('neural weights in court', 'if explainability'). */
const CLAUSE_WORDS = new Set(['in', 'on', 'of', 'for', 'to', 'with', 'at', 'from', 'into', 'if', 'then', 'than', 'but', 'or', 'and', 'not', 'no', 'can', 'will', 'would', 'should', 'could', 'may', 'might', 'must', 'currently', 'lack', 'is', 'are', 'was', 'were', 'be', 'does', 'do']);
/** 'X means that ...' and 'X means nothing if ...' state consequences, not meanings. */
/** A body that states a consequence ('slower deployment means millions of patients suffer longer') is a claim, not a definition (Comp-Linguist p/183#258). */
const CONSEQUENCE_MARKER = /\b(?:suffer\w*|lead(?:s|ing)?\s+to|led\s+to|result(?:s|ed|ing)?\s+in|caus(?:e|es|ed|ing)|increas(?:e|es|ed|ing)|decreas(?:e|es|ed|ing))\b/i;
const NOT_A_DEFINITION_START = new Set(['and', 'that','nothing', 'little', 'more', 'less', 'no', 'not', 'if', 'we', 'it', 'there', 'they']);
const LEADING_FILLER = new Set(['the', 'a', 'an', 'term', 'word', 'phrase', 'by', 'what', 'so', 'and', 'but', 'then', 'where', 'here', 'in', 'this', 'debate', 'context']);

const QUOTES = /["“”'‘’`*_]/g;
const SENTENCE_SPLIT = /(?<=[.!?])\s+/;
// 'by X I mean Y'
const BY_I_MEAN = /\bby\s+["“'‘]?([^"”'’,.;:]{2,40}?)["”'’]?,?\s+(?:I|we)\s+mean\s+(.+)/i;
// 'I use X to mean Y'
const USE_TO_MEAN = /\b(?:I|we)\s+use\s+["“'‘]?([^"”'’,.;:]{2,40}?)["”'’]?\s+to\s+mean\s+(.+)/i;
// 'X means Y', 'X refers to Y', 'X is defined as Y'
const SUBJECT_VERB = /^(.{2,80}?)\s+(?:means|refers\s+to|is\s+defined\s+as)\s+(.+)$/i;
// 'Y, what I call X'
const WHAT_I_CALL = /^(.+?)[\s,;:–—-]+what\s+(?:I|we)\s+call\s+["“'‘]?([^"”'’,.;:]{2,40}?)["”'’]?\s*(?:[,.;:]|$)/i;

const words = (s: string): string[] => s.split(/\s+/).filter(Boolean);
const cleanTerm = (s: string): string => s.replace(QUOTES, '').replace(/\s+/g, ' ').trim();

/** A plain noun phrase: no clause words, no digits, comma or bracket, and not opening with a gerund ('demanding safety checks'). */
function isNounPhrase(ws: string[]): boolean {
  if (ws.some(w => CLAUSE_WORDS.has(w.toLowerCase()) || /[\d,()]/.test(w))) return false;
  // A lone participle ('automated means ...') is an adjective in a claim, not a name.
  return ws.length === 1 ? !/ed$/i.test(ws[0]) : !/ing$/i.test(ws[0]);
}

/** The defined term of the text before 'means': its last quoted phrase, or its last few words without filler. */
function termOfSubject(subject: string): string | null {
  const quoted = /["“'‘]([^"”'’]{2,40})["”'’]\s*$/.exec(subject);
  if (quoted) return cleanTerm(quoted[1]);
  const ws = words(cleanTerm(subject));
  if (ws.length === 0 || ws.length > MAX_SUBJECT_WORDS) return null;
  let tail = ws.slice(-MAX_TERM_WORDS);
  while (tail.length > 1 && LEADING_FILLER.has(tail[0].toLowerCase())) tail = tail.slice(1);
  return isNounPhrase(tail) ? tail.join(' ') : null;
}

function acceptable(term: string | null, definition: string): term is string {
  if (!term) return false;
  const ws = words(term);
  if (ws.length === 0 || ws.length > MAX_TERM_WORDS) return false;
  if (ws.some(w => NOT_A_TERM.has(w.toLowerCase()))) return false;
  const first = (words(definition)[0] ?? '').toLowerCase().replace(/[^a-z]/g, '');
  return words(definition).length >= MIN_DEFINITION_WORDS && !NOT_A_DEFINITION_START.has(first) && !CONSEQUENCE_MARKER.test(definition);
}

function shortDefinition(definition: string): string {
  const ws = words(definition.replace(/^(?:to\s+)/i, '').replace(QUOTES, ''));
  const shown = ws.slice(0, DEFINITION_WORDS_SHOWN).join(' ').replace(/[.,;:\s]+$/, '');
  // A cut definition ends in '...' so the model does not take it for the whole (Comp-Linguist p/183#258).
  return ws.length > DEFINITION_WORDS_SHOWN ? `${shown}...` : shown;
}

function matchSentence(sentence: string): { term: string | null; definition: string } | null {
  const by = BY_I_MEAN.exec(sentence) ?? USE_TO_MEAN.exec(sentence);
  if (by) return { term: cleanTerm(by[1]), definition: by[2] };
  const called = WHAT_I_CALL.exec(sentence);
  if (called) return { term: cleanTerm(called[2]), definition: words(called[1]).slice(-DEFINITION_WORDS_SHOWN).join(' ') };
  const sv = SUBJECT_VERB.exec(sentence);
  if (sv) return { term: termOfSubject(sv[1]), definition: sv[2] };
  return null;
}

/** Definitions the statements give, by the narrow patterns only: 'by X I mean', 'X means', 'X refers to', 'X is defined as', 'what I call X', 'I use X to mean'. */
export function extractDefinitions(entries: readonly Pick<TranscriptEntry, 'speaker' | 'type' | 'content'>[]): FoundDefinition[] {
  const found: FoundDefinition[] = [];
  entries.forEach((entry, entryIndex) => {
    if ((entry.type !== 'statement' && entry.type !== 'opening') || entry.speaker === 'system' || entry.speaker === 'user') return;
    for (const sentence of entry.content.split(SENTENCE_SPLIT)) {
      const hit = matchSentence(sentence.trim());
      if (!hit || !acceptable(hit.term, hit.definition)) continue;
      found.push({ term: hit.term.toLowerCase(), display: hit.term, speaker: entry.speaker, entryIndex, definition: shortDefinition(hit.definition) });
    }
  });
  return found;
}

const contentWords = (s: string): Set<string> => new Set(words(s.toLowerCase().replace(/[^a-z0-9\s-]/g, '')).filter(w => w.length > 3));

function sameSense(a: string, b: string): boolean {
  const wa = contentWords(a);
  const wb = contentWords(b);
  if (wa.size === 0 || wb.size === 0) return a.toLowerCase() === b.toLowerCase();
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared++;
  return shared / Math.min(wa.size, wb.size) >= SAME_SENSE_OVERLAP;
}

export interface DefinedTerm {
  display: string;
  /** One entry per distinct sense: who first gave it and the shortened definition. A disputed term has more than one. */
  senses: { speaker: string; definition: string }[];
  /** The latest transcript index at which any camp defined it (the list is most recent first). */
  lastEntryIndex: number;
}

/** One record per term: the first definer's sense, plus a further sense for each camp that defined it differently. */
export function groupDefinedTerms(found: readonly FoundDefinition[]): DefinedTerm[] {
  const byTerm = new Map<string, DefinedTerm>();
  for (const d of found) {
    const existing = byTerm.get(d.term);
    if (!existing) {
      byTerm.set(d.term, { display: d.display, senses: [{ speaker: d.speaker, definition: d.definition }], lastEntryIndex: d.entryIndex });
      continue;
    }
    existing.lastEntryIndex = Math.max(existing.lastEntryIndex, d.entryIndex);
    const known = existing.senses.find(s => s.speaker === d.speaker || sameSense(s.definition, d.definition));
    if (!known) existing.senses.push({ speaker: d.speaker, definition: d.definition });
  }
  return [...byTerm.values()].sort((a, b) => b.lastEntryIndex - a.lastEntryIndex);
}

const campLabel = (speaker: string): string => {
  const info = (POVER_INFO as Record<string, { label: string } | undefined>)[speaker];
  return info ? info.label : speaker;
};

/** The prompt block, or '' when no term was defined. Pure: the same terms give the same text. */
export function formatDefinedTerms(terms: readonly DefinedTerm[]): string {
  const shown = terms.slice(0, DEFINED_TERMS_LIMIT);
  if (shown.length === 0) return '';
  const lines = shown.map(t => {
    if (t.senses.length === 1) return `- ${t.display}: defined by ${campLabel(t.senses[0].speaker)} as "${t.senses[0].definition}"`;
    const senses = t.senses.map(s => `by ${campLabel(s.speaker)} as "${s.definition}"`).join('; ');
    return `- ${t.display}: defined ${senses}. The camps differ on this term: restate a definition only to say which sense you mean.`;
  });
  return `\n\n=== TERMS ALREADY DEFINED IN THIS DEBATE ===\n${lines.join('\n')}\nDo not define these terms again. A reader may see only your statement, so use the term once in a form that makes sense without the glossary entry (a short noun phrase is fine); do not repeat the definition.\n`;
}

/** Off unless `engine.config.defineOnce` is set. Reads the transcript so far; nothing is stored. */
export function getDefinedTermsContext(engine: DebateEngineInternals): string {
  if (!engine.config.defineOnce) return '';
  return formatDefinedTerms(groupDefinedTerms(extractDefinitions(engine.session.transcript)));
}
