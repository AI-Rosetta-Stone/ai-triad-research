// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804 (t/1801 item 2): a meaningful debate name of at most `max` characters for the breadcrumb. Deterministic, no AI call; the full title is returned
// alongside for the tooltip and the accessible name. Rule order (TL's, for Design to confirm in t/1802):
//   1. the title already fits (quotes stripped): use it;
//   2. a parenthesised acronym the title defines (`(NAIICP)`), with the subject's initialism in front when it fits ('US: NAIICP'), else the acronym alone;
//   3. otherwise the title without its leading quote, article and question lead-in ('Under what ... conditions could a'), cut at a word boundary with an ellipsis.
// The ellipsis counts toward `max`. Never longer than `max`.

export interface ShortTitle {
  /** At most `max` characters; the label to show. */
  short: string;
  /** The title as given (trimmed): for the tooltip and the accessible name. */
  full: string;
}

export const DEFAULT_SHORT_TITLE_MAX = 20;

const ELLIPSIS = '…';
/** Subjects that read better as initialisms in front of an acronym ('The United States Congress ...' -> 'US'). */
const SUBJECT_INITIALISMS: ReadonlyArray<[RegExp, string]> = [
  [/\bUnited States\b/, 'US'],
  [/\bUnited Kingdom\b/, 'UK'],
  [/\bEuropean Union\b/, 'EU'],
  [/\bUnited Nations\b/, 'UN'],
];
const ACRONYM = /\(([A-Z][A-Z0-9]{1,9})s?\)/;
const LEAD_INS: ReadonlyArray<RegExp> = [
  /^under what (?:[\w-]+ )?(?:conditions|circumstances) (?:could|should|would|can|might|will) (?:a |an |the )?/i,
  /^(?:should|could|would|can|will|does|do|is|are|how|why|what|whether) (?:the |a |an )?/i,
  /^(?:the|a|an) /i,
];

const stripQuotes = (s: string) => s.replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '');

/** Drops leading lead-ins until none applies ('How should the ...' -> '...'); never empties the title. */
function stripLeadIns(title: string): string {
  let out = title;
  for (let changed = true; changed;) {
    changed = false;
    for (const re of LEAD_INS) {
      const next = out.replace(re, '');
      if (next.length > 0 && next !== out) { out = next; changed = true; break; }
    }
  }
  return out;
}

/** A URL in a title says little as a string: keep its host ('Discuss: https://www.nytimes.com/2026/...' -> 'Discuss: nytimes.com'). */
const URL_IN_TITLE = /https?:\/\/(?:www\.)?([^\s/?#]+)[^\s]*/g;

function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = max - ELLIPSIS.length;
  const cut = text.slice(0, room + 1); // one extra char to see whether the cut lands on a word boundary
  const boundary = /\s/.test(cut[room] ?? '') ? room : cut.lastIndexOf(' ', room);
  const kept = (boundary > 0 ? cut.slice(0, boundary) : text.slice(0, room)).replace(/[\s,;:–—-]+$/, '');
  return kept + ELLIPSIS;
}

export function shortTitle(title: string, max: number = DEFAULT_SHORT_TITLE_MAX): ShortTitle {
  const full = title.trim();
  const bare = stripQuotes(full).replace(URL_IN_TITLE, '$1').replace(/\s+/g, ' ');
  if (bare.length <= max) return { short: bare, full };

  const acronym = ACRONYM.exec(bare)?.[1];
  if (acronym && acronym.length <= max) {
    const subject = SUBJECT_INITIALISMS.find(([re]) => re.test(bare.slice(0, bare.indexOf('(')) ))?.[1];
    const withSubject = subject ? `${subject}: ${acronym}` : null;
    return { short: withSubject && withSubject.length <= max ? withSubject : acronym, full };
  }

  const stripped = stripQuotes(stripLeadIns(bare));
  const capitalised = stripped.charAt(0).toUpperCase() + stripped.slice(1);
  return { short: cutAtWord(capitalised, max), full };
}
