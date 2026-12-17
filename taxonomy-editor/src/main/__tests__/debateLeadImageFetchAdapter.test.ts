// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2243 (#7492 item 4): the desktop adapter of the lead-image pick's fetch FORWARDS every limit the pick asks for to lib/url-fetch, which does not
// default to them (https only, port 443, redirect cap). The first block fakes fetchUrlForPromptBinary and checks what it is given; the second runs the
// real one and shows an http address, an http redirect target and a non-443 port are refused before any request.

import { describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ real: false, calls: [] as { url: string; opts: Record<string, unknown> }[], reply: null as unknown }));
vi.mock('../../../../lib/url-fetch/fetchUrlForPrompt.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../lib/url-fetch/fetchUrlForPrompt.js')>();
  return {
    ...actual,
    fetchUrlForPromptBinary: (url: string, opts: Record<string, unknown>) => {
      if (h.real) return actual.fetchUrlForPromptBinary(url, opts);
      h.calls.push({ url, opts });
      return Promise.resolve(h.reply);
    },
  };
});
vi.mock('electron', () => ({ ipcMain: { handle: () => undefined } }));
vi.mock('../debateIO.js', () => ({ loadDebateSession: async () => null, saveServerOwnedFields: async () => false, getDebatesDir: (): string => '' }));
vi.mock('../fileIO.js', () => ({ getDataRootPath: (): string => '' }));
vi.mock('../ipc/trustedHandle.js', () => import('./trustedPassThrough.js'));
vi.mock('../../../../lib/flight-recorder/index.js', () => ({ getGlobalRecorder: () => ({ record: () => undefined }) }));

import { guardedLeadImageFetch } from '../ipc/debateLeadImageHandler.js';

const OPTS = { maxBytes: 2 * 1024 * 1024, timeoutMs: 10000, httpsOnly: true, allowedPorts: [443], maxRedirects: 3 } as const;

describe('guardedLeadImageFetch forwards the pick\'s limits', () => {
  it('passes maxBytes, timeoutMs, httpsOnly, allowedPorts and maxRedirects to fetchUrlForPromptBinary, and nothing else', async () => {
    h.real = false; h.calls = [];
    h.reply = { ok: true, bytes: Buffer.from([1, 2]), contentType: 'image/png', finalUrl: 'https://img.example/a.png' };
    const got = await guardedLeadImageFetch('https://img.example/a.png', { ...OPTS, allowedPorts: [443] });
    expect(h.calls).toEqual([{ url: 'https://img.example/a.png', opts: { maxBytes: 2 * 1024 * 1024, timeoutMs: 10000, httpsOnly: true, allowedPorts: [443], maxRedirects: 3 } }]);
    expect(got).toEqual({ ok: true, bytes: new Uint8Array([1, 2]), finalUrl: 'https://img.example/a.png' });
  });

  it('forwards a search fetch\'s zero redirects as zero (not a default)', async () => {
    h.real = false; h.calls = [];
    h.reply = { ok: false, reason: 'timeout' };
    await guardedLeadImageFetch('https://api.openverse.org/v1/images/?q=x', { ...OPTS, maxBytes: 256 * 1024, timeoutMs: 5000, maxRedirects: 0 });
    expect(h.calls[0].opts).toMatchObject({ maxRedirects: 0, httpsOnly: true, allowedPorts: [443] });
  });

  it('keeps the HTTP status of an http-error (t/2412) and passes none when url-fetch reports none', async () => {
    h.real = false;
    h.reply = { ok: false, reason: 'http-error', status: 403 };
    expect(await guardedLeadImageFetch('https://upload.wikimedia.org/a.png', { ...OPTS })).toEqual({ ok: false, reason: 'http-error', status: 403 });
    h.reply = { ok: false, reason: 'timeout' };
    expect(await guardedLeadImageFetch('https://img.example/a.png', { ...OPTS })).toEqual({ ok: false, reason: 'timeout', status: undefined });
  });

  it('turns a refusal into { ok: false, reason }', async () => {
    h.real = false; h.reply = { ok: false, reason: 'protocol-not-allowed' };
    expect(await guardedLeadImageFetch('http://x.example/a.png', { ...OPTS })).toEqual({ ok: false, reason: 'protocol-not-allowed' });
  });
});

describe('with the real url-fetch', () => {
  it.each([['an http address', 'http://img.example/a.png'], ['a port other than 443', 'https://img.example:8443/a.png']])('refuses %s before any request', async (_n, url) => {
    h.real = true;
    expect(await guardedLeadImageFetch(url, { ...OPTS })).toEqual({ ok: false, reason: 'protocol-not-allowed' });
  });
});
