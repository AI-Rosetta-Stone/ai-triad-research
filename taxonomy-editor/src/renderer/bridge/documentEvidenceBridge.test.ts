// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1425 (feature t/1423): getDocumentEvidence in both bridge implementations, with mocked transport.
// Web: GET /api/documents/<encoded id>/evidence, with includeRejected only when asked. Desktop: delegates to the preload
// entry (ElectronMain, t/1426) and rejects loudly while that entry is absent.

import { describe, it, expect, vi, afterEach } from 'vitest';
import type { DocumentEvidence } from '@lib/claims/documentEvidenceTypes';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => undefined }));

const evidence: DocumentEvidence = { docId: 'doc-1', format: 'claims', runId: 'r1', stanceShipped: false, items: [] };

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe('web-bridge getDocumentEvidence', () => {
  async function call(docId: string, opts?: { includeRejected?: boolean }) {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(evidence), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('./web-bridge');
    const result = await api.getDocumentEvidence(docId, opts);
    const urls = fetchMock.mock.calls.map(c => String(c[0])).filter(u => u.includes('/evidence'));
    return { result, urls, method: (fetchMock.mock.calls.find(c => String(c[0]).includes('/evidence'))?.[1] as RequestInit | undefined)?.method };
  }

  it('GETs the document route and returns the body', async () => {
    const { result, urls, method } = await call('doc-1');
    expect(result).toEqual(evidence);
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/\/api\/documents\/doc-1\/evidence$/);
    expect(method ?? 'GET').toBe('GET');
  });

  it('encodes the id and adds includeRejected only when asked', async () => {
    expect((await call('a b')).urls[0]).toMatch(/\/api\/documents\/a%20b\/evidence$/);
    expect((await call('a/b c')).urls[0]).toMatch(/\/api\/documents\/evidence\?id=a%2Fb%20c$/);
    expect((await call('d', { includeRejected: false })).urls[0]).toMatch(/evidence$/);
    expect((await call('d', { includeRejected: true })).urls[0]).toMatch(/evidence\?includeRejected=1$/);
  });
});

describe('electron-bridge getDocumentEvidence', () => {
  const origWindow = (globalThis as Record<string, unknown>).window;
  afterEach(() => { (globalThis as Record<string, unknown>).window = origWindow; });

  it('delegates to window.electronAPI.getDocumentEvidence with the id and options', async () => {
    const getDocumentEvidence = vi.fn().mockResolvedValue(evidence);
    (globalThis as Record<string, unknown>).window = { electronAPI: { getDocumentEvidence } };
    const { api } = await import('./electron-bridge');
    expect(await api.getDocumentEvidence('doc-1', { includeRejected: true })).toEqual(evidence);
    expect(getDocumentEvidence).toHaveBeenCalledWith('doc-1', { includeRejected: true });
  });

  it('rejects with an ActionableError naming t/1426 while the IPC handler is absent', async () => {
    (globalThis as Record<string, unknown>).window = { electronAPI: {} };
    const { api } = await import('./electron-bridge');
    await expect(api.getDocumentEvidence('doc-1')).rejects.toThrow(/getDocumentEvidence is not installed/);
  });
});
