// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1804 (docs/ux/debate-round2-breadcrumb-outline.md §2.1): the location bar's Share icon on a debate that is not public runs the same step as More,
// Share with Community (useShareToCommunity: submitItem('debate', debate)). Registered here, like povShareProvider, so the bar asks the registry and
// imports no debate-workspace component. A signed-in admin's submission is approved at once (published); everyone else's goes to review.

import { askDebateSubmit, hasDebateDiagnostics, diagnosticsNotice } from '../components/shared/debateSubmit';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { stripRestorePoint } from '@lib/debate/restorePoint';
import { useCommunityStore } from '../hooks/useCommunityStore';
import { useDebateStore } from '../hooks/useDebateStore';
import { useFeatureFlagStore } from '../hooks/useFeatureFlags';
import { useTaxonomyStore } from '../hooks/useTaxonomyStore';
import { isSessionAnonymous } from '../bridge/sessionAnonymity';
import { isCommunityDebate, isAlreadyCommunityError, ALREADY_COMMUNITY_MESSAGE } from '../lib/isCommunityDebate';
import { isDraftDebate, DRAFT_NOT_SHARED } from '../lib/draftShare';
import { registerPlacePublisher, type PlacePublisher } from './shareProvider';

const REASON_SIGN_IN = 'Sign in to share this.';
const REASON_NO_COMMUNITY_SERVER = 'Set Community Server URL in Settings first.';
const isDesktop = () => typeof window !== 'undefined' && 'electronAPI' in window;

/** The reason the viewer cannot publish this debate, or null: a guest cannot; the desktop app needs its Community server URL. */
function unavailableReason(debateId: string): string | null {
  const active = useDebateStore.getState().activeDebate;
  if (!active || active.id !== debateId) return REASON_SIGN_IN;
  if (isDraftDebate(active)) return DRAFT_NOT_SHARED; // t/3811
  if (isDesktop()) return useTaxonomyStore.getState().communityServerUrl ? null : REASON_NO_COMMUNITY_SERVER;
  return isSessionAnonymous() ? REASON_SIGN_IN : null;
}

/** t/2504 (Design p/25#1233): after a 409 the location bar and the My row still offer Share until the lists are re-read; reload the debate list and the community list (the same step as useShareToCommunity's). */
function refreshAfterAlreadyPublished(debateId: string): void {
  const reload = (what: string, run: () => Promise<void>) => {
    run().catch((err: unknown) => {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'location-bar', level: 'warn', message: `Could not refresh ${what} after already-published (${debateId})`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    });
  };
  reload('the debate list', () => useDebateStore.getState().loadSessions());
  reload('the community list', () => useCommunityStore.getState().fetchDebates());
}

async function publishDebate(debateId: string): Promise<string | null> {
  const debate = useDebateStore.getState().activeDebate;
  if (!debate || debate.id !== debateId) throw new Error('This debate is not open any more.');
  if (isDraftDebate(debate)) throw new Error(DRAFT_NOT_SHARED); // t/3811: nothing is sent
  const community = useCommunityStore.getState();
  const isAdmin = !isDesktop() && useFeatureFlagStore.getState().flags['permission-admin-features'] === true;
  const choice = await askDebateSubmit({ title: debate.title, isAdmin, hasDiagnostics: hasDebateDiagnostics(debate) }); // t/3055
  if (!choice) return null;
  try {
    const { note, ...options } = choice;
    const { submissionId, diagnostics_status } = await community.submitItem('debate', stripRestorePoint(debate), note, options); // t/2473: the restore point carries deleted text
    getGlobalRecorder()?.record({ type: 'lifecycle', component: 'location-bar', level: 'info', message: 'community.submit.ok', data: { debateId, submissionId } });
    const notice = diagnosticsNotice(diagnostics_status, choice, isAdmin);
    // t/3076: the server approves an admin's submission inside the submit call; a second approval answers 409.
    return notice ?? (isAdmin ? 'Published to the community' : 'Submitted for review');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'location-bar', level: 'error', message: 'Failed to submit debate to community',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    if (isAlreadyCommunityError(err)) { refreshAfterAlreadyPublished(debateId); throw new Error(ALREADY_COMMUNITY_MESSAGE); }
    const raw = (err as Error).message ?? '';
    throw new Error(raw.replace(/^(Error:\s*)+/i, '').replace(/^Error invoking remote method '[^']+': /i, '') || 'Unknown error');
  }
}

registerPlacePublisher('debate', (place): PlacePublisher | null => {
  const debateId = place.placeKey.slice(place.placeKey.indexOf(':') + 1);
  if (!debateId || debateId === 'none') return null;
  return {
    label: 'Share with Community',
    unavailableReason: () => unavailableReason(debateId),
    fromCommunity: () => { const a = useDebateStore.getState().activeDebate; return !!a && a.id === debateId && isCommunityDebate(a); },
    publish: () => publishDebate(debateId),
  };
});
