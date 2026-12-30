// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4410 item D: shown once per browser to web users the server serves from the free Gemini pool
// (`/api/proxy/tier` → level 'free' with serverProvidedKey), at load, so it is in front of them before their
// first AI request. Non-blocking (TL p/336#645). If storage is unavailable it shows again next visit: a repeat
// notice is the safe failure for a disclosure, never a missing one.

import { useEffect, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { bridgeGet } from '../../bridge/web-bridge';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { useAuthStatus } from '../../hooks/useAuthStatus';
import type { TierInfo } from '../../hooks/useTierInfo';
import { FREE_TIER_NOTICE, FREE_TIER_SETTINGS_LINE, GEMINI_TERMS_URL, HELPER_STEPS_NOTICE_BODY, HELPER_STEPS_SETTINGS_LINE } from './freeTierDisclosureCopy';
import './FreeTierDisclosure.css';

/** Versioned: a material copy change bumps it so everyone sees the new text once. */
export const FREE_TIER_DISCLOSURE_STORAGE_KEY = 'aitriad.freeTierDisclosure.v1';

/** t/3699: acknowledged on its own, so having seen the free-pool notice once doesn't hide this one. */
export const HELPER_STEPS_DISCLOSURE_STORAGE_KEY = 'aitriad.freeTierDisclosure.helperSteps.v1';

export function readFreeTierAcknowledged(key: string = FREE_TIER_DISCLOSURE_STORAGE_KEY): boolean {
  try {
    return localStorage.getItem(key) === 'ack';
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'free-tier-disclosure', level: 'warn',
      message: 'localStorage unreadable; showing the free-tier disclosure (WARN: fallback to show)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return false;
  }
}

export function writeFreeTierAcknowledged(key: string = FREE_TIER_DISCLOSURE_STORAGE_KEY): void {
  try {
    localStorage.setItem(key, 'ack');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'free-tier-disclosure', level: 'warn',
      message: 'localStorage unwritable; the free-tier disclosure will show again next visit (WARN: fallback)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

const servedByFreePool = (t: TierInfo | null): boolean => t?.level === 'free' && t.serverProvidedKey === true;

/**
 * One tier fetch (web build only, and only when `enabled`): whether the server serves this user from the free pool.
 * null until the answer is in (t/1185: a bar must not offer a plain close before it knows whether there is a disclosure
 * to acknowledge); false if the lookup failed (a WARN is recorded).
 */
export function useServedByFreePool(enabled: boolean): boolean | null {
  return useTierAnswer(enabled, servedByFreePool);
}

/** t/3699: true for a signed-in user on their own key whose helper steps still run on the free key. */
const helperStepsOnFreeKey = (t: TierInfo | null): boolean => t?.helperStepsUseFreeKey === true && !servedByFreePool(t);

/** `pick` must be a module-level function: it is an effect dependency. */
function useTierAnswer(enabled: boolean, pick: (t: TierInfo | null) => boolean): boolean | null {
  const [served, setServed] = useState<boolean | null>(null);
  useEffect(() => {
    if (import.meta.env.VITE_TARGET !== 'web' || !enabled) return;
    let cancelled = false;
    bridgeGet<TierInfo>('/api/proxy/tier')
      .then((tier) => { if (!cancelled) setServed(pick(tier)); })
      .catch((err) => {
        if (!cancelled) setServed(false);
        // Without the tier we can't tell whether this user is on the free pool. The same request gates the AI
        // features, so retrying on the next load is enough; record it rather than guessing.
        getGlobalRecorder()?.record({
          type: 'system.error', component: 'free-tier-disclosure', level: 'warn',
          message: 'Tier fetch failed; free-tier disclosure not evaluated this load',
          error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
        });
      });
    return () => { cancelled = true; };
  }, [enabled, pick]);
  return served;
}

/** Which notice: its own acknowledgement, who sees it, and its wording. */
interface Notice { storageKey: string; pick: (t: TierInfo | null) => boolean; body: string }
const FREE_POOL: Notice = { storageKey: FREE_TIER_DISCLOSURE_STORAGE_KEY, pick: servedByFreePool, body: FREE_TIER_NOTICE.body };
const HELPER_STEPS: Notice = { storageKey: HELPER_STEPS_DISCLOSURE_STORAGE_KEY, pick: helperStepsOnFreeKey, body: HELPER_STEPS_NOTICE_BODY };

export function FreeTierDisclosure() {
  return <DisclosureBar notice={FREE_POOL} />;
}

/** t/3699: the same bar for helper steps. Mounted outside HideOnHome: Home's own free-pool line doesn't cover these users. */
export function HelperStepsDisclosure() {
  return <DisclosureBar notice={HELPER_STEPS} />;
}

function DisclosureBar({ notice }: { notice: Notice }) {
  const [acknowledged, setAcknowledged] = useState(() => readFreeTierAcknowledged(notice.storageKey));
  // t/1185: an anonymous visitor gets this notice inside the merged AnonymousBanner, so the bar waits for the auth answer
  // and stays out of their way. Signed-in free-pool users keep this bar unchanged.
  const auth = useAuthStatus();
  const signedIn = auth !== null && !auth.anonymous;
  const show = useTierAnswer(!acknowledged && signedIn, notice.pick) === true && !acknowledged;
  const openSettings = useSettingsDialog((s) => s.open);

  useEffect(() => {
    if (show) getGlobalRecorder()?.record({ type: 'state.change', component: 'free-tier-disclosure', level: 'info', message: 'Free-tier data-use disclosure shown' });
  }, [show]);

  if (!show) return null;

  const acknowledge = (via: 'got-it' | 'add-key') => {
    writeFreeTierAcknowledged(notice.storageKey);
    setAcknowledged(true);
    getGlobalRecorder()?.record({ type: 'state.change', component: 'free-tier-disclosure', level: 'info', message: 'Free-tier data-use disclosure acknowledged', data: { via } });
    if (via === 'add-key') openSettings('apiKeys');
  };

  return (
    <div className="free-tier-disclosure" role="region" aria-label={FREE_TIER_NOTICE.title}>
      <div className="free-tier-disclosure-text">
        <strong className="free-tier-disclosure-title">{FREE_TIER_NOTICE.title}</strong>{' '}
        {notice.body} {FREE_TIER_NOTICE.remedy}{' '}
        <a href={GEMINI_TERMS_URL} target="_blank" rel="noopener noreferrer">{FREE_TIER_NOTICE.terms}</a>
      </div>
      <div className="free-tier-disclosure-actions">
        <button type="button" className="free-tier-disclosure-add" onClick={() => acknowledge('add-key')}>
          {FREE_TIER_NOTICE.addKey}
        </button>
        <button type="button" className="free-tier-disclosure-ack" onClick={() => acknowledge('got-it')}>
          {FREE_TIER_NOTICE.acknowledge}
        </button>
      </div>
    </div>
  );
}

/** The key-settings line (t/4410 item D): shown whenever this user is served by the free pool, acknowledged or not. */
export function FreeTierSettingsNote() {
  const freePool = useServedByFreePool(true) === true;
  const helpers = useTierAnswer(true, helperStepsOnFreeKey) === true;
  if (!freePool && !helpers) return null;
  return (
    <p className="free-tier-settings-note">
      {freePool ? FREE_TIER_SETTINGS_LINE : HELPER_STEPS_SETTINGS_LINE}{' '}
      <a href={GEMINI_TERMS_URL} target="_blank" rel="noopener noreferrer">{FREE_TIER_NOTICE.terms}</a>
    </p>
  );
}
