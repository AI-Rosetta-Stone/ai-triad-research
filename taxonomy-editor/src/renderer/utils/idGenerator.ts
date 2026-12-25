// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { validatePovNodeIdIn } from '@lib/debate/validateNodeId';
import type { TopicContext } from '@lib/topic/browser';
import type { Category } from '../types/taxonomy';

// t/3320: what the save bar says when an idea can't be made or changed. The detail stays in the recorder.
export const IDEA_NOT_ADDED = 'That idea couldn\u2019t be added.';
export const IDEA_NOT_MOVED = 'That idea couldn\u2019t be moved.';
export const IDEA_NOT_CHANGED = 'That change couldn\u2019t be made to this idea.';

const CATEGORY_SLUG: Record<Category, string> = {
  'Desires': 'desires',
  'Beliefs': 'beliefs',
  'Intentions': 'intentions',
};

function zeroPad(n: number, width: number = 3): string {
  return String(n).padStart(width, '0');
}

function maxSequence(ids: string[], prefix: string): number {
  let max = 0;
  for (const id of ids) {
    if (id.startsWith(prefix)) {
      const suffix = id.slice(prefix.length);
      const num = parseInt(suffix, 10);
      if (!isNaN(num) && num > max) {
        max = num;
      }
    }
  }
  return max;
}

/** `campPrefix` is the open topic's prefix for the camp (`acc`, `saf`, `skp` for AI), never a list kept here (t/3320). */
export function generatePovNodeId(
  campPrefix: string,
  category: Category,
  existingIds: string[],
): string {
  const prefix = `${campPrefix}-${CATEGORY_SLUG[category]}-`;
  const next = maxSequence(existingIds, prefix) + 1;
  return `${prefix}${zeroPad(next)}`;
}

/** The next free id for an idea of one camp of the topic, and whether the topic accepts it. */
export function nextIdeaId(topic: TopicContext, campKey: string, category: Category, existingIds: string[]) {
  const id = generatePovNodeId(topic.campByKey(campKey)?.prefix ?? campKey, category, existingIds);
  return { id, validation: validatePovNodeIdIn(topic, id, category) };
}

export function generateSituationId(existingIds: string[]): string {
  const prefix = 'sit-';
  const next = maxSequence(existingIds, prefix) + 1;
  return `${prefix}${zeroPad(next)}`;
}

/** @deprecated Use generateSituationId */
export const generateCrossCuttingId = generateSituationId;

export function generateConflictId(
  claimLabel: string,
  existingIds: string[],
): string {
  const slug = claimLabel
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 30)
    .replace(/-$/, '');
  const prefix = `conflict-${slug}-`;
  const next = maxSequence(existingIds, prefix) + 1;
  return `${prefix}${zeroPad(next)}`;
}

export function todayISO(): string {
  return new Date().toISOString().slice(0, 10);
}
