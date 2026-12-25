// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * Figures a turn states that nothing it was given states (t/3394). Pure text work, no AI call. This is the one definition of a figure:
 * a percentage, a money amount, or a count, written in digits or in words.
 *
 * Not figures: years, dates, ordinals, list and section numbers, numbers inside names and ids (CO2, GPT-4, acc-beliefs-002), and bare
 * counts up to ten. Not seen: vague amounts ("thousands of riders"), fractions ("two thirds"), multiples ("doubled"), and a count from
 * 1800 to 2199 written without a comma ("2000 jobs" reads as a year).
 */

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
}

export interface FigureCheck {
  /** How many figures the turn states. */
  found: number;
  unsupported: { text: string; kind: FigureKind; sentence: string }[];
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
const WORDS = String.raw`(?:${START_WORD})(?:(?:[\s-]+|(?<=hundred|thousand|million|billion|trillion)\s+and\s+)(?:${ANY_WORD}))*`;   // "ten and twenty" is two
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
const AFTER_LABEL = new RegExp(String.raw`(?:\b(?:Section|Title|Article|Chapter|Round|Rule|Proposition|Phase|Level|Tier|Step|No\.)\s|\b(?:${MONTH})\s|\[|#)$`, 'i');

function wordsValue(words: string): number {
  let total = 0, current = 0;
  for (const word of words.toLowerCase().split(/[\s-]+/)) {
    if (word === 'hundred') current *= 100;
    else if (word in SCALES) { total += current * SCALES[word]; current = 0; }
    else current += SMALL[word] ?? 0;
  }
  return total + current;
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
  const { kind, currency, multiplier } = unitsOf(m.groups!);
  const number = digits ? Number(digits.replace(/,/g, '')) : wordsValue(words!);
  return {
    index: m.index, end, text: m[0].trim(), value: Number((number * multiplier).toPrecision(12)), kind,
    ...(currency ? { currency } : {}),
    measured: multiplier > 1 || !!joined,
    number, multiplier,
  };
}

/** A year, a date, a list or section number, or a time of day: a number that states no quantity. */
function namesRatherThanCounts(text: string, m: Match): boolean {
  if (m.kind !== 'count' || m.measured) return false;
  const before = text.slice(0, m.index), after = text.slice(m.end);
  if (/^\d{4}$/.test(m.text) && m.value >= 1800 && m.value <= 2199) return true;
  if (/^\d{2}$/.test(m.text) && /\d{4}-(\d{2}-)?$/.test(before)) return true;   // 2025-01-15
  if (AFTER_LABEL.test(before) || new RegExp(String.raw`^\s(?:${MONTH})\b`).test(after)) return true;
  if (/(^|\n)\s*$/.test(before) && /^[.)]\s/.test(after)) return true;
  return /^[/:]\d/.test(after) || /\d[/:]$/.test(before);
}

/**
 * "30 to 40 percent", "2 and 3 billion dollars": the two ends of a range share the unit and the scale written once. A year, date or label
 * number beside a range word is not an end of it ("from $9 in 2025 to $15").
 */
function shareRangeUnits(text: string, matches: Match[]): void {
  for (let i = matches.length - 2; i >= 0; i--) {
    const [a, b] = [matches[i], matches[i + 1]];
    if (!/^\s*(?:-|–|—|to|and)\s*$/.test(text.slice(a.end, b.index)) || namesRatherThanCounts(text, a)) continue;
    if (a.kind === 'count' && b.kind !== 'count') Object.assign(a, { kind: b.kind, currency: b.currency });
    else if (a.kind === 'money' && b.kind === 'count' && b.multiplier > 1) Object.assign(b, { kind: a.kind, currency: a.currency });
    // Only where the first end is the smaller number as written: "500,000 to 2 million" keeps its own.
    if (a.multiplier === 1 && b.multiplier >= 1e3 && a.number <= b.number) Object.assign(a, { multiplier: b.multiplier, measured: true, value: Number((a.number * b.multiplier).toPrecision(12)) });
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
    .map(m => ({ text: m.text, kind: m.kind, value: m.value, ...(m.currency ? { currency: m.currency } : {}), sentence: sentenceAt(text, m.index) }));
}

const keyOf = (f: Figure): string => `${f.kind}:${f.currency ?? ''}:${f.value}`;

/** The figures of `turn` that none of the `given` texts state with the same value and kind. */
export function checkFigures(turn: string, given: readonly string[]): FigureCheck {
  const supported = new Set(given.flatMap(text => findFigures(text).map(keyOf)));
  const figures = findFigures(turn);
  return {
    found: figures.length,
    unsupported: figures.filter(f => !supported.has(keyOf(f))).map(({ text, kind, sentence }) => ({ text, kind, sentence })),
  };
}
