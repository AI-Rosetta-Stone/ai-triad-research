// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Settings: the Ollama server URL and its Test button (t/1517, Design docs/ux/remote-ollama.md §1).
// Replaces the API-key row for the Ollama family, which needs no key. The URL saves on blur and on Enter.

import { useEffect, useId, useState } from 'react';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { describeTestResult, hostPort, type ResultLine } from '../store/ollamaPicker';
import { OLLAMA_DEFAULT_URL, SCHEME_ERROR, hasHttpScheme } from '../store/ollamaUrlInput';

interface Props {
  /** Called after a different URL was saved, so the live model list is re-read from it. */
  onSaved: () => void;
}

export default function OllamaServerSection({ onSaved }: Props) {
  const inputId = useId();
  const [url, setUrl] = useState('');
  const [saved, setSaved] = useState(OLLAMA_DEFAULT_URL);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<ResultLine | null>(null);

  useEffect(() => {
    window.electronAPI.getOllamaBaseUrl().then((stored) => {
      setSaved(stored);
      setUrl(stored === OLLAMA_DEFAULT_URL ? '' : stored);
    }).catch((err: unknown) => {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'settings', level: 'warn', message: 'Failed to read the saved Ollama server URL', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
    });
  }, []);

  const commit = async () => {
    const value = url.trim();
    if (value !== '' && !hasHttpScheme(value)) { setUrlError(SCHEME_ERROR); return; }
    setUrlError(null);
    try {
      const stored = await window.electronAPI.setOllamaBaseUrl(value);
      setUrl(stored === OLLAMA_DEFAULT_URL ? '' : stored);
      if (stored !== saved) { setSaved(stored); onSaved(); }
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'settings', level: 'warn', message: 'Failed to save the Ollama server URL', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
      setUrlError(`Couldn't save the server URL: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // "Use default": clear the field and the saved value. A failed save is shown, not swallowed.
  const resetToDefault = async () => {
    setUrl('');
    setResult(null);
    setUrlError(null);
    try {
      await window.electronAPI.setOllamaBaseUrl('');
      if (saved !== OLLAMA_DEFAULT_URL) { setSaved(OLLAMA_DEFAULT_URL); onSaved(); }
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'settings', level: 'warn', message: 'Failed to reset the Ollama server URL', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
      setUrlError(`Couldn't reset the server URL: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const test = async () => {
    const value = url.trim();
    if (value !== '' && !hasHttpScheme(value)) { setUrlError(SCHEME_ERROR); return; }
    setUrlError(null);
    const target = value === '' ? OLLAMA_DEFAULT_URL : value;
    setTesting(true);
    setResult({ tone: 'muted', text: `Testing ${target}…` });
    try {
      setResult(describeTestResult(await window.electronAPI.listOllamaModels(target)));
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'settings', level: 'warn', message: 'Testing the Ollama server failed over IPC', error: { name: (err as Error).name ?? 'Error', message: String(err) } });
      setResult({ tone: 'danger', text: `Can't reach Ollama at ${hostPort(target)}.` });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="settings-key-section">
      <label className="settings-label" htmlFor={inputId}>Ollama server URL</label>
      <div className="settings-key-row">
        <input
          id={inputId}
          type="text"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          className="settings-key-input"
          value={url}
          placeholder={OLLAMA_DEFAULT_URL}
          onChange={(e) => { setUrl(e.target.value); setUrlError(null); setResult(null); }}
          onBlur={() => { void commit(); }}
          onKeyDown={(e) => { if (e.key === 'Enter') void commit(); }}
        />
        <button className="btn btn-sm" onClick={() => { void test(); }} disabled={testing}>
          {testing ? 'Testing…' : 'Test'}
        </button>
      </div>
      <div className="settings-ollama-helper">
        <span>Models are read from this server each time you open a model list. No API key is needed.</span>
        {url.trim() !== '' && url.trim() !== OLLAMA_DEFAULT_URL && (
          <button
            className="settings-link-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => { void resetToDefault(); }}
          >
            Use default
          </button>
        )}
      </div>
      {urlError && <div className="settings-key-error" role="alert">{urlError}</div>}
      <div role="status" aria-live="polite">
        {result && <div className={`settings-state-line settings-state-line--${result.tone}`}>{result.text}</div>}
      </div>
    </div>
  );
}
