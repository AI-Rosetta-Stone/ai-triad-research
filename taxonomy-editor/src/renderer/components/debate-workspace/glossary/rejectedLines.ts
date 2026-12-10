// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1783 (Design docs/ux/glossary-also-add-rejected-warning.md): the wording of the 'Also add' rejected-name warning, kept out of the component.
import type { RejectedMatch } from '../../../../../../lib/linkTargets/rejectedMatches';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** 'YYYY-MM-DD' as '9 Dec 2026'; null when it is not a date. */
export function rejectedDay(iso: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  const month = MONTHS[Number(m[2]) - 1];
  return month ? `${Number(m[3])} ${month} ${m[1]}` : null;
}

/** 'Rejected 9 Dec 2026: a bare surname.' (a missing day reads 'Rejected (date not recorded):', a missing reason 'No reason was recorded.'). */
export function rejectedLine(m: RejectedMatch): string {
  const day = rejectedDay(m.rejectedAt);
  const head = day ? `Rejected ${day}:` : 'Rejected (date not recorded):';
  const reason = m.reason.trim();
  if (!reason) return `${head} No reason was recorded.`;
  return `${head} ${/[.!?]$/.test(reason) ? reason : `${reason}.`}`;
}

/** 'Matched your term "HP-7" (an alias of Protocol 7).' for an alias hit; 'Matched your term "smith".' when the term is spelled differently from the name; null when it is the name. */
export function matchedLine(m: RejectedMatch): string | null {
  const term = `Matched your term “${m.surface}”`;
  if (m.matched !== m.name) return `${term} (an alias of ${m.name}).`;
  return m.surface !== m.name ? `${term}.` : null;
}

export const heading = (n: number): string => (n === 1 ? 'A rejected entity has this name' : `${n} rejected entities match this name`);
