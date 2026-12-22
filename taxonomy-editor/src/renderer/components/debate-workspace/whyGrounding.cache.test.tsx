// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/2020: the Why tab's own lookup cache is reset (resetWhyLookup, as a new debate or a test does); the shared bridge cache keeps the four files from being fetched again.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook as rtlRenderHook, waitFor } from '@testing-library/react';
import type { TranscriptEntry } from '@lib/debate/types';
import { makeCountingTaxonomy, type CountingTaxonomy } from '../../bridge/__tests__/taxonomyCacheHarness';

import { topicWrapper } from '../../topic/testing';
// t/2778: the Why-tab hooks (whyGrounding) read useTopic(), so every render here runs inside a TopicProvider with the built-in AI context.
const renderHook = ((cb: Parameters<typeof rtlRenderHook>[0], options?: Parameters<typeof rtlRenderHook>[1]) => rtlRenderHook(cb, { ...options, wrapper: topicWrapper() })) as typeof rtlRenderHook;

const h = vi.hoisted(() => ({ load: (() => Promise.resolve(null)) as (pov: string, opts?: { fresh?: boolean }) => Promise<unknown> }));
vi.mock('@bridge', () => ({ api: { loadTaxonomyFile: (pov: string, opts?: { fresh?: boolean }) => h.load(pov, opts) } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn() }) }));

const { useWhyCamps, resetWhyLookup } = await import('./whyGrounding');

const stmt = (id: string): TranscriptEntry =>
  ({ id, timestamp: 't', type: 'statement', speaker: 'accelerationist', content: 'text', taxonomy_refs: [{ node_id: 'acc-beliefs-001', relevance: 'why' }] }) as unknown as TranscriptEntry;

let tax: CountingTaxonomy;
beforeEach(() => { tax = makeCountingTaxonomy(); h.load = tax.loadTaxonomyFile; resetWhyLookup(); });

describe('useWhyCamps through the shared taxonomy cache', () => {
  it('opening the Why tab twice (with the tab lookup reset between) fetches each file once', async () => {
    const transcript = [stmt('e1')];
    const first = renderHook(() => useWhyCamps(transcript));
    await waitFor(() => expect(first.result.current.status).toBe('ready'));
    expect(tax.total()).toBe(4);
    first.unmount();

    resetWhyLookup();
    const second = renderHook(() => useWhyCamps(transcript));
    await waitFor(() => expect(second.result.current.status).toBe('ready'));
    expect(tax.total()).toBe(4);
    expect(tax.gets('accelerationist')).toBe(1);
  });
});
