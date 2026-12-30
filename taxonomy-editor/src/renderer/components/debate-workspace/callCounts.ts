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

export function callsText({ fewest, most, ceiling }: CallCounts): string {
  const range = fewest === most ? `${most} AI ${most === 1 ? 'call' : 'calls'}` : `${fewest} to ${most} AI calls`;
  return ceiling > most ? `${range}, or up to ${ceiling} if replies have to be asked for again` : range;
}
