// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1517: the Ollama picker states and the Settings Test line, with Design's exact copy (docs/ux/remote-ollama.md).
import { describe, expect, it } from 'vitest';
import { OLLAMA_DEFAULT_BASE_URL } from '../../../../lib/ai-client/ollamaUrl';
import { OLLAMA_DEFAULT_URL, hasHttpScheme } from './ollamaUrlInput';
import { describeTestResult, hostPort, modelNameFromId, ollamaPickerView, origin, type PickerInput } from './ollamaPicker';

const HOST = 'http://192.168.1.20:11434';
const live = [
  { id: 'ollama:aaaaaaaa:qwen3:8b', apiModelId: 'qwen3:8b', label: 'qwen3:8b (8B) Q4_K_M' },
  { id: 'ollama:aaaaaaaa:llama3.1:70b', apiModelId: 'llama3.1:70b', label: 'llama3.1:70b (70B)' },
];
const base: PickerInput = { status: 'loaded', baseUrl: HOST, live, error: null, staticModels: [{ value: 'ollama-static', label: 'Static one' }], current: 'ollama:aaaaaaaa:qwen3:8b' };

describe('the renderer default URL is the lib default', () => {
  it('matches OLLAMA_DEFAULT_BASE_URL', () => expect(OLLAMA_DEFAULT_URL).toBe(OLLAMA_DEFAULT_BASE_URL));
  it('hasHttpScheme accepts only http(s)', () => {
    expect(hasHttpScheme(' http://x:1 ')).toBe(true);
    expect(hasHttpScheme('HTTPS://x')).toBe(true);
    expect(hasHttpScheme('192.168.1.20:11434')).toBe(false);
    expect(hasHttpScheme('ftp://x')).toBe(false);
  });
});

describe('hostPort and modelNameFromId', () => {
  it('shows host and port only, never credentials or a path', () => {
    expect(hostPort('http://user:pw@192.168.1.20:11434/x/y')).toBe('192.168.1.20:11434');
    expect(hostPort('not a url with user:pw@host/path')).toBe('host');
  });
  it('a URL that does not parse never echoes its credentials, even a password with a slash (t/1612)', () => {
    for (const url of ['http://user:pa/ss@host.example:99999999/x', 'http://user:secret@host.example:99999999']) {
      expect(hostPort(url)).toBe('host.example:99999999');
      expect(origin(url)).toBe('host.example:99999999');
      expect(hostPort(url)).not.toMatch(/user|pa|ss|secret/);
    }
  });
  it('the unparsed fallback keeps only host:port: last @, query, fragment, other schemes (t/1612)', () => {
    const cases: Array<[string, string]> = [
      ['http://user:p@ss@host.example:99999999/x', 'host.example:99999999'],            // a password containing @
      ['http://user:pw@host.example:99999999?token=abc', 'host.example:99999999'],       // query dropped
      ['http://user:pw@host.example:99999999#frag', 'host.example:99999999'],            // fragment dropped
      ['http://user:pw@host.example:99999999/a/b?x=1#y', 'host.example:99999999'],       // path, query and fragment
      ['ftp://user:pw@host.example:99999999/f', 'host.example:99999999'],                // another special scheme
      ['custom+scheme://user:pw@host.example:99999999', 'host.example:99999999'],        // a non-http scheme
      ['ftp://host.example:99999999/x', 'host.example:99999999'],                        // a non-http scheme, no credentials (the scheme strip is not limited to http)
      ['http://host.example:99999999', 'host.example:99999999'],                         // http, no credentials
      ['http://user:pw#x?y@host.example:99999999', 'host.example:99999999'],             // a password containing # and ?
      ['http://user:p@s:s@host.example:99999999/a?b', 'host.example:99999999'],          // several @ in the credentials
    ];
    for (const [url, want] of cases) {
      expect(hostPort(url), url).toBe(want);
      expect(origin(url), url).toBe(want);
    }
  });
  it('origin gives scheme, host and port for a URL that parses', () => {
    expect(origin('http://user:pw@192.168.1.20:11434/x/y')).toBe('http://192.168.1.20:11434');
  });
  it('strips the overlay prefix and leaves other ids', () => {
    expect(modelNameFromId('ollama:bd38822b:llama3.1:8b')).toBe('llama3.1:8b');
    expect(modelNameFromId('gemini-3.6-flash')).toBe('gemini-3.6-flash');
  });
});

