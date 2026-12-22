// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2789 (Quality, #8222): what a page does when the config has not said which tools its topic offers. A page under /t/<id>/ fails CLOSED (reading only, one WARN), never open to the
// AI Home; the default topic's own address and the desktop app keep today's behaviour (no tools list means every tool).

// @vitest-environment jsdom

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';

const record = vi.fn();
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record }) }));
const cfg = vi.hoisted(() => ({ value: {} as { topic?: { tools: 'all' | string[] } }, initialized: true }));
vi.mock('../lib/clientConfig', () => ({
  getClientConfig: () => cfg.value,
  isClientConfigInitialized: () => cfg.initialized,
  onClientConfigRefresh: () => () => {},
}));
const prefix = vi.hoisted(() => ({ value: null as string | null }));
vi.mock('../lib/siteAddress', () => ({ pageTopic: () => prefix.value }));

const { useOfferedTools, useTopicOffers, offersOnlyReading, offersTool, __resetUnknownToolsWarningForTests } = await import('./useOfferedTools');

describe('useOfferedTools (t/2789)', () => {
  beforeEach(() => { record.mockClear(); __resetUnknownToolsWarningForTests(); cfg.value = {}; cfg.initialized = true; prefix.value = null; vi.stubEnv('VITE_TARGET', 'web'); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it('a topic page whose config names no tools fails closed to reading only, with one WARN', () => {
    prefix.value = 'orchard-trade';
    const { result, rerender } = renderHook(() => useOfferedTools());
    rerender();
    expect(result.current).toEqual({ tools: [], ready: true });
    expect(offersOnlyReading(result.current.tools)).toBe(true);
    expect(record.mock.calls.filter((c) => c[0].level === 'warn')).toHaveLength(1);
  });

  it('a topic page waits while the config has not answered', () => {
    prefix.value = 'orchard-trade';
    cfg.initialized = false;
    expect(renderHook(() => useOfferedTools()).result.current.ready).toBe(false);
  });

  it('a topic page whose config names its tools gets them, with no WARN', () => {
    prefix.value = 'orchard-trade';
    cfg.value = { topic: { tools: ['chat'] } };
    expect(renderHook(() => useOfferedTools()).result.current).toEqual({ tools: ['chat'], ready: true });
    expect(record).not.toHaveBeenCalled();
  });

  it("the default topic's own address, with no tools in its config, keeps every tool (undefined) and does not wait", () => {
    cfg.initialized = false;
    expect(renderHook(() => useOfferedTools()).result.current).toEqual({ tools: undefined, ready: true });
  });

  it('the desktop app keeps every tool', () => {
    vi.stubEnv('VITE_TARGET', 'electron');
    prefix.value = 'orchard-trade';
    expect(renderHook(() => useOfferedTools()).result.current).toEqual({ tools: undefined, ready: true });
  });

  it('offersOnlyReading: an empty list or reading ids only, never all, undefined or a real tool', () => {
    expect(offersOnlyReading([])).toBe(true);
    expect(offersOnlyReading(['taxonomy'])).toBe(true);
    expect(offersOnlyReading('all')).toBe(false);
    expect(offersOnlyReading(undefined)).toBe(false);
    expect(offersOnlyReading(['chat'])).toBe(false);
  });

  it('offersTool: every tool for all and for no list (default topic, desktop), only the named ones for a list (t/2791)', () => {
    expect(offersTool('all', 'edit')).toBe(true);
    expect(offersTool(undefined, 'edit')).toBe(true);
    expect(offersTool(['chat'], 'edit')).toBe(false);
    expect(offersTool(['chat', 'edit'], 'edit')).toBe(true);
    expect(offersTool([], 'edit')).toBe(false);
  });

  it('useTopicOffers: a topic page offers nothing until its config answers, then what the config names (t/2791, Quality on #8226)', () => {
    prefix.value = 'orchard-trade';
    cfg.value = { topic: { tools: ['edit'] } };
    cfg.initialized = false;
    expect(renderHook(() => useTopicOffers('edit')).result.current).toBe(false);
    cfg.initialized = true;
    expect(renderHook(() => useTopicOffers('edit')).result.current).toBe(true);
    expect(renderHook(() => useTopicOffers('chat')).result.current).toBe(false);
  });

  it('useTopicOffers: the default address and the desktop do not wait, and offer every tool', () => {
    cfg.initialized = false;
    expect(renderHook(() => useTopicOffers('edit')).result.current).toBe(true);
  });
});
