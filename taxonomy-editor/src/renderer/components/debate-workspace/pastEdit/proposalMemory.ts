// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3592: a review run again for one idea (`--redo`) replaces its proposal. Text typed or saved over the old one must neither hide
// the new one nor be thrown away. Pure.

import { reviewTextHash, type ReviewItem, type ReviewText } from '@lib/debate/reflectionReview/types';
import type { Draft, ScreenIdea } from './types';

/** Changes when the proposal, or the text it was made from, changes. */
export const proposalKey = (item: ReviewItem): string =>
  reviewTextHash(item.current_hash, item.status === 'done' ? JSON.stringify(item.proposal) : 'failed');

/** The draft that still applies. One typed over another proposal keeps only its text, as `earlier`. */
export function draftFor(item: ReviewItem, draft: Draft): Draft {
  if (!draft.over || draft.over === proposalKey(item)) return draft;
  return { newIdeas: {}, earlier: draft.text ?? draft.earlier };
}

const SAVING: ReadonlySet<string> = new Set(['accepting', 'accepted', 'undoing']);

/**
 * The text a decision holds, split by whether it still goes in the box. After Keep, Skip or Undo it may predate the run's latest
 * proposals, which the file can't say per idea: if the run changed since the decision, the text is offered beside the proposal.
 */
export function savedText({ decision }: ScreenIdea, runUpdatedAt: string): { box?: ReviewText; earlier?: ReviewText } {
  if (!decision?.final) return {};
  return SAVING.has(decision.state) || runUpdatedAt <= decision.at ? { box: decision.final } : { earlier: decision.final };
}
