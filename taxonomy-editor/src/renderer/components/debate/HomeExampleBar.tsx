// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1192 (Design t/1192#2 item 6): a one-line, dismissible bar at the top of the featured debate, shown only when the reader
// opened it from the Home link (?from=home) and only for that debate: 'You are viewing an example. Now ask your own question'
// with a button to Ask a Question. Dismissed for the session.

import { useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { usePreferencesStore } from '../../store/preferencesStore';
import { HOME_REPLAY_DEBATE_ID, openedFromHome, clearOpenedFromHome } from '../homeReplay';
import './HomeExampleBar.css';

export const HOME_EXAMPLE_DISMISSED_KEY = 'aitriad.homeExampleBar.dismissed.v1';

function readDismissed(): boolean {
  try {
    return sessionStorage.getItem(HOME_EXAMPLE_DISMISSED_KEY) === '1';
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'home-example-bar', level: 'warn',
      message: 'sessionStorage unreadable; showing the example bar (WARN: fallback to show)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
    return false;
  }
}

function writeDismissed(): void {
  try {
    sessionStorage.setItem(HOME_EXAMPLE_DISMISSED_KEY, '1');
  } catch (err) {
    getGlobalRecorder()?.record({
      type: 'system.error', component: 'home-example-bar', level: 'warn',
      message: 'sessionStorage unwritable; the example bar will show again on reload (WARN: fallback)',
      error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack },
    });
  }
}

interface HomeExampleBarProps {
  /** The community debate being shown. */
  debateId: string;
  /** window.location.search: the bar shows only when it carries from=home. */
  search: string;
  onAsk: () => void;
}

export function HomeExampleBar({ debateId, search, onAsk }: HomeExampleBarProps) {
  const [dismissed, setDismissed] = useState(readDismissed);
  const advanced = usePreferencesStore(state => state.viewMode) === 'advanced'; // t/1283 (D-20): no Ask in Simple view
  if (dismissed || debateId !== HOME_REPLAY_DEBATE_ID || !openedFromHome(search)) return null;
  return (
    <div className="home-example-bar" role="note">
      <span className="home-example-bar-text">{advanced ? 'You are viewing an example. Now ask your own question.' : 'You are viewing an example. Try another debate, or open Chat, Op-Ed Studies or the Taxonomy.'}</span>
      {advanced && <button type="button" className="btn btn-secondary home-example-bar-ask" onClick={onAsk}>Ask a question</button>}
      <button
        type="button"
        className="home-example-bar-dismiss"
        aria-label="Dismiss example notice"
        onClick={() => { writeDismissed(); clearOpenedFromHome(); setDismissed(true); }}
      >
        &times;
      </button>
    </div>
  );
}
