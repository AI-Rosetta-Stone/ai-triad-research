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
 * `cleanReaderText` (TL ruling, t/1895): a SENTENCE about lists, phases, the argument map or where an entry came from is removed; a claim id (C9) is replaced
 * by camp wording from the argument map ("The Safetyist's claim attacks the Skeptic's claim."), so the sentence keeps its content; a disagreement id reads
 * "that dispute". A field is never blank: when every sentence is meta-text the original is kept. Every change is reported through `warn`.
 */

import { getGlobalRecorder } from '../flight-recorder/index.js';
import { POVER_INFO } from './types.js'; // not synthesisView: that module applies this cleaner at read time (t/1922), so importing it back would be a cycle
const campLabel = (id: string): string => (POVER_INFO as Record<string, { label?: string } | undefined>)[id]?.label ?? id;

/** A claim or disagreement id as the synthesis phases write them: C9, D3 (and the lower-case disagreement id d3). */
// A claim id may carry a letter for a sub-claim (C12b); a disagreement id does not.
// "dispute D2" is the displayed label this cleaner writes (t/1907): it is not an id, so a second pass leaves it alone.
const ID_TOKEN = /(?<!dispute )\b(?:C\d{1,4}[a-z]?|[Dd]\d{1,4})\b/;
const ID_TOKEN_GLOBAL = /(?<!dispute )\b(?:C\d{1,4}[a-z]?|[Dd]\d{1,4})\b/g;
/** A reference that is only ids in parentheses, "(C9)" or "(C9, C3)": a citation, dropped with its space (the sentence reads the same without it). */
const ID_ONLY_PARENTHETICAL = /\s*\(\s*C\d{1,4}[a-z]?(?:\s*(?:,|;|&|and)\s*C\d{1,4}[a-z]?)*\s*\)/g;
/** Text that ends in a possessive ("the skeptic's "): an id right after it is the claim itself, so it reads "claim", not "the Skeptic's claim". Any possessive word counts: the camp names are not spelled out here (t/2070, camp-literal baseline). */
const ENDS_IN_POSSESSIVE = /\b(?!(?:it|that|what|who|he|she|there|here|let|where|how|why|when)'s)\w+'s\s$/i;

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

/** The camp wording for a claim id (C9), or the displayed label (D2) of a disagreement id (D3, d3); undefined when the id is not known. */
export type CampOf = (claimId: string) => string | undefined;

/** The camp and the ordinal of a claim within its camp in this sentence (1 = the first claim of the camp, 2 = another, 3 = a further), or null for an unknown claim. */
type ClaimWording = { camp: string; n: number } | null;

/** A sub-claim (C12b) the map does not list takes the camp of its parent (C12). */
function campOfClaim(token: string, campOf?: CampOf): string | undefined {
  return campOf?.(token) ?? campOf?.(token.replace(/[a-z]$/, ''));
}

/** The text for one claim id given what stands around it: after a camp possessive, after "the" (no second article), before 's (no possessive on a possessive). */
function claimPhrase(w: ClaimWording, before: string, after: string): string {
  if (ENDS_IN_POSSESSIVE.test(before)) return 'claim';
  if (!w) return 'that claim';
  const possessiveNext = after.startsWith("'s");
  // an id used as a possessive determiner ("C21's stronger move") reads as the camp's own ("The Accelerationist's stronger move"): a claim is its camp's
  if (/\bthe\s$/i.test(before)) return w.n === 1 ? (possessiveNext ? w.camp : `${w.camp}'s claim`) : `${w.camp} claim`;
  if (w.n === 1) return possessiveNext ? `the ${w.camp}` : `the ${w.camp}'s claim`;
  return w.n === 2 ? `another ${w.camp} claim` : `a further ${w.camp} claim`;
}

/**
 * Replaces each claim id in one sentence with camp wording (TL ruling, t/1895): "C9 attacks C3." becomes "The Safetyist's claim attacks the
 * Skeptic's claim." A second claim of the same camp in the sentence reads "another Safetyist claim", a third "a further Safetyist claim"; an id the
 * argument map does not know reads "that claim"; a disagreement id (D3, d3) reads "that dispute". The same id keeps the same wording.
 */
/**
 * After a camp possessive the id is only an attachment to the next word ("the accelerationist's C9 body-count point"): drop it when that word is a NOUN, so the
 * phrase reads "the accelerationist's body-count point". When the next word is a verb ("the skeptic's C25 attacks C3") the id is the claim itself and the later
 * step writes "the skeptic's claim attacks ...". A word counts as a verb when it is an auxiliary or ends in "s" (cites, reframes, identifies, names, establishes).
 */
const VERBISH = /^(?:is|are|was|were|has|have|had|does|do|did|would|could|can|will|may|might|must|should|\w+s)$/i;
function dropIdBeforeNoun(sentence: string): string {
  return sentence.replace(/\b((?!(?:it|that|what|who|he|she|there|here|let|where|how|why|when)'s)\w+'s)\s+C\d{1,4}[a-z]?(\s+)([A-Za-z][A-Za-z-]*)/gi, (whole, poss: string, gap: string, next: string) => (VERBISH.test(next) ? whole : poss + gap + next));
}

function replaceIds(sentence: string, campOf?: CampOf): { text: string; replaced: boolean } {
  const wording = new Map<string, ClaimWording>();
  const perCamp = new Map<string, number>();
  const dropped = dropIdBeforeNoun(sentence.replace(ID_ONLY_PARENTHETICAL, ''));
  // a sentence that is nothing but a citation keeps it, reworded below, rather than becoming blank
  const noCitations = dropped.trim() === '' ? sentence : dropped;
  let replaced = noCitations !== sentence;
  const text = noCitations.replace(ID_TOKEN_GLOBAL, (token, offset: number, whole: string) => {
    replaced = true;
    if (token[0] !== 'C') { const label = campOf?.(token); return label ? `dispute ${label}` : 'that dispute'; }
    if (!wording.has(token)) {
      const camp = campOfClaim(token, campOf);
      const n = camp ? (perCamp.get(camp) ?? 0) + 1 : 0;
      if (camp) perCamp.set(camp, n);
      wording.set(token, camp ? { camp, n } : null);
    }
    return claimPhrase(wording.get(token) ?? null, whole.slice(Math.max(0, offset - 24), offset), whole.slice(offset + token.length, offset + token.length + 2));
  });
  return { text: replaced ? capitalise(text, sentence) : text, replaced };
}

/** A sentence that began with an id began with a capital: the replacement keeps that. */
function capitalise(text: string, original: string): string {
  return ID_TOKEN.test(original.slice(0, 6)) && /^[a-z]/.test(text) ? text[0].toUpperCase() + text.slice(1) : text;
}

/**
 * The text with every sentence that holds pipeline meta-text removed and every claim id replaced by camp wording. Never blank: when every sentence is
 * meta-text the original is kept (ids still replaced), with the WARN raised.
 */
export function cleanReaderText(text: string, campOf?: CampOf): CleanedText {
  const sentences = splitSentences(text);
  const reasons = new Set<string>();
  const kept: string[] = [];
  const all: string[] = [];
  for (const sentence of sentences) {
    const isMeta = META_PHRASES.some(p => p.test(sentence));
    const r = replaceIds(sentence, campOf);
    if (r.replaced) reasons.add('claim id');
    all.push(r.text);
    if (isMeta) { reasons.add('meta phrase'); continue; }
    kept.push(r.text);
  }
  if (reasons.size === 0) return { text, changed: false, reasons: [] };
  return { text: (kept.length > 0 ? kept : all).join(' '), changed: true, reasons: [...reasons] };
}

export type ReaderTextWarn = (context: string, problem: string, nextStep: string) => void;

/** Called with a field's text before and after it was cleaned, so a caller can carry the same change into text built from it (the stored markdown). */
export type ReaderTextChange = (before: string, after: string) => void;

/** Cleans `obj[key]` in place when it is a string; reports through `warn`. Returns true when it changed. */
function cleanField(obj: Record<string, unknown>, key: string, where: string, campOf: CampOf | undefined, warn?: ReaderTextWarn, onChange?: ReaderTextChange): boolean {
  const v = obj[key];
  if (typeof v !== 'string' || v === '') return false;
  const c = cleanReaderText(v, campOf);
  if (!c.changed) return false;
  obj[key] = c.text;
  onChange?.(v, c.text);
  warn?.('Synthesis reader text', `${where}.${key}: ${c.reasons.includes('meta phrase') ? 'removed meta-text' : ''}${c.reasons.length === 2 ? ' and ' : ''}${c.reasons.includes('claim id') ? 'replaced claim ids with camp wording' : ''}`, 'The cleaned text is kept');
  return true;
}

const asRecords = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

/** Claim id → camp label from the argument map (claimant), for the wording that replaces an id. */
function campLookup(argumentMap: unknown, areasOfDisagreement?: unknown): CampOf {
  const byId = new Map<string, string>();
  for (const c of asRecords(argumentMap)) if (typeof c.claim_id === 'string' && typeof c.claimant === 'string') byId.set(c.claim_id, campLabel(c.claimant));
  // t/1907: a disagreement id reads as the label the tiles show (D{n}, the 1-based position among the disagreements that have a point, as
  // synthesisView.buildDisputes numbers them), so "dispute D2" names the row the reader sees; an id that matches no row reads "that dispute".
  const disputeLabels = new Map<string, string>();
  asRecords(areasOfDisagreement).filter(d => typeof d.point === 'string' && d.point.trim() !== '').forEach((d, i) => {
    if (typeof d.id === 'string' && d.id.trim() !== '') disputeLabels.set(d.id.toLowerCase(), `D${i + 1}`);
  });
  return id => (id[0] === 'C' ? byId.get(id) : disputeLabels.get(id.toLowerCase()));
}

/**
 * Cleans every reader-facing text field of a synthesis in place and returns how many fields changed. Structural fields that legitimately
 * hold ids (claim_ids, disagreement_id, prevails, argument_map, supported_by) are never touched.
 */
export function sanitizeSynthesisReaderText(data: Record<string, unknown>, warn?: ReaderTextWarn, onChange?: ReaderTextChange): number {
  return sanitizeWithLookup(data, campLookup(data.argument_map, data.areas_of_disagreement), warn, onChange);
}

function sanitizeWithLookup(data: Record<string, unknown>, campOf: CampOf, warn?: ReaderTextWarn, onChange?: ReaderTextChange): number {
  let n = 0;
  const tr = data.topic_resolution;
  if (tr && typeof tr === 'object') for (const k of ['restated_question', 'where_it_landed', 'what_would_resolve_it']) n += cleanField(tr as Record<string, unknown>, k, 'topic_resolution', campOf, warn, onChange) ? 1 : 0;
  asRecords(data.preferences).forEach((p, i) => { for (const k of ['conflict', 'rationale', 'what_would_change_this']) n += cleanField(p, k, `preferences[${i}]`, campOf, warn, onChange) ? 1 : 0; });
  asRecords(data.policy_implications).forEach((p, i) => {
    for (const k of ['disagreement', 'implication', 'what_would_change_this']) n += cleanField(p, k, `policy_implications[${i}]`, campOf, warn, onChange) ? 1 : 0;
    asRecords(p.positions).forEach((pos, j) => { n += cleanField(pos, 'stance', `policy_implications[${i}].positions[${j}]`, campOf, warn, onChange) ? 1 : 0; });
  });
  asRecords(data.areas_of_agreement).forEach((a, i) => { for (const k of ['point', 'original_disagreement']) n += cleanField(a, k, `areas_of_agreement[${i}]`, campOf, warn, onChange) ? 1 : 0; });
  asRecords(data.areas_of_disagreement).forEach((d, i) => { n += cleanField(d, 'point', `areas_of_disagreement[${i}]`, campOf, warn, onChange) ? 1 : 0; });
  return n;
}

/** The older flat synthesis shape the file exports still read (summary, plain lists, unresolved questions). */
export interface LegacySynthesis {
  areas_of_agreement?: unknown[];
  areas_of_disagreement?: unknown[];
  unresolved_questions?: string[];
  summary?: string;
}

/**
 * A cleaned COPY of a legacy-shape synthesis for the file exports (t/1926): the same reader-text rules as the read-time view (claim ids become
 * wording, pipeline meta-text is dropped), applied to the summary, the list strings, the unresolved questions and the `point` of list objects.
 * The stored object is never changed. There is no argument map in this shape, so a claim id reads "that claim". One WARN when it changed anything.
 */
export function cleanLegacySynthesis<T extends LegacySynthesis>(synthesis: T): T {
  const copy = structuredClone(synthesis);
  const clean = (v: unknown): unknown => (typeof v === 'string' ? cleanReaderText(v).text : v);
  if (typeof copy.summary === 'string') copy.summary = cleanReaderText(copy.summary).text;
  for (const key of ['areas_of_agreement', 'areas_of_disagreement', 'unresolved_questions'] as const) {
    const list = copy[key];
    if (Array.isArray(list)) (copy as Record<string, unknown>)[key] = list.map(clean);
  }
  // t/2083: an exported file shows no D1/D2 rows for a label to point at, so a disagreement id reads "that dispute" here (no lookup at all).
  sanitizeWithLookup(copy as Record<string, unknown>, () => undefined);
  if (JSON.stringify(copy) !== JSON.stringify(synthesis)) {
    getGlobalRecorder()?.record({ type: 'system.error', component: 'debate-engine', level: 'warn', message: 'Synthesis export: cleaned claim ids or pipeline meta-text from the stored synthesis at export time; the stored synthesis is unchanged' });
  }
  return copy;
}
