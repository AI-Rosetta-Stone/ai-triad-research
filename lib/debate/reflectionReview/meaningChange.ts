// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3924 (PI D-359, D-360): would a suggested edit turn an idea into a different one, under which other things hang?
// The warning only asks; the person decides.

import { cosineSimilarity } from '../../embeddings/similarity.js';

/**
 * Old and new description less alike than this (all-MiniLM-L6-v2 cosine, the description only, Encompasses and Excludes
 * lines included) reads as a different idea. Derived on 68 edits, one reader, not blind (t/3918#2); not tried on others.
 */
export const MEANING_CHANGE_SIMILARITY = 0.65;

export type MeaningRule = 'grouping' | 'title' | 'distance';

/** What hangs under an idea and may not fit new wording. */
export interface AttachedCounts { children: number; sources: number; links: number }

export interface MeaningCheck {
  /** Why it warns; empty when it doesn't. */
  rules: MeaningRule[];
  /** Null when nothing needed comparing, or the comparison could not run. */
  similarity: number | null;
  attached: AttachedCounts;
  /** The descriptions could not be compared. */
  unchecked: boolean;
}

interface Wording { label: string; description: string }

/** Capitals, spaces and punctuation are not a change of title. */
const bare = (title: string): string => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** The rules that need no comparison. */
function wordRules(old: Wording, titleChanged: boolean, attached: AttachedCounts): MeaningRule[] {
  const rules: MeaningRule[] = [];
  if (old.description.trimStart().startsWith('A thematic pillar')) rules.push('grouping');
  if (titleChanged && attached.children > 0) rules.push('title');
  return rules;
}

/** Null when the model did not give two vectors to compare. */
async function compare(a: string, b: string, embed: (texts: string[]) => Promise<number[][]>): Promise<number | null> {
  const [x, y] = await embed([a, b]);
  return x?.length && x.length === y?.length ? cosineSimilarity(x, y) : null;
}

export async function checkMeaningChange(
  old: Wording, next: Wording, attached: AttachedCounts,
  embed: (texts: string[]) => Promise<number[][]>, onEmbedError: (err: unknown) => void,
): Promise<MeaningCheck> {
  const none: MeaningCheck = { rules: [], similarity: null, attached, unchecked: false };
  const titleChanged = bare(old.label) !== bare(next.label);
  const described = old.description !== next.description;
  const nothingToBreak = attached.children + attached.sources + attached.links === 0;
  if (nothingToBreak || (!titleChanged && !described)) return none;

  const rules = wordRules(old, titleChanged, attached);
  if (!described) return { ...none, rules };
  let similarity: number | null = null;
  try {
    similarity = await compare(old.description, next.description, embed);
    if (similarity === null) onEmbedError(new Error('the local model did not return two vectors of one length'));
  } catch (err) {
    onEmbedError(err);
  }
  if (similarity === null) return { ...none, rules, unchecked: true };
  if (similarity < MEANING_CHANGE_SIMILARITY) rules.push('distance');
  return { ...none, rules, similarity };
}
