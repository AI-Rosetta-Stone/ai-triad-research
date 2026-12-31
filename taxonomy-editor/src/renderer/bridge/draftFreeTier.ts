// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

/**
 * t/3859: on the website without a key of their own, a person's draft would go to Google's free service, which may
 * train on it (t/3858). Test my draft is closed there, and stays closed until the tier is known. The desktop app has no tier.
 * The lines are Design's (t/3859#2, #3).
 */

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { TierInfo } from '../hooks/useTierInfo';

export const DRAFT_NEEDS_KEY = 'Test my draft needs your own AI key: Google may use text sent through the free service, and people may read it.';
export const DRAFT_NEEDS_KEY_TO_RUN = 'To run this draft, add your own AI key: Google may use text sent through the free service, and people may read it. You can still read and export it.';
export const DRAFT_CHECKING = 'Checking whether you can use Test my draft\u2026';

export type DraftAccess = 'open' | 'checking' | 'closed';

const ownKey = (tier: TierInfo | null): boolean => !!tier && tier.level !== 'free' && tier.level !== 'anonymous';

/** What to show from the tier the page already has. */
export function draftAccess(tier: TierInfo | null, loading: boolean): DraftAccess {
  if (import.meta.env.VITE_TARGET !== 'web') return 'open';
  if (loading) return 'checking';
  return ownKey(tier) ? 'open' : 'closed';
}

/** Ask again, at the moment of sending: a sign-out or a removed key since the page loaded counts. A failed check is a no.
 *  `company` is the one that would receive the text: a person with another company's key only still reaches Google on the
 *  free service, which the server reports as `helperStepsUseFreeKey`. */
export function draftTierCheck(fetchTier: () => Promise<unknown>): (company?: string) => Promise<boolean> {
  return async company => {
    if (import.meta.env.VITE_TARGET !== 'web') return true;
    try {
      const tier = await fetchTier() as TierInfo | null;
      return ownKey(tier) && !(company === 'gemini' && tier?.helperStepsUseFreeKey);
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'draft-free-tier', level: 'warn', message: 'Could not check the tier; Test my draft stays closed', error: { name: (err as Error).name, message: String(err), stack: (err as Error).stack } });
      return false;
    }
  };
}
