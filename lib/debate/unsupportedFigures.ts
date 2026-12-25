// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Figures a turn states that nothing it was given states (t/3394). Pure text work, no AI call. This is the one definition of a figure:
 * a percentage, a money amount, or a count, written in digits or in words.
 *
 * Not figures: years, dates, ordinals, list numbers, the numbers of named articles and standards, powers ("10^26"), numbers inside names
 * and ids (CO2, GPT-4, acc-beliefs-002), and bare
 * counts up to ten. A figure whose sentence reads as a proposed limit or a what-if is kept and labelled (figureLabels.ts). Not seen: vague amounts ("thousands of riders"), fractions ("two thirds"), multiples ("doubled"), and a count from
 * 1800 to 2199 written without a comma ("2000 jobs" reads as a year).
 */

import { labelSentence, type FigureLabel } from './figureLabels.js';

export type FigureKind = 'percent' | 'money' | 'count';

export interface Figure {
  /** As written. */
  text: string;
  kind: FigureKind;
  value: number;
  /** For money: '$', '£' or '€'. */
  currency?: string;
  /** The sentence it stands in. */
  sentence: string;
  /** Set where the sentence reads as a proposal or a what-if rather than a statement of fact; `cue` is the word that said so. */
  label?: FigureLabel;
  cue?: string;
}

export interface FigureCheck {
  /** How many figures the turn states. */
  found: number;
  unsupported: Pick<Figure, 'text' | 'kind' | 'sentence' | 'label' | 'cue'>[];
}

const SMALL: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13,
  fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES: Record<string, number> = { thousand: 1e3, million: 1e6, billion: 1e9, trillion: 1e12, k: 1e3, m: 1e6, mn: 1e6, b: 1e9, bn: 1e9, tn: 1e12 };
const CURRENCIES: Record<string, string> = { $: '$', 'us$': '$', usd: '$', dollar: '$', dollars: '$', cent: '$', cents: '$', '£': '£', gbp: '£', pound: '£', pounds: '£', '€': '€', eur: '€', euro: '€', euros: '€' };

const START_WORD = Object.keys(SMALL).join('|');
const ANY_WORD = `${START_WORD}|hundred|thousand|million|billion|trillion`;
const WORDS = String.raw`(?:half\s+a|an?)\s+(?:hundred\s+thousand|million|billion|trillion)|(?:${START_WORD})(?:(?:[\s-]+|(?<=hundred|thousand|million|billion|trillion)\s+and\s+)(?:${ANY_WORD}))*`;   // "ten and twenty" is two
const DIGITS = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;

/** currency before, the number, a scale, a unit joined to it, then what it counts. */
const FIGURE = new RegExp(
  String.raw`(?<before>(?:US\$|[$£€])\s?|\b(?:USD|GBP|EUR)\s)?` +
  String.raw`(?:(?<![A-Za-z\d_]|[A-Za-z_]-|\d[.,])(?<digits>${DIGITS})|\b(?<words>${WORDS})\b)` +
  String.raw`(?<scale>[\s-]?(?:thousand|million|billion|trillion)\b|\s?(?:bn|tn|mn)\b|[kKmMbB](?![A-Za-z]))?` +
  String.raw`(?<joined>\s?(?:TWh|GWh|MWh|kWh|GW|MW|kW|km|kg|mph)\b)?` +
  String.raw`(?<unit>\s?%|[\s-]?(?:percent|per\s+cent|percentage[\s-]points?)\b|\s(?:US\s)?(?:dollars?|euros?|pounds?|cents?)\b)?`,
  'gi',
);

const ORDINAL_TAIL = /^[\s-](?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth)\b/i;
const MONTH = 'January|February|March|April|May|June|July|August|September|October|November|December';
/** What a law, article or standard is called before its number. */
const NAMED = 'Sections?|Titles?|Articles?|Chapters?|Rounds?|Rules?|Propositions?|Phase|Level|Tier|Step|No\\.|Directives?|Annex|Recital|Bill|ISO|IEC|IEEE|NIST|FIPS|AB|SB|HR|Fortune|Boeing';
/** Ordinary words too, so names only with a capital: "In part 30 hospitals closed" and "an act 40 lawmakers backed" state counts. */
const NAMED_WITH_CAPITAL = 'Parts?|PARTS?|Orders?|ORDERS?|Act|ACT';
/** Earlier numbers of the same list: "Articles 14 and 15". */
const LISTED = String.raw`\s(?:\d+(?:,\s*|\s+and\s+|,\s*and\s+))*$`;
const AFTER_LABEL = new RegExp(String.raw`(?:\b(?:${NAMED}|(?:Regulations|CFR)\s+parts?)${LISTED}|(?:\b(?:${MONTH})\s|\[|#)$)`, 'i');
const AFTER_CAPITAL_LABEL = new RegExp(String.raw`\b(?:${NAMED_WITH_CAPITAL})${LISTED}`);
/** A name or a power that the number is part of: "737 MAX", "14 CFR", "10^26", "10 to the 26th". */
const BEFORE_LABEL = /^(?:\s(?:MAX\b|CFR\b|U\.?S\.?C\b|Code of )|\^|\sto the\s+(?:power\b|\d+(?:st|nd|rd|th)\b))/;

