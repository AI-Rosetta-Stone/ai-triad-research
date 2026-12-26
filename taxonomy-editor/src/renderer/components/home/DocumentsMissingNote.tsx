// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3462 (Design, t/3462#5): the open topic's documents aren't on this computer. Desktop only, not dismissible. The main process
// decides: a topic with no documents yet is never said to be missing them.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import './DocumentsMissingNote.css';

export function DocumentsMissingNote() {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    if (!api.topicList) return;
    let live = true;
    void api.topicList().then(
      list => { if (live) setMissing(list.topics.find(t => t.open)?.documentsMissing === true); },
      (err: unknown) => {
        const e = err as Error;
        getGlobalRecorder()?.record({ type: 'system.error', component: 'home', level: 'warn', message: 'Could not check for the topic\'s documents', error: { name: e.name ?? 'Error', message: String(err), stack: e.stack } });
      },
    );
    return () => { live = false; };
  }, []);
  if (!missing) return null;
  return <p className="home-documents-missing" role="status">This topic&apos;s documents aren&apos;t on this computer, so they can&apos;t be opened here.</p>;
}
