// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1185 (usability proposal F5 item 3): ONE first-load notice for an anonymous visitor. It replaces the old
// anonymous banner plus the separate free-AI disclosure bar. The line is the anonymous-mode sentence, and for a visitor
// served by the free Gemini pool the data-use sentence too (wording by the TL, freeTierDisclosureCopy.ts). 'Learn more'
// expands in place to the full text (nothing is dropped). The disclosure rule is unchanged: while a free-pool visitor has
// not acknowledged, the only dismissal is 'Got it' (once per browser), so one click can never hide it unseen. With nothing
// to acknowledge, [x] hides the bar for this browser session only (the data-is-temporary warning returns next visit).

import { useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { offersOnlyReading, useOfferedTools } from '../../hooks/useOfferedTools';
import {
  readFreeTierAcknowledged, useServedByFreePool, writeFreeTierAcknowledged,
} from '../shared/FreeTierDisclosure';
import {
  ANONYMOUS_SHORT_LINE, FREE_TIER_NOTICE, FREE_TIER_SHORT_LINE, GEMINI_TERMS_URL,
} from '../shared/freeTierDisclosureCopy';
import './AnonymousBanner.css';
import { pageAddress } from '../../lib/siteAddress';

export const ANONYMOUS_NOTICE_DISMISSED_KEY = 'aitriad.anonymousNotice.dismissed.v1';
const DETAILS_ID = 'anonymous-banner-details';

function readDismissedThisSession(): boolean {
  try {
    return sessionStorage.getItem(ANONYMOUS_NOTICE_DISMISSED_KEY) === '1';
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'anonymous-banner', level: 'warn',
      message: 'sessionStorage unreadable; showing the anonymous notice (WARN: fallback to show)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return false;
  }
}

function writeDismissedThisSession(): void {
  try {
    sessionStorage.setItem(ANONYMOUS_NOTICE_DISMISSED_KEY, '1');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'anonymous-banner', level: 'warn',
      message: 'sessionStorage unwritable; the anonymous notice will show again on reload (WARN: fallback)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

export function AnonymousBanner() {
  const auth = useAuthStatus();
  const anonymous = !!auth?.anonymous;
  const served = useServedByFreePool(anonymous);
  const openSettings = useSettingsDialog((s) => s.open);
  const [acknowledged, setAcknowledged] = useState(readFreeTierAcknowledged);
  const [dismissed, setDismissed] = useState(readDismissedThisSession);
  const [expanded, setExpanded] = useState(false);
  const { tools } = useOfferedTools();
  if (!anonymous) return null;
  // t/2791 (Design): the notice says the visitor's WORK is lost; a topic that offers reading only has no tool that saves any, so it shows no such notice.
  if (offersOnlyReading(tools)) return null;

  const freePool = served === true;
  const needsAck = freePool && !acknowledged;
  // Dismissed this session: gone, unless a free-pool disclosure is still unacknowledged (that one cannot be hidden unseen).
  if (dismissed && !needsAck) return null;

  const acknowledge = (via: 'got-it' | 'add-key') => {
    writeFreeTierAcknowledged();
    setAcknowledged(true);
    getGlobalRecorder()?.record({ type: 'state.change', component: 'free-tier-disclosure', level: 'info', message: 'Free-tier data-use disclosure acknowledged', data: { via, surface: 'anonymous-banner' } });
    if (via === 'add-key') openSettings('apiKeys');
  };
  const dismiss = () => {
    writeDismissedThisSession();
    setDismissed(true);
  };

  return (
    <div className="anonymous-banner" role="region" aria-label="Anonymous mode">
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" className="anonymous-banner-icon" aria-hidden="true">
        <path d="M8 1a7 7 0 100 14A7 7 0 008 1zm-.75 3.75a.75.75 0 011.5 0v3.5a.75.75 0 01-1.5 0v-3.5zM8 11a1 1 0 110 2 1 1 0 010-2z" />
      </svg>
      <span className="anonymous-banner-text">
        {ANONYMOUS_SHORT_LINE}
        {freePool && <>{' '}{FREE_TIER_SHORT_LINE}</>}
      </span>
      {/* t/1185 (Design p/25#559): the close sits on the message row, so on a phone it never wraps onto its own row of the links. */}
      {!needsAck && served !== null && (
        <button type="button" className="anonymous-banner-btn anonymous-banner-close" aria-label="Dismiss notice" onClick={dismiss}>
          &times;
        </button>
      )}
      {/* t/844: one group, so at <=767px it drops to its own row and the message keeps the full width. */}
      <span className="anonymous-banner-actions">
        <button type="button" className="anonymous-banner-btn" aria-expanded={expanded} aria-controls={DETAILS_ID}
          onClick={() => setExpanded((v) => !v)}>
          Learn more
        </button>
        {needsAck && (
          <button type="button" className="anonymous-banner-btn anonymous-banner-ack" onClick={() => acknowledge('got-it')}>
            {FREE_TIER_NOTICE.acknowledge}
          </button>
        )}
        <a href={pageAddress('/api/auth/fresh-login/github')} className="anonymous-banner-link" aria-label="Sign in with GitHub"><span className="anonymous-banner-link-lead">Sign in with </span>GitHub</a>
        <a href={pageAddress('/api/auth/fresh-login/google')} className="anonymous-banner-link anonymous-banner-link-alt" aria-label="Sign in with Google"><span className="anonymous-banner-link-lead">Sign in with </span>Google</a>
      </span>
      {expanded && (
        <div id={DETAILS_ID} className="anonymous-banner-details">
          <p>Your work is lost when your session ends. Sign in with GitHub or Google to keep it.</p>
          {freePool && (
            <>
              <p><strong>{FREE_TIER_NOTICE.title}.</strong> {FREE_TIER_NOTICE.body} {FREE_TIER_NOTICE.remedy}{' '}
                <a href={GEMINI_TERMS_URL} target="_blank" rel="noopener noreferrer">{FREE_TIER_NOTICE.terms}</a></p>
              <button type="button" className="anonymous-banner-btn" onClick={() => acknowledge('add-key')}>
                {FREE_TIER_NOTICE.addKey}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
