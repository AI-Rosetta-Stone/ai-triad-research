// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Reader-facing synthesis text never carries pipeline meta-text or internal ids (t/1895, with the t/1757 wording rules).
 *
 * The bug: Phase 1 came back cut off with no disagreements, Phase 3 was handed an empty list, built disputes from the argument map and
 * wrote its own fallback story into the reader field: "C9 attacks C3. The disagreement list was empty, so this entry comes from the argument
 * map." That text is stored in `metadata.synthesis`, shown in the tiles and the "What is disputed" rows, exported in the Brief, and
 * projected to community debates. So it is cleaned where it is made, once, whatever the prompt does.
 *
 * `cleanReaderText` removes every SENTENCE that holds a claim id (C9, D3) or a phrase about lists, phases, the argument map or where an entry
 * came from. A sentence is the unit because "C9 attacks C3." means nothing to a reader without its ids. If nothing is left, the first
 * sentence with its ids removed is kept, so a field is never blank. Every change is reported through `warn`.
 */

/** A claim or disagreement id as the synthesis phases write them: C9, D3 (and the lower-case disagreement id d3). */
const ID_TOKEN = /\b(?:[CD]|d)\d{1,4}\b/;
const ID_TOKEN_GLOBAL = /\b(?:[CD]|d)\d{1,4}\b/g;

/** Phrases that tell the reader how the pipeline built the entry. */
const META_PHRASES: readonly RegExp[] = [
  /\b(?:disagreement|dispute|agreement|crux|cruxes|preference)s?\s+(?:list|array)\b/i,
  /\b(?:list|array)\s+(?:was|is|were|are)\s+(?:empty|blank|missing)\b/i,
  /\bargument[- ]map\b/i,
  /\b(?:this|the)\s+(?:entry|item|row)\s+(?:comes|came|is|was|has been)\s+(?:from|built|derived|generated|taken)\b/i,
  /\b(?:comes|came|derived|built|generated|taken)\s+from\s+(?:an?|the)\s+(?:attack|rebuttal|edge|node|argument|map)\b/i,
  /\bphase\s*[123]\b/i,
  /\b(?:no|zero|empty)\s+disagreements?\s+(?:were|was)\s+(?:found|returned|extracted|listed)\b/i,
  /\bas\s+an?\s+(?:ai|language model)\b/i,
];

/** Sentence ends: a stop, then space and a capital letter, digit or quote; not after an initial or a common abbreviation. */
function splitSentences(text: string): string[] {
  const parts: string[] = [];
  const re = /([.!?]["')\]]*)\s+(?=[A-Z0-9"'(])/g;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const end = m.index + m[1].length;
    const before = text.slice(start, m.index + 1);
    if (/(?:\b[A-Z]\.){1,}$/.test(before) || /\b(?:Mr|Mrs|Ms|Dr|Prof|vs|St|No|Inc|Ltd|etc|e\.g|i\.e)\.$/.test(before)) continue;
    parts.push(text.slice(start, end));
    start = end + (m[0].length - m[1].length);
  }
  const rest = text.slice(start);
  if (rest.trim() !== '') parts.push(rest);
  return parts.map(p => p.trim()).filter(Boolean);
}

export interface CleanedText {
  text: string;
  changed: boolean;
  /** What fired, for the WARN: 'claim id', 'meta phrase'. */
  reasons: string[];
}

function reasonsOf(sentence: string): string[] {
  const reasons: string[] = [];
  if (ID_TOKEN.test(sentence)) reasons.push('claim id');
  if (META_PHRASES.some(p => p.test(sentence))) reasons.push('meta phrase');
  return reasons;
}

/** The text with every sentence that holds an id or a meta phrase removed; never blank (see the module note). */
export function cleanReaderText(text: string): CleanedText {
  const sentences = splitSentences(text);
  const reasons = new Set<string>();
  const kept: string[] = [];
  for (const s of sentences) {
    const r = reasonsOf(s);
    if (r.length === 0) { kept.push(s); continue; }
    r.forEach(x => reasons.add(x));
  }
  if (reasons.size === 0) return { text, changed: false, reasons: [] };
  if (kept.length > 0) return { text: kept.join(' '), changed: true, reasons: [...reasons] };
  // Nothing clean is left: keep the first sentence with its ids taken out, so the field is never blank.
  const first = (sentences[0] ?? text).replace(ID_TOKEN_GLOBAL, '').replace(/\s{2,}/g, ' ').replace(/\s+([.,;:!?])/g, '$1').trim();
  return { text: first || text.replace(ID_TOKEN_GLOBAL, '').trim(), changed: true, reasons: [...reasons] };
}

export type ReaderTextWarn = (context: string, problem: string, nextStep: string) => void;

/** Cleans `obj[key]` in place when it is a string; reports through `warn`. Returns true when it changed. */
function cleanField(obj: Record<string, unknown>, key: string, where: string, warn?: ReaderTextWarn): boolean {
  const v = obj[key];
  if (typeof v !== 'string' || v === '') return false;
  const c = cleanReaderText(v);
  if (!c.changed) return false;
  obj[key] = c.text;
  warn?.('Synthesis reader text', `${where}.${key}: removed ${c.reasons.join(' and ')} (the text named internal ids or how the entry was built)`, 'The cleaned text is kept');
  return true;
}

const asRecords = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

/**
 * Cleans every reader-facing text field of a synthesis in place and returns how many fields changed. Structural fields that legitimately
 * hold ids (claim_ids, disagreement_id, prevails, argument_map, supported_by) are never touched.
 */
export function sanitizeSynthesisReaderText(data: Record<string, unknown>, warn?: ReaderTextWarn): number {
  let n = 0;
  const tr = data.topic_resolution;
  if (tr && typeof tr === 'object') for (const k of ['restated_question', 'where_it_landed', 'what_would_resolve_it']) n += cleanField(tr as Record<string, unknown>, k, 'topic_resolution', warn) ? 1 : 0;
  asRecords(data.preferences).forEach((p, i) => { for (const k of ['conflict', 'rationale', 'what_would_change_this']) n += cleanField(p, k, `preferences[${i}]`, warn) ? 1 : 0; });
  asRecords(data.policy_implications).forEach((p, i) => {
    for (const k of ['disagreement', 'implication', 'what_would_change_this']) n += cleanField(p, k, `policy_implications[${i}]`, warn) ? 1 : 0;
    asRecords(p.positions).forEach((pos, j) => { n += cleanField(pos, 'stance', `policy_implications[${i}].positions[${j}]`, warn) ? 1 : 0; });
  });
  asRecords(data.areas_of_agreement).forEach((a, i) => { for (const k of ['point', 'original_disagreement']) n += cleanField(a, k, `areas_of_agreement[${i}]`, warn) ? 1 : 0; });
  asRecords(data.areas_of_disagreement).forEach((d, i) => { n += cleanField(d, 'point', `areas_of_disagreement[${i}]`, warn) ? 1 : 0; });
  return n;
}
