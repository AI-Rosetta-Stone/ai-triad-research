// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export const NO_WEB_LINKS_LINE = "This installed copy of the app can't read web links. Save the page as a PDF, then add it under Document, or write the op-ed from a topic.";
export const WEB_LINK_NOTE_ID = 'oped-web-link-note';

/** t/3228: true once this copy is known not to read web links. While unknown, false: Draft still refuses with its reason. */
export function useWebLinksBlocked(): boolean {
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    let live = true;
    Promise.resolve()
      .then(() => api.canReadWebLinks())
      .then(can => { if (live && can === false) setBlocked(true); })
      .catch((err: unknown) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'oped-new-dialog', level: 'warn', message: 'canReadWebLinks check failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      });
    return () => { live = false; };
  }, []);
  return blocked;
}

/** A copy that can't read links turns Draft off for Web page. The note under the field is the reason, so no second line. */
export function useWebLinkGate(gate: { canStart: boolean; startReason: string | undefined }, sourceMode: string) {
  const linksBlocked = useWebLinksBlocked() && sourceMode === 'web';
  return linksBlocked ? { canStart: false, startReason: undefined, linksBlocked } : { ...gate, linksBlocked };
}

export function draftDescribedBy(linksBlocked: boolean, startReason: string | undefined): string | undefined {
  if (linksBlocked) return WEB_LINK_NOTE_ID;
  return startReason ? 'oped-start-reason' : undefined;
}

/** Neutral, not an error box: nothing has failed yet (Design t/3228#4). */
export function WebLinkNote() {
  return <p className="oped-web-link-note" id={WEB_LINK_NOTE_ID} role="status">{NO_WEB_LINKS_LINE}</p>;
}
