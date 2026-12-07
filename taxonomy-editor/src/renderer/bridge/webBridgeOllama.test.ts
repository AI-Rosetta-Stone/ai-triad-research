// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1514 (PI D-70 (a)): Ollama server choice is desktop and PowerShell only. The web build must never send a user-supplied Ollama
// address to the server (server-side request forgery risk, HLD §2.6): listOllamaModels makes no request at all, and says why.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn(), intern: (_ns: string, v: string) => v }) }));

describe('web-bridge listOllamaModels (D-70 (a))', () => {
  const fetchMock = vi.fn();
  beforeEach(() => { vi.resetModules(); fetchMock.mockReset().mockResolvedValue(new Response('{}', { status: 200 })); vi.stubGlobal('fetch', fetchMock); });
  afterEach(() => vi.unstubAllGlobals());

  it('returns a desktop-only error and sends nothing, whatever address it is given', async () => {
    const { api } = await import('./web-bridge');
    for (const url of [undefined, 'http://192.168.1.20:11434', 'http://169.254.169.254/latest/meta-data', 'https://evil.example/api/tags']) {
      const res = await api.listOllamaModels(url);
      expect(res.models).toEqual([]);
      expect(res.error).toMatch(/desktop app only/);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('the address never appears in any request the bridge makes for it', async () => {
    const { api } = await import('./web-bridge');
    await api.listOllamaModels('http://10.1.2.3:11434');
    const sent = fetchMock.mock.calls.map((c) => `${String(c[0])} ${JSON.stringify(c[1] ?? {})}`).join('\n');
    expect(sent).not.toContain('10.1.2.3');
  });
});
