// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Flow spec, 'PowerShell 7 missing': setup and New topic run PowerShell commands, so both say what to install first.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';

const NO_POWERSHELL = 'Topic setup needs PowerShell 7. Install it from Microsoft, then restart this app.';
const POWERSHELL_PAGE = 'https://learn.microsoft.com/powershell/scripting/install/installing-powershell';

/** True only when the app answered that PowerShell 7 is not there (flow spec, 'PowerShell 7 missing'). A check that fails offers the flow:
 *  the step's own command then says what is wrong. */
export function usePowerShellMissing(): boolean {
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.resolve().then(() => api.isPowerShellAvailable()).then(
      present => { if (live) setMissing(present === false); },
      (err: unknown) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'topic-setup', level: 'warn', message: 'Could not check for PowerShell 7', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); },
    );
    return () => { live = false; };
  }, []);
  return missing;
}

export function NeedsPowerShell() {
  return (
    <>
      <p role="alert">{NO_POWERSHELL}</p>
      <button type="button" className="btn btn-primary" onClick={() => void api.openExternal(POWERSHELL_PAGE)}>Open the download page</button>
      <details>
        <summary>How to check</summary>
        <p>Open a terminal and run <code>pwsh -v</code>. It should answer with version 7 or higher.</p>
      </details>
    </>
  );
}
