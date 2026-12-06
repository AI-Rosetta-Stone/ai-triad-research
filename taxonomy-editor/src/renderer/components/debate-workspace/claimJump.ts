// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1315: a claim id in the How view's Attacked by / Supported by cards jumps to that claim's card.
// The target statement is opened if collapsed and switched to How > Plan; then the claim card is
// scrolled into view (instantly under reduced motion), focused, and outlined for 2 s.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { setTurnCollapsed } from './turnCollapse';
import { claimCardId } from './StatementHowClaims';
import type { SetEntryDisplayTier } from './StatementTierPills';

export const CLAIM_FLASH_CLASS = 'sh-claim-flash';
const FLASH_MS = 2000;
/** Frames to wait for the opened card to render its How layout before falling back. */
const MAX_FRAMES = 30;

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Scrolls to, focuses and flashes one element. */
export function revealClaimCard(el: HTMLElement): void {
  el.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  el.focus({ preventScroll: true });
  el.classList.add(CLAIM_FLASH_CLASS);
  window.setTimeout(() => el.classList.remove(CLAIM_FLASH_CLASS), FLASH_MS);
}

export function goToClaim({ nodeId, entryId, fromEntryId, debateId, setEntryDisplayTier }: {
  nodeId: string;
  entryId: string;
  fromEntryId: string;
  debateId: string | null;
  setEntryDisplayTier: SetEntryDisplayTier;
}): void {
  const find = () => document.getElementById(claimCardId(nodeId));
  // Same statement: it is already open on Plan (the link is drawn there), so just scroll and focus.
  if (entryId !== fromEntryId) {
    if (debateId) setTurnCollapsed(debateId, entryId, false);
    setEntryDisplayTier(entryId, 'reasoning');
  }
  let frames = 0;
  const attempt = () => {
    const el = find();
    if (el) { revealClaimCard(el); return; }
    if (++frames < MAX_FRAMES) { window.requestAnimationFrame(attempt); return; }
    // The statement rendered no claim card for this node (e.g. a card with no How layout): show the statement itself.
    const card = document.getElementById(`debate-entry-${entryId}`);
    console.warn(`[claimJump] WARN fallback: no claim card for ${nodeId} after ${MAX_FRAMES} frames; revealing statement ${entryId} instead`);
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'claimJump', level: 'warn',
      message: `No claim card for ${nodeId}; fell back to statement ${entryId}`,
      error: { name: 'ClaimCardMissing', message: `claim card ${claimCardId(nodeId)} not rendered`, stack: '' },
    });
    if (card) revealClaimCard(card);
  };
  window.requestAnimationFrame(attempt);
}