function wordsValue(words: string): number {
  let total = 0, current = 0, share = 1;
  for (const word of words.toLowerCase().split(/[\s-]+/)) {
    if (word === 'half') share = 0.5;
    else if (word === 'a' || word === 'an') current = 1;
    else if (word === 'hundred') current *= 100;
    else if (word in SCALES) {
      // "one million two hundred thousand": a smaller scale leaves the millions already counted alone.
      const scale = SCALES[word];
      total = total >= scale ? total + current * scale : (total + current) * scale;
      current = 0;
    }
    else current += SMALL[word] ?? 0;
  }
  return (total + current) * share;
}

/** A number in words, its closing "thousand" or "million" kept apart so that a range can share it ("thirty to forty thousand"). */
function spelled(words: string): { number: number; scale: number } {
  const tail = /[\s-]+(thousand|million|billion|trillion)$/i.exec(words);
  const head = tail ? words.slice(0, tail.index) : words;
  // Not where the number already holds a scale: in "one million two hundred thousand" the last word is not the whole number's.
  return tail && !/thousand|million|billion|trillion/i.test(head) ? { number: wordsValue(head), scale: SCALES[tail[1].toLowerCase()] } : { number: wordsValue(words), scale: 1 };
}

interface Match {
  index: number;
  end: number;
  text: string;
  value: number;
  kind: FigureKind;
  currency?: string;
  /** A count that carries a scale or a unit: kept however small. */
  measured: boolean;
  /** The number as written, and what its scale word multiplies it by: for a scale that a range shares. */
  number: number;
  multiplier: number;
}

/** What a scale word, and "cents", multiply a number by. A lone "m" is metres unless the amount is money. */
function multiplierOf(scale: string | undefined, currencyWord: string | undefined, after: string | undefined): number {
  const word = scale?.replace(/[\s-]/g, '').toLowerCase();
  const scaled = word && (word !== 'm' || currencyWord) ? SCALES[word] : 1;
  return scaled * (after === 'cent' || after === 'cents' ? 0.01 : 1);
}

/** What the units around a number make of it, and what they multiply it by. */
function unitsOf({ before, scale, unit }: Record<string, string | undefined>): { kind: FigureKind; currency?: string; multiplier: number } {
  const unitWord = unit?.trim().replace(/^-/, '').toLowerCase();
  const percent = !!unitWord && /%|percent|per\s+cent|percentage/.test(unitWord);
  const after = percent ? undefined : unitWord?.split(/\s+/).at(-1);
  const currencyWord = before?.trim().toLowerCase() ?? (after && after in CURRENCIES ? after : undefined);
  const multiplier = multiplierOf(scale, currencyWord, after);
  if (percent) return { kind: 'percent', multiplier };
  return currencyWord ? { kind: 'money', currency: CURRENCIES[currencyWord], multiplier } : { kind: 'count', multiplier };
}

function readMatch(text: string, m: RegExpExecArray): Match | null {
  const { digits, words, joined } = m.groups!;
  const end = m.index + m[0].length;
  // A letter straight after means the number is part of something else: "21st", "3D", "2030s".
  if (/^[A-Za-z]/.test(text.slice(end)) && /\d$/.test(m[0])) return null;
  if (words && ORDINAL_TAIL.test(text.slice(end))) return null;   // "twenty-first"
  const units = unitsOf(m.groups!);
  const { kind, currency } = units;
  const { number, scale } = digits ? { number: Number(digits.replace(/,/g, '')), scale: 1 } : spelled(words!);
  const multiplier = units.multiplier * scale;
  return {
    index: m.index, end, text: m[0].trim(), value: Number((number * multiplier).toPrecision(12)), kind,
    ...(currency ? { currency } : {}),
    measured: multiplier > 1 || !!joined,
    number, multiplier,
  };
}

const isYearOrIsoDatePart = (m: Match, before: string): boolean =>
  (/^\d{4}$/.test(m.text) && m.value >= 1800 && m.value <= 2199) || (/^\d{2}$/.test(m.text) && /\d{4}-(\d{2}-)?$/.test(before));   // 2025-01-15

