// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3565: dates and labels of the past-edit review screen (docs/ux/past-edit-review.md).

import type { ReviewStep } from '@lib/debate/reflectionReview/types';
import type { Chip } from './pastEditModel';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A step's `YYYY-MM-DD`, read as written (no time zone shift). */
export function dayWords(date: string): string {
  const [, month, day] = /^\d{4}-(\d\d)-(\d\d)/.exec(date) ?? [];
  return month ? `${MONTHS[Number(month) - 1]} ${Number(day)}` : date;
}

/** A moment, in US Eastern and labelled. */
export function easternWords(iso: string): string {
  return new Date(iso).toLocaleString('en-US', {
    timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
  });
}

export function sourceWords(step: ReviewStep): string {
  switch (step.source) {
    case 'initial': return 'First wording';
    case 'interactive': return 'Edited by hand';
    case 'batch_audit': return 'Batch audit';
    case 'reflection_review': return 'Past-edit review';
    case 'debate_reflection': return step.debate_title ? `Reflection · “${step.debate_title}”` : 'Reflection · debate not saved';
  }
}

export const CONFIDENCE_WORDS = { high: 'Sure.', medium: 'Fairly sure.', low: 'Not sure.' } as const;

export const CHIP_TONE: Record<Chip, 'call' | 'ok' | 'quiet'> = {
  'Fix proposed': 'call', 'No change': 'ok', 'Changed since': 'call', Interrupted: 'call', 'Needs attention': 'call',
  Accepted: 'ok', Kept: 'quiet', Skipped: 'quiet', Undone: 'quiet',
};
