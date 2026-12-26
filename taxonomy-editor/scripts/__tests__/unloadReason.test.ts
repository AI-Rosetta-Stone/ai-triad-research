// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3505: from a real unsaved edit in the store to the sentence the desktop app shows before it restarts.
// Kept outside src/: it crosses the page and main processes, which may not import each other.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { setWindowReason, workAtRisk } from '../../src/main/runningWork';

vi.mock('@bridge', async (original) => {
  const real = await original<typeof import('@bridge')>();
  return { ...real, api: { ...real.api, setUnloadReason: (r: Parameters<typeof setWindowReason>[1]) => setWindowReason(1, r), setTopicDraftWaiting: vi.fn() } };
});

import { useTaxonomyStore } from '../../src/renderer/hooks/useTaxonomyStore';
import { useDebateStore } from '../../src/renderer/hooks/useDebateStore';
import { installUnloadReasonReport } from '../../src/renderer/navigation/unloadReason';

const node = { id: 'acc-beliefs-001', category: 'Beliefs', label: 'A made-up belief', description: 'Made up.', parent_id: null, children: [], situation_refs: [] };

beforeEach(() => {
  setWindowReason(1, null);
  useTaxonomyStore.setState({ accelerationist: { _schema_version: '1', _doc: '', nodes: [node] } as never, dirty: new Set() });
  useDebateStore.setState({ activeDebateId: null, debateGenerating: null });
});

describe('what a window tells the app it would lose (t/3505)', () => {
  it('names unsaved taxonomy edits once one is made, and stops after they are gone', () => {
    const stop = installUnloadReasonReport(useTaxonomyStore, useDebateStore);
    expect(workAtRisk([1])).toEqual([]);
    useTaxonomyStore.getState().updatePovNode('accelerationist', 'acc-beliefs-001', { label: 'Edited' });
    expect(workAtRisk([1])).toEqual(['There are unsaved taxonomy edits.']);
    useTaxonomyStore.setState({ dirty: new Set() });
    expect(workAtRisk([1])).toEqual([]);
    stop();
  });

  it('adds a running debate, and clears an old answer when a window starts again', () => {
    setWindowReason(1, 'both');
    const stop = installUnloadReasonReport(useTaxonomyStore, useDebateStore);
    expect(workAtRisk([1])).toEqual([]);
    useDebateStore.setState({ activeDebateId: 'made-up', debateGenerating: 'prometheus' as never });
    expect(workAtRisk([1])).toEqual(['A debate is still running.']);
    stop();
  });
});