/** A year in words ("nineteen eighty-four", "two thousand ten"): two thousand on its own, or "twenty five", is a count. */
const SPOKEN_YEAR = /^(?:(?:eighteen|nineteen|twenty)[\s-](?:ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b|two thousand(?:\s+and)?[\s-](?!hundred|and\b))/i;

const isPartOfAName = (before: string, after: string): boolean =>
  AFTER_LABEL.test(before) || AFTER_CAPITAL_LABEL.test(before) || BEFORE_LABEL.test(after);

/** A year, a date, a list or section number, or a time of day:a number that states no quantity. */
function namesRatherThanCounts(text: string, m: Match): boolean {
  if (text[m.end] === '^' || /\^\{?$/.test(text.slice(0, m.index))) return true;   // "10^26", "10^{26}"
  if (m.kind !== 'count' || m.measured) return false;
  const before = text.slice(0, m.index), after = text.slice(m.end);
  if (isYearOrIsoDatePart(m, before)) return true;
  if (SPOKEN_YEAR.test(m.text) || (m.value === 50 && /^\s+(?:US\s+)?states\b/i.test(after))) return true;   // "all fifty states" counts nothing new
  if (isPartOfAName(before, after) ||new RegExp(String.raw`^\s(?:${MONTH})\b`).test(after)) return true;
  if (/(^|\n)\s*$/.test(before) && /^[.)]\s/.test(after)) return true;
  return /^[/:]\d/.test(after) || /\d[/:]$/.test(before);
}

/** The two ends of a range share a unit written once. `between` is the word or dash that joins them. */
function shareUnit(a: Match, b: Match, between: string): void {
  // An end with its own scale is not the low end of a percentage: "1.5 million and 20 percent".
  if (a.kind === 'count' && b.kind !== 'count' && !(b.kind === 'percent' && a.measured)) Object.assign(a, { kind: b.kind, currency: b.currency });
  // "$2 to 3 billion", but not "$15 and 2 million drivers".
  else if (a.kind === 'money' && b.kind === 'count' && b.multiplier > 1 && !/and/.test(between)) Object.assign(b, { kind: a.kind, currency: a.currency });
}

/** And a scale: "2 and 3 billion". Only where the first end is the smaller number as written: "500,000 to 2 million" keeps its own. */
function shareScale(a: Match, b: Match): void {
  if (a.kind !== b.kind || a.multiplier !== 1 || b.multiplier < 1e3 || a.number > b.number) return;
  Object.assign(a, { multiplier: b.multiplier, measured: true, value: Number((a.number * b.multiplier).toPrecision(12)) });
}

/**
 * "30 to 40 percent", "2 and 3 billion dollars". A year, date or label number beside a range word is not an end of a range
 * ("from $9 in 2025 to $15").
 */
function shareRangeUnits(text: string, matches: Match[]): void {
  for (let i = matches.length - 2; i >= 0; i--) {
    const [a, b] = [matches[i], matches[i + 1]];
    const between = text.slice(a.end, b.index);
    if (!/^\s*(?:-|–|—|to|and)\s*$/.test(between) || namesRatherThanCounts(text, a)) continue;
    shareUnit(a, b, between);
    shareScale(a, b);
  }
}

function sentenceAt(text: string, index: number): string {
  const starts = [...text.slice(0, index).matchAll(/[.!?]["')\]]*\s+|\n+/g)];
  const last = starts.at(-1);
  const start = last ? last.index + last[0].length : 0;
  const rest = text.slice(index).search(/[.!?](?=["')\]]*(\s|$))|\n/);
  return text.slice(start, rest < 0 ? text.length : index + rest + 1).trim();
}

export function findFigures(text: string): Figure[] {
  const matches: Match[] = [];
  FIGURE.lastIndex = 0;
  for (let m = FIGURE.exec(text); m; m = FIGURE.exec(text)) {
    const read = readMatch(text, m);
    if (read) matches.push(read);
  }
  shareRangeUnits(text, matches);
  return matches
    .filter(m => !namesRatherThanCounts(text, m) && !(m.kind === 'count' && !m.measured && m.value <= 10))
    .map(m => {
      const sentence = sentenceAt(text, m.index);
      return { text: m.text, kind: m.kind, value: m.value, ...(m.currency ? { currency: m.currency } : {}), sentence, ...labelSentence(sentence) };
    });
}

const keyOf = (f: Figure): string => `${f.kind}:${f.currency ?? ''}:${f.value}`;

/** The figures of `turn` that none of the `given` texts state with the same value and kind. */
export function checkFigures(turn: string, given: readonly string[]): FigureCheck {
  const stated = given.flatMap(findFigures);
  const supported = new Set(stated.map(keyOf));
  // A count may be given with its unit and repeated without it, so any figure of the same value supports one.
  const values = new Set(stated.map(f => f.value));
  const figures = findFigures(turn);
  return {
    found: figures.length,
    unsupported: figures
      .filter(f => !(f.kind === 'count' ? values.has(f.value) : supported.has(keyOf(f))))
      .map(({ value: _value, currency: _currency, ...rest }) => rest),
  };
}
