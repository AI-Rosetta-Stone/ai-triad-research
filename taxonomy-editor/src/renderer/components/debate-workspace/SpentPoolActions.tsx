// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3730 (Design, p/25#1866): the buttons beside a spent-free-pool pause. A guest is offered sign-in, a signed-in user a
// key; Retry appears once the reset time passes or their own Gemini key is there, so the debate resumes without a reload.

import { useCallback, useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { pageAddress } from '../../lib/siteAddress';
import { spentPoolNotice } from '../../utils/freePoolNotice';
import { useAfterSettings } from '../debate/freeKeyDebate';

const passed = (time: number | null): boolean => time !== null && Date.now() >= time;

export function SpentPoolActions({ guest, resetsAt, disabled, onRetry }: {
  guest: boolean; resetsAt: number | null; disabled: boolean; onRetry: () => void;
}) {
  const [reset, setReset] = useState(() => passed(resetsAt));
  const [ownKey, setOwnKey] = useState(false);

  useEffect(() => {
    setReset(passed(resetsAt));
    if (resetsAt === null || passed(resetsAt)) return;
    const timer = setTimeout(() => setReset(true), resetsAt - Date.now());
    return () => clearTimeout(timer);
  }, [resetsAt]);

  useAfterSettings(useCallback(() => {
    api.getApiKeys('gemini')
      .then(keys => setOwnKey(keys.length > 0))
      .catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'spent-pool-actions', level: 'warn', message: 'Could not check for a Gemini key; Retry waits for the reset time', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); });
  }, []));

  return (
    <>
      {guest ? (
        <>
          <a href={pageAddress('/api/auth/fresh-login/github')} className="debate-error-link">Sign in with GitHub</a>
          <a href={pageAddress('/api/auth/fresh-login/google')} className="debate-error-link">Sign in with Google</a>
        </>
      ) : (
        <button className="debate-daily-limit-action" onClick={() => useSettingsDialog.getState().open('apiKeys')}>Add API key</button>
      )}
      {(reset || ownKey) && <button className="debate-daily-limit-action" onClick={onRetry} disabled={disabled}>Retry</button>}
    </>
  );
}

/** The whole pause banner, for the phases that don't render DebateActions (openings, clarification). */
export function SpentPoolBanner({ message, onRetry, onDismiss }: { message: string; onRetry: () => void; onDismiss: () => void }) {
  const spent = spentPoolNotice(message);
  if (!spent) return null;
  return (
    <div className="debate-daily-limit" role="alert">
      <span className="debate-daily-limit-text">{message}</span>
      <SpentPoolActions {...spent} disabled={false} onRetry={onRetry} />
      <button className="debate-daily-limit-dismiss" onClick={onDismiss} title="Dismiss" aria-label="Dismiss">&times;</button>
    </div>
  );
}
