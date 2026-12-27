// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3564: mirrors main/reflectionReviewTypes.ts (the renderer must not import src/main; __typecheck__/preloadElectronApiContract.ts fails on drift).

import type { ReviewDecisionsFile, ReviewRunFile, ReviewText } from '@lib/debate/reflectionReview/types';

export interface ReviewRunSummary {
  runId: string;
  createdAt: string;
  updatedAt: string;
  model: string;
  items: number;
  failed: number;
  undecided: number;
  /** A run file or its decisions file that can't be read is listed with why, not hidden. */
  error?: string;
}

export type ReviewRecovery = 'finished' | 'nothing_saved' | 'matches_neither';

export interface ReviewRead {
  review: ReviewRunFile;
  decisions: ReviewDecisionsFile;
  /** By node id, for ideas whose Accept or Undo had stopped partway. */
  recovery: Record<string, ReviewRecovery>;
  /** The idea's text on disk now; null = the idea is gone. */
  current: Record<string, ReviewText | null>;
  /** Ids with no plain description: accepted ones (reviewed or new), and undone ones whose old one was not recorded. */
  missingPlainDescription: string[];
}

export interface AcceptRequest {
  final: ReviewText;
  /** The ticked new ideas, with their text as edited; `index` is the place in the item's `new_ideas`. */
  newIdeas: Array<{ index: number } & ReviewText>;
  editedByPerson: boolean;
}

export type ReviewWriteResult =
  | { status: 'done'; decisions: ReviewDecisionsFile }
  | { status: 'changed' }
  | { status: 'refused'; reason: string };
