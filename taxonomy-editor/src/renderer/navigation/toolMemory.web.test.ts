// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// Mutation pins (Quality, t/1936): the web build keeps the tool memory in sessionStorage across a Reload of the same window. The other
// toolMemory test file runs as the electron build (VITE_TARGET is not 'web'), so it cannot see load/save; here the module is imported with the flag on.

// @vitest-environment jsdom

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

type Mem = typeof import('./toolMemory');

async function loadWeb(): Promise<Mem> {
  vi.resetModules();
  vi.stubEnv('VITE_TARGET', 'web');
  return import('./toolMemory');
}

describe('toolMemory persistence (web build)', () => {
  beforeEach(() => { sessionStorage.clear(); });
  afterEach(() => { vi.unstubAllEnvs(); sessionStorage.clear(); });

  it('the flag is on in this file (guards the pins below against a silently electron-flavoured module)', async () => {
    const m = await loadWeb();
    m.recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' }, 1234);
    expect(sessionStorage.getItem('tool_memory_v1')).not.toBeNull();
  });

  it('saves tools, variants and owners to sessionStorage on every change', async () => {
    const m = await loadWeb();
    m.recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' }, 1234);
    m.setLastVariant('chat', 'community');
    m.bindToolMemoryOwner('user', 'u-1');
    const stored = JSON.parse(sessionStorage.getItem('tool_memory_v1')!);
    expect(stored.tools.debate).toMatchObject({ placeKey: 'debate:abc', openedAt: 1234 });
    expect(stored.variants).toEqual({ chat: 'community' });
    expect(stored.owners).toEqual({ user: 'u-1' });
  });

  it('a fresh module (a Reload of the same window) loads the stored state', async () => {
    const first = await loadWeb();
    first.recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' }, 1234);
    first.setLastVariant('chat', 'community');
    first.bindToolMemoryOwner('user', 'u-1');
    const second = await loadWeb();
    second.__reloadToolMemoryForTest();
    expect(second.getToolState('debate')).toMatchObject({ placeKey: 'debate:abc', openedAt: 1234 });
    expect(second.getLastVariant('chat')).toBe('community');
  });

  it('unreadable stored state starts empty instead of throwing', async () => {
    sessionStorage.setItem('tool_memory_v1', '{not json');
    const m = await loadWeb();
    m.__reloadToolMemoryForTest();
    expect(m.getToolState('debate')).toBeUndefined();
  });

  it('an absent key loads nothing', async () => {
    const m = await loadWeb();
    m.__reloadToolMemoryForTest();
    expect(m.getToolState('debate')).toBeUndefined();
  });

  it('clearToolMemory removes the stored copy', async () => {
    const m = await loadWeb();
    m.recordPlace({ path: '/debate/abc', placeKey: 'debate:abc', label: 'Debate: A' }, 1234);
    expect(sessionStorage.getItem('tool_memory_v1')).not.toBeNull();
    m.__resetToolMemoryForTest();
    expect(sessionStorage.getItem('tool_memory_v1')).toBeNull();
  });
});
