// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/2611 (human go 2026-12-18; Comp-Linguist's plan, Design's spec): which sentences of a debate statement carry its claims.
 * A pure function over the saved `my_claims` and the statement text. No model call, no write.
 *
 * The matching rules are Comp-Linguist's prototype (research/comp-linguist/analyses/t2611/proto.py; accuracy read 38 of 40, fuzzy 23 of 25), on which the
 * same read is repeated for this function:
 *  0. A claim of fewer than MIN_CLAIM_CHARS normalised characters is not matched.
 *  1. EXACT: the normalised claim (curly quotes straightened, white space collapsed, lower case) is a substring of a normalised sentence; the first such sentence.
 *  2. FUZZY: otherwise the best sentence by the share of the claim's distinct words (letters and digits) it contains, if that share is at least FUZZY_MIN_OVERLAP
 *     and leads the second best by at least FUZZY_MIN_LEAD (a single sentence needs only the share).
 *  3. Otherwise the claim is unmapped (listed, never an error).
 *
 * The sentence splitter breaks after `.`, `!` or `?` (and closing quotes or brackets) plus white space when the next character is a capital letter, a quote,
 * a bracket or the start of a link or URL. It does not split inside a URL or a markdown link `[text](url)`, nor after an abbreviation (`e.g.`, `i.e.`, `U.S.`, `Sec.`,
 * `No.`, `vs.`, `Dr.`, `Mr.`, `Ms.`, `Inc.`, `et al.`) or a single capital initial. One difference from the prototype, on purpose: its abbreviation look-behinds sit
 * where they can never match, so a capital after `U.S.` or `Dr.` split there; here they hold, which is what the prototype says it does. No blank-line or bullet rule,
 * as in the prototype.
 */

/** A claim of fewer normalised characters than this is not matched (prototype: len < 20). */
export const MIN_CLAIM_CHARS = 20;
/** The least share of a claim's distinct words a sentence must contain for a fuzzy match. */
export const FUZZY_MIN_OVERLAP = 0.7;
/** The best sentence must lead the second best by at least this much. */
export const FUZZY_MIN_LEAD = 0.1;

export interface ClaimMatch { claimIndex: number; sentenceIndex: number; kind: 'exact' | 'fuzzy'; score: number }

export interface ClaimSentencesResult {
  /** The indexes (into {@link splitSentences}'s result), ascending and distinct, of the sentences that carry at least one claim. */
  sentenceIndex: number[];
  matches: ClaimMatch[];
  /** The indexes of the claims that matched no sentence (too short, or no sentence was a clear match). */
  unmapped: number[];
}

export interface Sentence { text: string; start: number; end: number }

/** Forms after which a full stop does not end a sentence, as written (without the final dot): No. is one, 
o. at the end of a quoted answer is not. */
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'vs', 'Sec', 'No', 'Dr', 'Mr', 'Ms', 'Inc', 'al']);

const LINK_OR_URL = /\[[^\]]*\]\([^)]*\)|https?:\/\/\S+/g;

/** The ranges of the statement that a sentence break must not fall inside of: markdown links and web addresses. */
function protectedRanges(text: string): Array<[number, number]> {
  return [...text.matchAll(LINK_OR_URL)].map(m => [m.index!, m.index! + m[0].length] as [number, number]);
}

const insideRange = (ranges: Array<[number, number]>, at: number): boolean => ranges.some(([a, b]) => at >= a && at < b);
const startsRange = (ranges: Array<[number, number]>, at: number): boolean => ranges.some(([a]) => a === at);

/** The run of letters and dots that ends just before the full stop at `dot` (`e.g`, `U.S`, `Sec`). */
function wordBefore(text: string, dot: number): string {
  let i = dot;
  while (i > 0 && /[A-Za-z.]/.test(text[i - 1])) i--;
  return text.slice(i, dot);
}

function endsAbbreviation(text: string, dot: number): boolean {
  const word = wordBefore(text, dot);
  if (word === '') return false;
  if (ABBREVIATIONS.has(word)) return true;
  if (/^(?:[A-Za-z]\.)+[A-Za-z]$/.test(word)) return true; // a dotted acronym: U.S
  return /^[A-Z]$/.test(word); // an initial: "J. Smith"
}

/** The sentences of `text`, in order, with their offsets (see the header for the rule). */
export function splitSentences(text: string): Sentence[] {
  const guarded = protectedRanges(text);
  const starts = [0];
  for (const m of text.matchAll(/[.!?]["')\]\u201d\u2019]*\s+/g)) {
    const terminatorAt = m.index!;
    if (insideRange(guarded, terminatorAt)) continue;
    const next = m.index! + m[0].length;
    if (next >= text.length) continue;
    if (!/[A-Z"'[\u201c\u2018]/.test(text[next]) && !startsRange(guarded, next)) continue;
    if (text[terminatorAt] === '.' && endsAbbreviation(text, terminatorAt)) continue;
    starts.push(next);
  }
  const out: Sentence[] = [];
  starts.forEach((start, i) => {
    const raw = text.slice(start, i + 1 < starts.length ? starts[i + 1] : text.length);
    const trimmed = raw.trim();
    if (trimmed === '') return;
    const lead = raw.length - raw.trimStart().length;
    out.push({ text: trimmed, start: start + lead, end: start + lead + trimmed.length });
  });
  return out;
}

/** Straight quotes, single spaces, lower case: the form two texts are compared in (as in the prototype). */
export function normaliseForMatch(s: string): string {
  return s.replace(/[\u201c\u201d]/g, '"').replace(/[\u2018\u2019]/g, "'").replace(/\s+/g, ' ').trim().toLowerCase();
}

const wordSet = (s: string): Set<string> => new Set(s.match(/[\p{L}\p{N}_]+/gu) ?? []);

/** Which sentences of `statement` carry which of `claims` (strings, or the saved `{ claim }` objects). */
export function claimSentences(statement: string, claims: ReadonlyArray<string | { claim: string }>): ClaimSentencesResult {
  const sentences = splitSentences(statement ?? '');
  const norm = sentences.map(s => normaliseForMatch(s.text));
  const sentenceWords = norm.map(wordSet);

  const matches: ClaimMatch[] = [];
  const unmapped: number[] = [];
  claims.forEach((c, claimIndex) => {
    const raw = typeof c === 'string' ? c : c?.claim;
    const claim = normaliseForMatch(typeof raw === 'string' ? raw : '');
    if (claim.length < MIN_CLAIM_CHARS || sentences.length === 0) { unmapped.push(claimIndex); return; }
    const exact = norm.findIndex(s => s.includes(claim));
    if (exact >= 0) { matches.push({ claimIndex, sentenceIndex: exact, kind: 'exact', score: 1 }); return; }
    const words = wordSet(claim);
    if (words.size === 0) { unmapped.push(claimIndex); return; }
    const scored = sentenceWords.map((set, index) => ({ index, share: [...words].filter(w => set.has(w)).length / words.size })).sort((a, b) => b.share - a.share || a.index - b.index);
    const [best, second] = scored;
    if (best.share >= FUZZY_MIN_OVERLAP && (second === undefined || best.share - second.share >= FUZZY_MIN_LEAD)) {
      matches.push({ claimIndex, sentenceIndex: best.index, kind: 'fuzzy', score: Math.round(best.share * 100) / 100 });
    } else {
      unmapped.push(claimIndex);
    }
  });
  return { sentenceIndex: [...new Set(matches.map(m => m.sentenceIndex))].sort((a, b) => a - b), matches, unmapped };
}
