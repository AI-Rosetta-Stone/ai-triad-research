// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1316: sharing a debate to the community, split out of the toolbar's Share button when Share moved under More. The menu closes on
// select, so the progress, the success banner and the failure line live in <ShareStatus>, beside the More button.

import { useState } from 'react';
import { useCommunityStore } from '../../hooks/useCommunityStore';
import { useDebateStore } from '../../hooks/useDebateStore';
import { useTaxonomyStore } from '../../hooks/useTaxonomyStore';
import { useUserProfile } from '../../hooks/useAuthStatus';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useFlag } from '../../hooks/useFeatureFlags';
import { CommunityShareBanner } from '../shared/CommunityShareBanner';
import { askDebateSubmit, hasDebateDiagnostics, diagnosticsNotice } from '../shared/debateSubmit';
import { stripRestorePoint } from '@lib/debate/restorePoint';
import { isCommunityDebate, ALREADY_COMMUNITY_MESSAGE } from '../../lib/isCommunityDebate';
import { isDraftDebate, DRAFT_NOT_SHARED } from '../../lib/draftShare';

type ShareState = 'idle' | 'sharing' | 'success' | 'error';

function isElectronLike(): boolean {
  return typeof window !== 'undefined' && 'electronAPI' in window;
}

/** t/2504: the server refuses a re-share with 409 (`already-community-item` or `already-submitted`, duplicateSubmission.ts). The web bridge
 *  keeps the status as `httpStatus` and the body in `problem`; the desktop IPC keeps only the message text, so the codes and the server's
 *  wording are matched too. */
export function isAlreadyPublishedError(err: unknown): boolean {
  const e = err as { httpStatus?: number; message?: unknown; problem?: unknown } | null;
  const text = `${String(e?.problem ?? '')} ${String(e?.message ?? '')}`;
  if (/already[-_ ](community[-_ ]item|submitted|published)|already a community item|already has a pending or approved/i.test(text)) return true;
  return e?.httpStatus === 409 && /communit|submission/i.test(text);
}

/** After a 409 the My-row and the location bar still offer Share until the list is re-read: reload the debate list and the community list. */
function refreshAfterAlreadyPublished(debateId: string): void {
  const reload = (what: string, run: () => Promise<void>) => {
    run().catch((err: unknown) => {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-workspace', level: 'warn', message: `Could not refresh ${what} after already-published (${debateId})`,
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
    });
  };
  reload('the debate list', () => useDebateStore.getState().loadSessions());
  reload('the community list', () => useCommunityStore.getState().fetchDebates());
}

export interface ShareController {
  state: ShareState;
  error: string | null;
  /** Shown in place of the success banner when diagnostics were not published as expected (diagnosticsNotice). */
  notice: string | null;
  configured: boolean;
  share: () => Promise<void>;
  dismiss: () => void;
}

export function useShareToCommunity(debate: { id: string; topic: string; transcript: unknown[] }): ShareController {
  const [state, setState] = useState<ShareState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const isAdmin = useFlag('permission-admin-features');
  const submitItem = useCommunityStore(s => s.submitItem);
  const communityUrl = useTaxonomyStore(s => s.communityServerUrl);
  useUserProfile();

  const share = async () => {
    if (isDraftDebate(debate)) { setError(DRAFT_NOT_SHARED); setState('error'); return; } // t/3811: nothing is sent
    setState('sharing');
    setError(null);
    try {
      const choice = await askDebateSubmit({
        title: (debate as { title?: string }).title ?? debate.topic, isAdmin, hasDiagnostics: hasDebateDiagnostics(debate),
      });
      if (!choice) { setState('idle'); return; }
      const { note, ...options } = choice;
      // t/2473: the restore point holds deleted content and is never submitted
      const { submissionId, diagnostics_status } = await submitItem('debate', stripRestorePoint(debate), note, options);
      setNotice(diagnosticsNotice(diagnostics_status, choice, isAdmin));
      setState('success');
      getGlobalRecorder()?.record({
        type: 'lifecycle', component: 'debate-workspace', level: 'info', message: 'community.submit.ok',
        data: { debateId: debate.id, submissionId },
      });
    } catch (err) {
      getGlobalRecorder()?.record({
        type: 'system.error', component: 'debate-workspace', level: 'error', message: 'Failed to submit debate to community',
        error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
      });
      // t/3678: a repeat share says so in a plain line, not in the refusal's own technical text.
      const already = isAlreadyPublishedError(err);
      if (already) refreshAfterAlreadyPublished(debate.id);
      const raw = (err as Error).message;
      const reason = raw.replace(/^(Error:\s*)+/i, '').replace(/^Error invoking remote method '[^']+': /i, '');
      setError(already ? ALREADY_COMMUNITY_MESSAGE : reason || 'Unknown error');
      setState('error');
    }
  };

  return {
    state, error, notice, share,
    configured: !isElectronLike() || !!communityUrl,
    dismiss: () => { setState('idle'); setError(null); setNotice(null); },
  };
}

/** The Share menu item's label and title for the controller's state. */
export function shareMenuItem(c: ShareController): { label: string; title: string; disabled: boolean; onSelect: () => void } {
  return {
    label: c.state === 'sharing' ? 'Sharing...' : 'Share with Community',
    title: !c.configured ? 'Set Community Server URL in Settings first' : 'Submit this debate for community review',
    disabled: c.state !== 'idle' || !c.configured,
    onSelect: () => { void c.share(); },
  };
}

/** t/2468 (Design t/2466#2): a community debate, or a copy of one, has no Share with Community item at all (removed, not disabled: the server refuses a re-share). */
export function shareItemFor(debate: object | null | undefined, c: ShareController): ReturnType<typeof shareMenuItem> | undefined {
  if (isCommunityDebate(debate)) return undefined;
  // t/3811: shown but off, so the reader learns why.
  return isDraftDebate(debate) ? { ...shareMenuItem(c), title: DRAFT_NOT_SHARED, disabled: true, onSelect: () => {} } : shareMenuItem(c);
}

/** The success banner or the failure line, shown beside the More button. Renders nothing while idle. */
export function ShareStatus({ controller }: { controller: ShareController }) {
  if (controller.state !== 'success' && !(controller.state === 'error' && controller.error)) return null;
  return (
    <span className="debate-share-status" aria-live="polite">
      {controller.state === 'success' && !controller.notice && <CommunityShareBanner itemType="debate" onDismiss={controller.dismiss} />}
      {controller.state === 'success' && controller.notice && (
        <span role="status" className="debate-toolbar-status">
          {controller.notice}
          <button type="button" className="debate-share-error-dismiss" onClick={controller.dismiss} aria-label="Dismiss notice">x</button>
        </span>
      )}
      {controller.state === 'error' && controller.error && (
        <span className="debate-toolbar-status debate-share-error" title={controller.error}>
          {/* t/3678: already being there isn't a failure, so that line stands alone (Design). */}
          {controller.error === ALREADY_COMMUNITY_MESSAGE || controller.error === DRAFT_NOT_SHARED ? controller.error : 'Failed: ' + controller.error}
          <button type="button" className="debate-share-error-dismiss" onClick={controller.dismiss} aria-label="Dismiss error">✕</button>
        </span>
      )}
    </span>
  );
}
