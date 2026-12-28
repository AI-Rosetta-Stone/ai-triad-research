// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1952: parity cases for reflectionReview (see ../harness.ts, ../registry.ts).
import type { CaseMap } from '../harness.js';
import { reflectionReviewPrompt } from '../../prompts/reflectionReview.js';

export const cases: CaseMap = {
  'reflectionReview.reflectionReviewPrompt@plain': () => reflectionReviewPrompt('ITEM x-desires-001\n\nWORDINGS, oldest first:\n\n[1] 2026-05-25, source: initial'),
  'reflectionReview.reflectionReviewPrompt@wording-rule': () => reflectionReviewPrompt('ITEM x-desires-001', 'WORDS WITH MORE THAN ONE SENSE:\n  risk: existential | systemic\n'),
};
export const excluded: Record<string, string> = {};
