// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3469 (Design p/590#10): an installed copy cannot create or set up a topic, so New topic and the setup card say so up front.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

/** True only when the app answered that this copy is installed. A check that fails offers the flow: the command then says what is wrong. */
export function useSetupSourceOnly(): boolean {
  const [sourceOnly, setSourceOnly] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => api.isTopicSetupSourceOnly()).then(
      answer => { if (live) setSourceOnly(answer === true); },
      (err: unknown) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-setup', level: 'warn', message: 'Could not check whether this copy can set up topics', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); },
    );
    return () => { live = false; };
  }, []);
  return sourceOnly;
}

export function SourceOnlyNotice() {
  return (
    <p role="alert">
      This installed app can&apos;t create or set up topics yet. To do that, run <code>Show-TaxonomyEditor -Dev</code> in PowerShell, which starts the app from its source code.
    </p>
  );
}
