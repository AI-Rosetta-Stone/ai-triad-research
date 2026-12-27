// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The reflection instructions setting and the idea history a setting may show (t/3552). The 'scoped'
 * wording that gave this file its name failed its trial and was removed (t/3590); the path stays because
 * the app imports from it. A debate saved with a 'scoped' run still opens: the app keeps that value.
 */

/** `classic` is the only wording in the library. */
export type ReflectionInstructions = 'classic';

/** Earlier wordings and the record of an item, shown under its description. */
export interface ReflectionNodeHistory {
  /** Newest first: each is a wording the item had until `date`. */
  earlier_wordings?: { date: string; debate_title?: string; description: string }[];
  record?: { used: number; challenged: number };
}

export function renderNodeHistory(n: ReflectionNodeHistory): string {
  const wordings = n.earlier_wordings?.slice(0, 2) ?? [];
  const earlier = wordings.length === 0 ? '' : `\n  EARLIER WORDINGS (newest first):${wordings.map(w =>
    `\n    replaced ${w.date}${w.debate_title ? `, after a debate on "${w.debate_title}"` : ''}: ${w.description}`).join('')}`;
  // 'used' and 'challenged', never 'held': the older records cannot say an item held (t/3550).
  const record = n.record && n.record.used > 0
    ? `\n  RECORD ACROSS DEBATES: used in ${n.record.used} debates, challenged in ${n.record.challenged}.`
    : '';
  return earlier + record;
}
