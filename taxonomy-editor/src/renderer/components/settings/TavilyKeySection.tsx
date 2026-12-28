// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3613: the Tavily key is not tied to the selected AI backend: it is the backup web search for every fact check.

import { useEffect, useState } from 'react';
import { api } from '@bridge';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { useAuthStatus } from '../../hooks/useAuthStatus';

/** t/3616: the website never uses a signed-out visitor's Tavily key (t/1177), so it isn't offered to them. Unknown counts as signed out. */
export function useTavilyOffered(): boolean {
  const auth = useAuthStatus();
  return import.meta.env.VITE_TARGET !== 'web' || auth?.anonymous === false;
}

export function TavilyKeySection({ refreshTrigger, onSaved }: { refreshTrigger: number; onSaved: () => void }) {
  const [keyInput, setKeyInput] = useState('');
  const [saving, setSaving] = useState(false);
  const [isSet, setIsSet] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const offered = useTavilyOffered();

  useEffect(() => {
    void api.hasApiKey('tavily').then(setIsSet).catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'settings-dialog', level: 'warn', message: 'hasApiKey check failed for tavily', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); });
  }, [refreshTrigger]);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.addApiKey(keyInput.trim(), 'tavily');
      setKeyInput('');
      setIsSet(true);
      onSaved();
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'settings-dialog', level: 'warn', message: 'failed to save the Tavily key', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  if (!offered) return null;

  return (
    <div className="settings-key-section">
      <label className="settings-label" htmlFor="settings-tavily-key">
        Tavily API Key
        {isSet && <span className="settings-key-status"> (set)</span>}
      </label>
      <p className="settings-dialog-tavily-hint">Optional. Backup web search for fact checks, used when there is no Gemini key or its search quota runs out.</p>
      <div className="settings-key-row">
        <input id="settings-tavily-key" type="password" className="settings-key-input" value={keyInput} onChange={(e) => setKeyInput(e.target.value)} placeholder="tvly-..." />
        <button className="btn btn-sm" aria-label="Save Tavily key" onClick={() => void save()} disabled={!keyInput.trim() || saving}>
          {saving ? '...' : 'Save'}
        </button>
      </div>
      {error && <div className="settings-key-error">{error}</div>}
      <div className="settings-dialog-provision-link-wrap">
        <a href="#" className="settings-dialog-provision-link" onClick={(e) => { e.preventDefault(); void api.openExternal('https://app.tavily.com'); }}>Get a key from Tavily</a>
      </div>
    </div>
  );
}
