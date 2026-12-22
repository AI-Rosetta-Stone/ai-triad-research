// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * The neutral wording of a topic with no copy of its own (t/2758; Design's table, docs/ux/topic-copy-sort.md section 3, with Comp-Linguist's starters t/2765#3).
 * Built only from the topic's name, its summary (the manifest `issue` when the pack gives none) and its camps (count, labels, order). Where a sentence would need an
 * invented subject the block is LEFT OUT: the page never invents a question, a quotation or a claim about the subject, and never carries AI-topic text.
 *
 * Rules of the wording: the count is a number word only for two to five camps (the schema's range, but a build must not depend on it) and digits outside it;
 * sentence case; no 'yet' or 'coming soon'; a camp list is `A and B` for two and `A, B and C` for three or more.
 *
 * BROWSER-SAFE and PURE.
 */

const WORDS = ['', '', 'two', 'three', 'four', 'five'] as const;

/** The count as a number word for two to five, as digits otherwise; `capital` capitalises the first letter (the first word of a sentence). */
export function numberWord(n: number, opts: { capital?: boolean } = {}): string {
  const w = Number.isInteger(n) && n >= 2 && n <= 5 ? WORDS[n] : String(n);
  return opts.capital ? w.charAt(0).toUpperCase() + w.slice(1) : w;
}

/** 'both' for two, 'all three' to 'all five', 'all 7' outside the number-word range. */
export function allOf(n: number): string {
  return n === 2 ? 'both' : `all ${numberWord(n)}`;
}

/** `A`, `A and B`, `A, B and C`. */
export function listOf(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

export interface NeutralInput { name: string; summary: string; campLabels: readonly string[] }
export interface NeutralStep { title: string; text: string }
export interface NeutralCopy {
  heroTitle: string;
  heroBody: string;
  steps: NeutralStep[];
  askLine: string;
  /** Generic prompts that name the topic: a starter is sent to a model as the person's first message. */
  starters: string[];
  debateTitle: string;
  debateBody: string;
  opedStarter: string;
  opedPlaceholder: string;
  helpTopic: string;
  llmsTopicLine: string;
  llmsCampsLine: string;
}

export function neutralCopy(i: NeutralInput): NeutralCopy {
  const n = i.campLabels.length;
  const list = listOf(i.campLabels);
  return {
    heroTitle: i.name,
    heroBody: i.summary,
    steps: [
      { title: 'Ask', text: `Pick a question about ${i.name}.` },
      { title: 'Compare', text: `${numberWord(n, { capital: true })} perspectives answer it: ${list}.` },
      { title: 'Explore', text: 'See where they agree, where they differ, and why.' },
    ],
    askLine: `Ask anything about ${i.name}`,
    starters: [
      `Where do the perspectives on ${i.name} disagree most?`,
      `What would change each perspective's mind about ${i.name}?`,
      `What do ${allOf(n)} perspectives on ${i.name} accept?`,
    ],
    debateTitle: `Argue it out across ${numberWord(n)} perspectives`,
    debateBody: `Debates use ${n === 2 ? 'both' : `all ${numberWord(n)}`} perspectives by default.`,
    opedStarter: `Write about a claim in ${i.name} that the perspectives dispute.`,
    opedPlaceholder: `e.g. a claim in ${i.name} you want to argue`,
    helpTopic: i.summary,
    llmsTopicLine: `${i.name}: ${i.summary}`,
    llmsCampsLine: `Perspectives: ${list}`,
  };
}
