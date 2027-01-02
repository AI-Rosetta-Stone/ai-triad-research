// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4004 (Design t/3998, parts 1 and 2): the engine's cost and time ranges in words. Nothing is said where the engine gave no figure.

import type { DraftEstimate, DraftRange } from '@lib/debate/draftTest/estimate';

const range = (r: DraftRange, say: (n: number) => string): string => (say(r.low) === say(r.high) ? say(r.high) : `${say(r.low)} to ${say(r.high)}`);

export function costLine(estimate: DraftEstimate | undefined): string {
  return estimate?.usd ? `It would cost about ${range(estimate.usd, n => `$${n.toFixed(2)}`)}.` : '';
}

/** For the passages not finished yet, which is what a running test still has in front of it. */
export function timeLine(estimate: DraftEstimate | undefined): string {
  if (!estimate?.seconds) return '';
  const minutes = range(estimate.seconds, s => String(Math.max(1, Math.round(s / 60))));
  return `The passages not finished yet may take about ${minutes} ${minutes === '1' ? 'minute' : 'minutes'}.`;
}