describe('describeTestResult (Design §1)', () => {
  const ok = (n: number) => ({ baseUrl: HOST, models: Array.from({ length: n }, (_, i) => ({ id: `ollama:a:m${i}`, apiModelId: `m${i}`, label: `m${i}` })) });
  it('OK, plural and singular', () => {
    expect(describeTestResult(ok(7))).toEqual({ tone: 'success', text: 'Connected: 7 models.' });
    expect(describeTestResult(ok(1))).toEqual({ tone: 'success', text: 'Connected: 1 model.' });
  });
  it('OK with none', () => {
    expect(describeTestResult(ok(0))).toEqual({ tone: 'warning', text: 'Connected, but no models are installed on this server.' });
  });
  it('unreachable names host and port, the reason and the network hint, not the scheme', () => {
    const r = describeTestResult({ baseUrl: HOST, models: [], error: `Can't reach Ollama at ${HOST}: connection refused` });
    expect(r.tone).toBe('danger');
    expect(r.text).toBe("Can't reach Ollama at 192.168.1.20:11434: connection refused. Check the address, that Ollama is running, and that it listens on the network (OLLAMA_HOST=0.0.0.0).");
  });
  it('a timeout reads as no answer', () => {
    expect(describeTestResult({ baseUrl: HOST, models: [], error: `Can't reach Ollama at ${HOST}: The operation was aborted due to timeout` }))
      .toEqual({ tone: 'danger', text: 'No answer from 192.168.1.20:11434.' });
  });
  it('not Ollama', () => {
    expect(describeTestResult({ baseUrl: HOST, models: [], error: 'x', notOllama: true }))
      .toEqual({ tone: 'danger', text: "http://192.168.1.20:11434 answered, but it doesn't look like Ollama (no model list)." });
  });
  it('any other error (an HTTP status) is shown as it is', () => {
    expect(describeTestResult({ baseUrl: HOST, models: [], error: `Ollama at ${HOST} answered /api/tags with HTTP 404` }).text).toBe(`Ollama at ${HOST} answered /api/tags with HTTP 404`);
  });
  it('a long reason is cut, not dumped', () => {
    const r = describeTestResult({ baseUrl: HOST, models: [], error: `Can't reach Ollama at ${HOST}: ${'x'.repeat(500)}` });
    expect(r.text.length).toBeLessThan(330);
  });
});

describe('ollamaPickerView (Design §2)', () => {
  it('Loading and idle: one disabled option, polite status line', () => {
    for (const status of ['loading', 'idle'] as const) {
      const v = ollamaPickerView({ ...base, status });
      expect(v).toMatchObject({ disabled: true, options: [{ value: '', label: 'Loading models…' }], line: { text: 'Reading models from 192.168.1.20:11434…', role: 'status' }, offerSetUrl: false });
    }
  });
  it('Loading before any answer has no URL yet, and says "the Ollama server" instead of a blank host', () => {
    expect(ollamaPickerView({ ...base, status: 'loading', baseUrl: '' }).line?.text).toBe('Reading models from the Ollama server…');
  });
  it('Error: disabled, alert line with the reason, offers Set the server URL', () => {
    const v = ollamaPickerView({ ...base, status: 'error', error: `Can't reach Ollama at ${HOST}: connection refused` });
    expect(v).toMatchObject({ disabled: true, options: [{ value: '', label: "Ollama isn't reachable" }], offerSetUrl: true, line: { text: "Can't reach Ollama at 192.168.1.20:11434: connection refused.", role: 'alert' } });
  });
  it('the error line takes the danger tone (Design, p/426#8); Loading, Empty and the stale-model line stay muted', () => {
    expect(ollamaPickerView({ ...base, status: 'error', error: `Can't reach Ollama at ${HOST}: refused` }).line?.tone).toBe('danger');
    expect(ollamaPickerView({ ...base, status: 'loading' }).line?.tone).toBe('muted');
    expect(ollamaPickerView({ ...base, status: 'empty', live: [] }).line?.tone).toBe('muted');
    expect(ollamaPickerView({ ...base, current: 'ollama:aaaaaaaa:gone:1b' }).line?.tone).toBe('muted');
  });
  it('a server that answers but is not Ollama reads "Not an Ollama server", with the scheme in the line (Design, p/426#8)', () => {
    const v = ollamaPickerView({ ...base, status: 'error', error: 'x', notOllama: true });
    expect(v).toMatchObject({
      disabled: true,
      options: [{ value: '', label: 'Not an Ollama server' }],
      offerSetUrl: true,
      line: { text: "http://192.168.1.20:11434 answered, but it doesn't look like Ollama (no model list).", role: 'alert', tone: 'danger' },
    });
  });
  it("'Ollama isn't reachable' stays for refused, timeout and not-found", () => {
    for (const error of [`Can't reach Ollama at ${HOST}: connection refused`, `Can't reach Ollama at ${HOST}: The operation was aborted due to timeout`, `Ollama at ${HOST} answered /api/tags with HTTP 404`]) {
      expect(ollamaPickerView({ ...base, status: 'error', error }).options[0].label, error).toBe("Ollama isn't reachable");
    }
  });
  it('Empty: disabled, tells how to pull a model', () => {
    const v = ollamaPickerView({ ...base, status: 'empty', live: [] });
    expect(v).toMatchObject({ disabled: true, options: [{ value: '', label: 'No models installed' }], line: { text: 'No models on 192.168.1.20:11434. Pull one with “ollama pull <name>” on that machine, then refresh.', role: 'status' } });
  });
  it('Loaded: registry entries first, then live models sorted by name; enabled; no line', () => {
    const v = ollamaPickerView(base);
    expect(v.options.map((o) => o.value)).toEqual(['ollama-static', 'ollama:aaaaaaaa:llama3.1:70b', 'ollama:aaaaaaaa:qwen3:8b']);
    expect(v).toMatchObject({ disabled: false, line: null, value: 'ollama:aaaaaaaa:qwen3:8b', offerSetUrl: false });
  });
  it('a saved model that is not on this server stays visible, flagged, with a line', () => {
    const v = ollamaPickerView({ ...base, current: 'ollama:aaaaaaaa:gone:1b' });
    expect(v.options[0]).toEqual({ value: 'ollama:aaaaaaaa:gone:1b', label: 'gone:1b (not on this server)' });
    expect(v.value).toBe('ollama:aaaaaaaa:gone:1b');
    expect(v.line).toEqual({ text: "That model isn't on 192.168.1.20:11434. Pick another.", role: 'status', tone: 'muted' });
    expect(v.options).toHaveLength(4);
  });
});
