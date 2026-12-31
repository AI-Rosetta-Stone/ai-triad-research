// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3859: what a person on the website without their own key sees instead of starting or running a draft debate.

import { useRef, type ReactNode } from 'react';
import { bridgeGet } from '../../bridge/web-bridge';
import { isDraftDebate, type ConfinableDebate } from '../../bridge/draftConfinement';
import { DRAFT_CHECKING, DRAFT_NEEDS_KEY, DRAFT_NEEDS_KEY_TO_RUN, draftAccess, draftTierCheck, type DraftAccess } from '../../bridge/draftFreeTier';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { useTierInfo } from '../../hooks/useTierInfo';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { SignInNotice } from '../shared/SignInNotice';
import { useAfterSettings } from './freeKeyDebate';

const draftAllowedNow = draftTierCheck(() => bridgeGet('/api/proxy/tier'));

/** `run`, ignoring further calls until it settles: Start waits on the server, and a second click must not start a second debate. */
export function useOneAtATime(run: () => Promise<void>): () => Promise<void> {
  const busy = useRef(false);
  return async () => {
    if (busy.current) return;
    busy.current = true;
    try { await run(); } finally { busy.current = false; }
  };
}

/** Something to debate, that may be sent: a draft the reader may not send leaves Start off. */
export const sendableSource = (hasSource: boolean, drafting: boolean, access: DraftAccess): boolean =>
  hasSource && !(drafting && access !== 'open');

/** Why Start does nothing: '' says nothing (the button already shows why), null lets it go on.
 *  t/3859: for a draft the server is asked again here, at the moment of sending. */
export async function startRefusedLine(guard: 'blocked' | 'sign-in' | null, drafting: boolean, company: string): Promise<string | null> {
  if (guard === 'blocked') return '';
  if (guard === 'sign-in') return 'Sign in to use URL sources.';
  return drafting && !(await draftAllowedNow(company)) ? DRAFT_NEEDS_KEY : null;
}

/** The line, then what the reader can do about it: add a key, or for a visitor, sign in. */
export function DraftTierLine({ access, line, id }: { access: DraftAccess; line: string; id?: string }) {
  const anonymous = useAuthStatus()?.anonymous === true;
  if (access === 'open') return null;
  return (
    <div id={id} role="status" className="ndd-draft-off">
      {access === 'checking' ? <p className="ndd-start-hint">{DRAFT_CHECKING}</p>
        : anonymous ? <SignInNotice line={line} />
        : <p className="ndd-start-hint">{line} <button type="button" className="ndd-start-hint-link" onClick={() => useSettingsDialog.getState().open('apiKeys')}>Add a key</button></p>}
    </div>
  );
}

/** Why this reader may not run a draft debate (the line, with what to do about it), or undefined when they may. */
function useDraftRunOff(): ReactNode {
  const { tier, loading, refresh } = useTierInfo();
  useAfterSettings(refresh);
  const access = draftAccess(tier, loading);
  return access === 'open' ? undefined : <DraftTierLine access={access} line={DRAFT_NEEDS_KEY_TO_RUN} />;
}

/** For the draft debate's own page (t/3871): it shows the reason and turns its run buttons off. */
export function WithDraftRunOff({ children }: { children: (runOff: ReactNode) => ReactNode }) {
  return <>{children(useDraftRunOff())}</>;
}

function ClosedToFreeTier({ children }: { children: ReactNode }) {
  return <>{useDraftRunOff() ?? children}</>;
}

/** The controls that run a debate, replaced by the reason when this debate is a draft the reader may not send. */
export function DraftRunGate({ debate, children }: { debate: ConfinableDebate; children: ReactNode }) {
  return isDraftDebate(debate) ? <ClosedToFreeTier>{children}</ClosedToFreeTier> : <>{children}</>;
}
