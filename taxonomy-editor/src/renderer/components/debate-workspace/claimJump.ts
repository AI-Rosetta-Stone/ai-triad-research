// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1315: a claim id in the How view's Attacked by / Supported by cards jumps to that claim's card.
// The target statement is opened if collapsed and switched to How > Plan; then the claim card is
// scrolled into view (instantly under reduced motion), focused, and outlined for 2 s.
// Back (t/1315 via t/1338): each jump adds an in-place Back step (navHistory.pushAnchor) holding the
// target claim. Back onto an earlier jump's step shows that claim card again; Back onto the step from
// before the first jump (no anchor) shows the claim card the reader first jumped from.

import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { navHistory, pushCurrentAnchor, onNavAnchor } from '../../navigation';
import { setTurnCollapsed } from './turnCollapse';
import { claimCardId } from './StatementHowClaims';
import type { SetEntryDisplayTier } from './StatementTierPills';
import { scrollWithin } from '../../utils/scrollWithin';

export const CLAIM_FLASH_CLASS = 'sh-claim-flash';
/** Design (p/409#18): a card reached by a jump or by Back keeps a visible outline until it loses focus,
 *  because script focus after a mouse click does not match :focus-visible and the flash fades. */
export const CLAIM_FOCUSED_CLASS = 'sh-claim-focused';
const FLASH_MS = 2000;
/** Frames to wait for the opened card to render its How layout before falling back. */
const MAX_FRAMES = 30;
const ANCHOR_PREFIX = 'claim:';

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Scrolls to, focuses and flashes one element; the focus outline stays until the element loses focus. */
export function revealClaimCard(el: HTMLElement): void {
  scrollWithin(el, { block: 'center' });
  el.classList.add(CLAIM_FOCUSED_CLASS);
  el.addEventListener('blur', () => el.classList.remove(CLAIM_FOCUSED_CLASS), { once: true });
  el.focus({ preventScroll: true });
  el.classList.add(CLAIM_FLASH_CLASS);
  window.setTimeout(() => el.classList.remove(CLAIM_FLASH_CLASS), FLASH_MS);
}

/** The Back-step anchor for a claim card: `claim:<nodeId>@<entryId>` (the entry is needed to reopen it). */
export function claimAnchor(nodeId: string, entryId: string): string {
  return `${ANCHOR_PREFIX}${nodeId}@${entryId}`;
}

/** The node and entry of a claim anchor, or null for any other anchor. */
export function parseClaimAnchor(anchor: string): { nodeId: string; entryId: string } | null {
  if (!anchor.startsWith(ANCHOR_PREFIX)) return null;
  const at = anchor.lastIndexOf('@');
  if (at <= ANCHOR_PREFIX.length || at === anchor.length - 1) return null;
  return { nodeId: anchor.slice(ANCHOR_PREFIX.length, at), entryId: anchor.slice(at + 1) };
}

/** How to reopen a card, and the place (`debate:<id>`, null with no history entry) the jump was made in. */
interface JumpContext { debateId: string | null; setEntryDisplayTier: SetEntryDisplayTier; placeKey: string | null }

/** What Back needs between jumps: the jump context and the card the first jump left from. Both belong to
 *  the context's place; state from one place never acts on another's Back (t/1352). */
const backState: { ctx: JumpContext | null; origin: { nodeId: string; entryId: string } | null; unsubscribe: (() => void) | null } = {
  ctx: null, origin: null, unsubscribe: null,
};

/** Drops the per-place Back state (the anchor subscription stays; it is a no-op without a context). */
function forgetPlace(): void {
  backState.ctx = null; backState.origin = null;
}

/** Opens the claim's statement if needed, switches it to How > Plan, then reveals the claim card. */
function showClaim(nodeId: string, entryId: string, ctx: JumpContext, sameStatement: boolean): void {
  if (!sameStatement) {
    if (ctx.debateId) setTurnCollapsed(ctx.debateId, entryId, false);
    ctx.setEntryDisplayTier(entryId, 'reasoning');
  }
  let frames = 0;
  const attempt = () => {
    const el = document.getElementById(claimCardId(nodeId));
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

/** Back/Forward onto another step of the same place: show the claim it holds, or the first origin for none. */
export function handleNavAnchor(anchor: string | null): void {
  const ctx = backState.ctx;
  if (!ctx) return;
  // The handler fires for in-place moves of whatever place is current; the state belongs to the place it was recorded in.
  if (navHistory.current()?.placeKey !== ctx.placeKey) { forgetPlace(); return; }
  const target = anchor === null ? backState.origin : parseClaimAnchor(anchor);
  if (!target) return; // not a claim step (another view's anchor), or no recorded origin
  const shownNow = document.getElementById(claimCardId(target.nodeId));
  showClaim(target.nodeId, target.entryId, ctx, !!shownNow);
}

/** The claim card whose row holds the clicked link, so Back can return to it. */
function originOf(fromEntryId: string): { nodeId: string; entryId: string } | null {
  const active = document.activeElement as HTMLElement | null;
  const card = active?.closest('.claim-map-row')?.querySelector<HTMLElement>('.claim-map-claim-card[id^="sh-claim-"]');
  return card ? { nodeId: card.id.slice('sh-claim-'.length), entryId: fromEntryId } : null;
}

export function goToClaim({ nodeId, entryId, fromEntryId, debateId, setEntryDisplayTier }: {
  nodeId: string;
  entryId: string;
  fromEntryId: string;
  debateId: string | null;
  setEntryDisplayTier: SetEntryDisplayTier;
}): void {
  if (!backState.unsubscribe) backState.unsubscribe = onNavAnchor(handleNavAnchor);
  const current = navHistory.current();
  const ctx: JumpContext = { debateId, setEntryDisplayTier, placeKey: current?.placeKey ?? null };
  // A jump in another place (another debate) starts fresh: the old origin belongs to the old place.
  if (backState.ctx && backState.ctx.placeKey !== ctx.placeKey) forgetPlace();
  backState.ctx = ctx;
  // The first jump from a step with no anchor records where the reader was; Back to that step returns there.
  if (current && !current.anchor) backState.origin = originOf(fromEntryId);
  if (current) pushCurrentAnchor(current.placeKey, claimAnchor(nodeId, entryId));
  // Same statement: it is already open on Plan (the link is drawn there), so just scroll and focus.
  showClaim(nodeId, entryId, ctx, entryId === fromEntryId);
}

/** Test seam: forget the Back state between tests. */
export function resetClaimJumpForTests(): void {
  backState.unsubscribe?.();
  forgetPlace(); backState.unsubscribe = null;
}
