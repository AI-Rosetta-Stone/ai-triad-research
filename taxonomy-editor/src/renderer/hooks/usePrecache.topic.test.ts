// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2177 S2-2 (Platform Architect, t/2177#5): usePrecache caches the default topic's three camp files; on a page under /t/<id>/ it caches nothing and says so once.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook, cleanup } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
vi.mock('./useOnlineStatus', () => ({ useOnlineStatus: () => true, useConnectionType: () => 'wifi' }));

import { BUILTIN_AI_CONTEXT, BUILTIN_AI_MANIFEST, createTopicContext, type TopicManifest } from '@lib/topic/browser';
import { usePrecache } from './usePrecache';
import { __resetPageTopicForTests } from '../lib/siteAddress';

function onPage(pathname: string): void {
  vi.stubEnv('VITE_TARGET', 'web');
  vi.stubGlobal('location', { ...window.location, pathname });
  __resetPageTopicForTests();
}

describe('usePrecache on a topic page (t/2177 S2-2)', () => {
  const fetchMock = vi.fn();
  const cachesOpen = vi.fn();
  beforeEach(() => { record.mockClear(); fetchMock.mockReset(); cachesOpen.mockReset(); vi.stubGlobal('fetch', fetchMock); vi.stubGlobal('caches', { open: cachesOpen }); });
  afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); __resetPageTopicForTests(); });

  it('caches nothing and records one WARN', async () => {
    onPage('/t/energy/');
    const { rerender } = renderHook(() => usePrecache('accelerationist', BUILTIN_AI_CONTEXT));
    rerender();
    await new Promise(r => setTimeout(r, 20));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(cachesOpen).not.toHaveBeenCalled();
    const warns = record.mock.calls.map(c => c[0]).filter(e => e.component === 'precache' && e.level === 'warn');
    expect(warns).toHaveLength(1);
    expect(warns[0].data).toEqual({ topic: 'energy' });
  });

  it('on a page with no topic it starts (checks storage, then asks for the camp files)', async () => {
    onPage('/');
    cachesOpen.mockResolvedValue({ put: vi.fn() });
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    renderHook(() => usePrecache('accelerationist', BUILTIN_AI_CONTEXT));
    await new Promise(r => setTimeout(r, 50));
    expect(record.mock.calls.map(c => c[0]).filter(e => e.component === 'precache' && e.level === 'warn' && /topic prefix/.test(e.message))).toHaveLength(0);
    expect(cachesOpen.mock.calls.length + fetchMock.mock.calls.length).toBeGreaterThan(0);
  });

  it('t/2763: the camp routes it requests are the camps of the topic, not the AI three', async () => {
    onPage('/');
    cachesOpen.mockResolvedValue({ put: vi.fn() });
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    const manifest = JSON.parse(JSON.stringify(BUILTIN_AI_MANIFEST)) as TopicManifest;
    manifest.camps = manifest.camps.map((c, i) => ({ ...c, key: ['grower', 'broker', 'critic'][i], prefix: ['grw', 'brk', 'crt'][i] })) as TopicManifest['camps'];
    renderHook(() => usePrecache(undefined, createTopicContext(manifest, { packRoot: '<test>' })));
    await new Promise(r => setTimeout(r, 80));
    const requested = fetchMock.mock.calls.map(c => String(c[0]));
    expect(requested.some(u => u.endsWith('/api/taxonomy/grower'))).toBe(true);
    expect(requested.some(u => /\/api\/taxonomy\/(accelerationist|safetyist|skeptic)/.test(u))).toBe(false);
  });
});
