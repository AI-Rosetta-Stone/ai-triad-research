// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

export const NO_WEB_LINKS_LINE = "This installed copy of the app can't read web links. Save the page as a PDF, then add it under Document, or write the op-ed from a topic.";

/** t/3228: under the Web page field, say before Draft that this copy can't read links. Silent while unknown: Draft still refuses with its reason. */
export function WebLinkNote() {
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
  return blocked ? <p className="oped-doc-error" role="status">{NO_WEB_LINKS_LINE}</p> : null;
}
