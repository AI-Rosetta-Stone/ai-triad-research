// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (t/1511 C, Design t/1518 §1): Settings > API Keys, the Ollama row. A "server URL" field (saved to the ollamaBaseUrl preference
// on blur and Enter) and a Test button that lists the server's models. Desktop only: the hosted build never shows this row and the web
// bridge never sends a user-supplied address to the server (HLD §2.6 (a)). Empty means the default server.

import { useEffect, useId, useState } from 'react';
import { api } from '@bridge';
import { OLLAMA_DEFAULT_BASE_URL } from '@lib/ai-client/ollamaUrl';
import { getGlobalRecorder } from '@lib/flight-recorder/index';
import { clearOllamaModelsCache, stripCredentials } from '../../hooks/useAvailableModels';
import './OllamaServerRow.css';

type Result = { tone: 'muted' | 'success' | 'warning' | 'danger'; text: string } | null;

export const OLLAMA_URL_FORMAT_ERROR = 'Enter a full address, such as http://192.168.1.20:11434';
const UNREACHABLE_HELP = ' Check the address, that Ollama is running, and that it listens on the network (OLLAMA_HOST=0.0.0.0).';

/** The address as it will be saved: trimmed, '' for the default, or null when it is not a full http(s) address. */
export function parseOllamaUrlInput(raw: string): string | null {
  const v = raw.trim();
  if (v === '') return '';
  return /^https?:\/\/\S+$/i.test(v) ? v : null;
}

export function OllamaServerRow() {
  const inputId = useId();
  const [value, setValue] = useState('');
  const [saved, setSaved] = useState('');
  const [formatError, setFormatError] = useState(false);
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<Result>(null);

  useEffect(() => {
    let cancelled = false;
    void api.getPreferences().then((p) => {
      const url = (p as { ollamaBaseUrl?: unknown } | null)?.ollamaBaseUrl;
      if (!cancelled && typeof url === 'string') { setValue(url); setSaved(url); }
    }).catch((err) => { getGlobalRecorder()?.record({ type: 'system.error', component: 'OllamaServerRow', level: 'warn', message: 'Could not read the saved Ollama server URL', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } }); });
    return () => { cancelled = true; };
  }, []);

  async function save(next: string): Promise<void> {
    try {
      const prefs = (await api.getPreferences()) ?? { viewMode: 'simple' as const };
      const { ollamaBaseUrl: _old, ...rest } = prefs as Record<string, unknown>;
      await api.setPreferences((next === '' ? rest : { ...rest, ollamaBaseUrl: next }) as Parameters<typeof api.setPreferences>[0]);
      setSaved(next);
      clearOllamaModelsCache(); // the next model list re-reads from the new server
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'OllamaServerRow', level: 'warn', message: 'Saving the Ollama server URL failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      setResult({ tone: 'danger', text: "Couldn't save the server address. Try again." });
    }
  }

  async function commit(): Promise<void> {
    const parsed = parseOllamaUrlInput(value);
    if (parsed === null) { setFormatError(true); return; }
    setFormatError(false);
    setResult(null); // an edited address clears the last result
    if (parsed !== saved) await save(parsed);
  }

  async function test(): Promise<void> {
    const parsed = parseOllamaUrlInput(value);
    if (parsed === null) { setFormatError(true); return; }
    setFormatError(false);
    const shown = stripCredentials(parsed || OLLAMA_DEFAULT_BASE_URL);
    setTesting(true);
    setResult({ tone: 'muted', text: `Testing ${shown}…` });
    try {
      const res = await api.listOllamaModels(parsed || undefined);
      if (res.error) {
        const text = stripCredentials(res.error);
        setResult({ tone: 'danger', text: /^Can't reach/i.test(text) ? `${text.replace(/\.?$/, '.')}${UNREACHABLE_HELP}` : text });
      } else if (res.models.length === 0) {
        setResult({ tone: 'warning', text: 'Connected, but no models are installed on this server.' });
      } else {
        setResult({ tone: 'success', text: `Connected: ${res.models.length} ${res.models.length === 1 ? 'model' : 'models'}.` });
      }
      clearOllamaModelsCache();
    } catch (err) {
      getGlobalRecorder()?.record({ type: 'system.error', component: 'OllamaServerRow', level: 'warn', message: 'Testing the Ollama server failed', error: { name: (err as Error).name ?? 'Error', message: String(err), stack: (err as Error).stack } });
      setResult({ tone: 'danger', text: `Can't reach Ollama at ${shown}.${UNREACHABLE_HELP}` });
    }
    setTesting(false);
  }

  return (
    <div className="settings-key-section ollama-row">
      <label className="settings-label" htmlFor={inputId}>Ollama server URL</label>
      <div className="settings-key-row">
        <input
          id={inputId}
          type="text"
          inputMode="url"
          spellCheck={false}
          autoComplete="off"
          className="settings-key-input"
          value={value}
          placeholder={OLLAMA_DEFAULT_BASE_URL}
          aria-invalid={formatError || undefined}
          aria-describedby={formatError ? `${inputId}-err` : undefined}
          onChange={(e) => { setValue(e.target.value); setFormatError(false); setResult(null); }}
          onBlur={() => void commit()}
          onKeyDown={(e) => { if (e.key === 'Enter') void commit(); }}
        />
        <button type="button" className="btn btn-sm" disabled={testing} onClick={() => void test()}>{testing ? 'Testing…' : 'Test'}</button>
      </div>
      {formatError && <p id={`${inputId}-err`} className="ollama-row-line ollama-tone-danger" role="alert">{OLLAMA_URL_FORMAT_ERROR}</p>}
      <p className="ollama-row-line ollama-row-help">
        Models are read from this server each time you open a model list. No API key is needed.
        {saved !== '' && (
          <> <button type="button" className="ollama-row-link" onClick={() => { setValue(''); setFormatError(false); setResult(null); void save(''); }}>Use default</button></>
        )}
      </p>
      <p className={`ollama-row-line ${result ? `ollama-tone-${result.tone}` : ''}`} role="status" aria-live="polite">{result?.text ?? ''}</p>
    </div>
  );
}
