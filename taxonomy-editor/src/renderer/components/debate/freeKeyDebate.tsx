// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3698 (t/3692, D-320): a signed-in website user with no key of their own debates on our free key, with the visitors'
// limits. The server says whether they may, on which model, and if not why (`freeDebate` on the tier, t/3697#14); the
// page never works it out. Design's lines, t/3698#5 and #8.

import { createContext, useCallback, useEffect, useRef, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { FREE_POOL_DEBATE_LINES_SIGNED_IN, OWN_KEY_DEBATE_LINES } from '../../bridge/anonLimit';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';
import { MODELS_BY_BACKEND } from '../../hooks/useTaxonomyStore';
import type { FreeDebate, TierInfo } from '../../hooks/useTierInfo';

/** True inside the dialog when the debate would run on our key for a signed-in user: chooses their wording for the locks. */
export const OnFreeKeyContext = createContext(false);

/** The free-key answer, only for a signed-in user whose debate would run on our key. Visitors have their own lines. */
export function freeKeyDebate(tier: TierInfo | null, anonymous: boolean): FreeDebate | null {
  return !anonymous && tier?.level === 'free' && tier.serverProvidedKey === true ? tier.freeDebate ?? null : null;
}

/** Why this user can't start a free debate now, or null when they can. */
export function freeKeyBlockedLine(free: FreeDebate | null): string | null {
  if (!free || free.available) return null;
  switch (free.reason) {
    case 'daily_limit':
    case 'address_limit': return OWN_KEY_DEBATE_LINES.daily;
    case 'region': return OWN_KEY_DEBATE_LINES.region;
    case 'pool_exhausted': return FREE_POOL_DEBATE_LINES_SIGNED_IN.free_pool_exhausted;
    case 'off': return OWN_KEY_DEBATE_LINES.off;
    default:
      getGlobalRecorder()?.record({ type: 'state.change', component: 'new-debate-dialog', level: 'warn', message: 'free debate unavailable with no known reason; showing the off line', data: { reason: String(free.reason) } });
      return OWN_KEY_DEBATE_LINES.off;
  }
}

const modelLabel = (id: string): string => Object.values(MODELS_BY_BACKEND).flat().find(m => m.value === id)?.label ?? id;

/** A line whose "Add your own (Gemini) key" opens Settings at the keys. */
export function OwnKeyLine({ line }: { line: string }) {
  const [before, link, after = ''] = line.split(/(Add your own (?:Gemini )?key)/);
  if (!link) return <>{line}</>;
  return <>{before}<button type="button" className="ndd-start-hint-link" onClick={() => useSettingsDialog.getState().open('apiKeys')}>{link}</button>{after}</>;
}

/** Above Start: that our key and model will be used, or why they can't be. */
export function FreeKeyStartLine({ free }: { free: FreeDebate | null }) {
  const line = free && (freeKeyBlockedLine(free) ?? `This debate will use our free key and ${modelLabel(free.model)}. Add your own key to choose other models.`);
  // The status region stays mounted so the line is announced when the tier arrives.
  return <div role="status">{line && <p className="ndd-start-hint"><OwnKeyLine line={line} /></p>}</div>;
}

/** Call `onClosed` each time the Settings dialog closes: a key may have been added. */
export function useAfterSettings(onClosed: () => void): void {
  const open = useSettingsDialog(s => s.isOpen);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (wasOpen.current && !open) onClosed();
    wasOpen.current = open;
  }, [open, onClosed]);
}

/** What the New debate dialog needs: whether this is a free-key debate, why it can't start, and a counter that moves when
 *  Settings closes so the dialog asks about keys again. */
export function useFreeKey(tier: TierInfo | null, anonymous: boolean, refreshTier: () => void) {
  const [keyCheck, setKeyCheck] = useState(0);
  useAfterSettings(useCallback(() => { refreshTier(); setKeyCheck(n => n + 1); }, [refreshTier]));
  const freeKey = freeKeyDebate(tier, anonymous);
  return { freeKey, keyCheck, blocked: freeKeyBlockedLine(freeKey), quickOnly: anonymous || !!freeKey?.quickTakeOnly };
}
