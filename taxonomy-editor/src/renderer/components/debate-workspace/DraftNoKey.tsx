// Copyright (c) 2027 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/4019: a saved test opened with no key for its company: testing is off, and it says which key to add.

import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import type { BackendId } from '@lib/ai-client/types';
import { useSettingsDialog } from '../../hooks/useSettingsDialog';

/** Why the run buttons are off: the reason already given (`shut`), else that no key is held for the company. The
 *  author's own Ollama server (`company` null) needs none. A check that fails leaves the buttons on: the run then says why. */
export function useRunKey(company: string | null, backend: string, shut: ReactNode): { runOff: ReactNode; noKey: boolean } {
  const [missing, setMissing] = useState(false);
  // A key added from here is read when Settings closes.
  const settingsOpen = useSettingsDialog(s => s.isOpen);
  useEffect(() => {
    if (!company) { setMissing(false); return; }
    let current = true;
    void Promise.resolve()
      .then(() => api.hasApiKey(backend as BackendId))
      .then(has => { if (current) setMissing(has === false); })
      .catch((err: unknown) => {
        getGlobalRecorder()?.record({ type: 'system.error', component: 'draft-run-key', level: 'warn', message: 'hasApiKey check failed', error: { name: (err as Error).name, message: String(err), stack: (err as Error).stack } });
      });
    return () => { current = false; };
  }, [company, backend, settingsOpen]);
  if (shut || !company || !missing) return { runOff: shut, noKey: false };
  const line = (
    <p role="status" className="dr-foot">
      To test a draft, add {/^[AEIOU]/.test(company) ? 'an' : 'a'} {company} key. <button type="button" className="dp-link" onClick={() => useSettingsDialog.getState().open('apiKeys')}>Add a key</button>
    </p>
  );
  return { runOff: line, noKey: true };
}
