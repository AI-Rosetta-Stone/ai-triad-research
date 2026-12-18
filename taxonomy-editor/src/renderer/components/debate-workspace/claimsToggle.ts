// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2614 (Design spec t/2611#2 §2): `Show claims`, one per debate view (Brief, Transcript), off by default, remembered for the page visit only (module state, not stored).

import { useSyncExternalStore } from 'react';

export type ClaimsView = 'brief' | 'transcript';
const on: Record<ClaimsView, boolean> = { brief: false, transcript: false };
const listeners = new Set<() => void>();

export function setShowClaims(view: ClaimsView, value: boolean): void {
  if (on[view] === value) return;
  on[view] = value;
  listeners.forEach(l => l());
}

/** The card's view key from the text length the view sets (Brief view: 'brief', Transcript view: 'detailed'). */
export const claimsViewOfTier = (tier: 'brief' | 'detailed' | null): ClaimsView => (tier === 'brief' ? 'brief' : 'transcript');

export function useShowClaims(view: ClaimsView): boolean {
  return useSyncExternalStore(
    cb => { listeners.add(cb); return () => { listeners.delete(cb); }; },
    () => on[view],
    () => false,
  );
}
