// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3795: what a run will take, as the author reads it. The counts are the engine's (they depend on how many debaters there are); none is
// written into the screen.

export interface CallCounts {
  fewest: number;
  /** With no reply asked for again. */
  most: number;
  /** Retries included. */
  ceiling: number;
}

const rangeText = ({ fewest, most }: CallCounts): string => (fewest === most ? `${most} AI ${most === 1 ? 'call' : 'calls'}` : `${fewest} to ${most} AI calls`);

/** The agenda's short form; the line under its heading says once what "at most" counts. */
export function shortCallsText(counts: CallCounts): string {
  return counts.ceiling > counts.most ? `${rangeText(counts)}, at most ${counts.ceiling}` : rangeText(counts);
}

/** The whole sentence, for a screen that shows the count once. */
export function callsText(counts: CallCounts): string {
  const range = rangeText(counts);
  const { most, ceiling } = counts;
  return ceiling > most ? `${range}, or up to ${ceiling} if replies have to be asked for again` : range;
}
