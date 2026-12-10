// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804 (t/1801 item 2; docs/ux/debate-round2-breadcrumb-outline.md §1): a meaningful label of at most `max` characters (the ellipsis counts) for the
// title crumb of a debate, chat, op-ed or inquiry. Deterministic, no AI call. The full title is returned beside it for the tooltip and the accessible name.
// Rules, the first that applies wins: clean; fits; a web address; a defined acronym (with a jurisdiction prefix); strip lead-ins; cut at a word boundary.

export interface ShortLabel {
  /** At most `max` characters: the text of the crumb. */
  short: string;
  /** The title as given (trimmed): the tooltip and the accessible name. */
  full: string;
}

export const DEFAULT_SHORT_LABEL_MAX = 20;
const ELLIPSIS = '…';

const JURISDICTIONS: ReadonlyArray<[RegExp, string]> = [
  [/^(?:the )?united states\b|^US\b/i, 'US'],
  [/^(?:the )?european union\b|^EU\b/i, 'EU'],
  [/^(?:the )?united kingdom\b|^UK\b/i, 'UK'],
  [/^(?:the )?united nations\b|^UN\b/i, 'UN'],
];
const ACRONYM = /\(([A-Z0-9&-]{3,10})\)/;
const LEAD_INS = new Set(['the', 'a', 'an', 'should', 'would', 'could', 'can', 'will', 'is', 'are', 'do', 'does', 'whether', 'how', 'why', 'what', 'which', 'when', 'if', 'in', 'under', 'that', 'resolved']);
const TRAILING_STOPS = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'and', 'or', 'be', 'is', 'are', 'as', 'by', 'with']);

/** Rule 1: trim, strip quote marks, markdown marks and a trailing full stop, collapse whitespace. */
function clean(title: string): string {
  return title
    .trim()
    .replace(/^[\s"'“”‘’*_`#>]+|[\s"'“”‘’*_`]+$/g, '')
    .replace(/\.$/, '')
    .replace(/\s+/g, ' ');
}

/** Rule 3: no spaces and a `.` or `/`: the host without `www.`. */
function hostOf(text: string): string | null {
  if (/\s/.test(text) || !/[./]/.test(text)) return null;
  return text.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '').split(/[/?#]/)[0] || null;
}

/** Rule 4: the first parenthesised acronym, with a jurisdiction code in front when the title begins with one and the label still fits. */
function acronymLabel(text: string, max: number): string | null {
  const m = ACRONYM.exec(text);
  if (!m || m.index === 0) return null; // it has to follow a phrase
  const acronym = m[1];
  const jurisdiction = JURISDICTIONS.find(([re]) => re.test(text))?.[1];
  const prefixed = jurisdiction ? `${jurisdiction}: ${acronym}` : null;
  return prefixed && prefixed.length <= max ? prefixed : acronym;
}

/** Rule 5: remove lead-in words from the start, repeatedly. */
function stripLeadIns(text: string): string {
  const words = text.split(' ');
  let i = 0;
  while (i < words.length - 1 && LEAD_INS.has(words[i].toLowerCase())) i++;
  return words.slice(i).join(' ');
}

/** Rule 6: at most max - 1 characters at a word boundary, trailing stop words and punctuation dropped, then the ellipsis. */
function cutAtWord(text: string, max: number): string {
  const room = max - ELLIPSIS.length;
  const words = text.split(' ');
  const kept: string[] = [];
  let length = 0;
  for (const word of words) {
    const next = length + (kept.length ? 1 : 0) + word.length;
    if (next > room) break;
    kept.push(word);
    length = next;
  }
  if (kept.length === 0) return text.slice(0, room) + ELLIPSIS; // the first word alone is too long: cut it
  while (kept.length > 1 && TRAILING_STOPS.has(kept[kept.length - 1].toLowerCase())) kept.pop();
  return kept.join(' ').replace(/[\s,;:–—-]+$/, '') + ELLIPSIS;
}

const capitalise = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function shortLabel(title: string, max: number = DEFAULT_SHORT_LABEL_MAX, fallback = 'Debate'): ShortLabel {
  const full = title.trim();
  const text = clean(title);
  if (text.length === 0) return { short: fallback, full };
  if (text.length <= max) return { short: text, full };

  const host = hostOf(text);
  if (host) return { short: host.length <= max ? host : cutAtWord(host, max), full };

  const acronym = acronymLabel(text, max);
  if (acronym) return { short: acronym, full };

  const stripped = stripLeadIns(text);
  const label = stripped.length <= max ? stripped : cutAtWord(stripped, max);
  return { short: capitalise(label) || fallback, full };
}
