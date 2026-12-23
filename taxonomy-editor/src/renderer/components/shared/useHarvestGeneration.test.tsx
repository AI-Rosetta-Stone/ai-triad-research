// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1587 mutation-gate pins (#6755) for useHarvestGeneration: the empty-selection guards, the
// generating flag lifetime, the checked/not-yet-generated filters and the exact error record.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  generateText: vi.fn(),
  record: vi.fn(),
  getState: vi.fn(),
}));
vi.mock('@bridge', () => ({ api: { generateText: h.generateText } }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: h.record }) }));
vi.mock('../../hooks/useDebateStore', () => ({ useDebateStore: { getState: h.getState } }));
vi.mock('../../hooks/useTaxonomyStore', () => ({ getStoredModel: () => 'stored-model' }));

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';
import { useHarvestGeneration } from './useHarvestGeneration';
import { conceptFallbackPatch, conflictFallbackPatch, steelmanFallbackPatch } from './harvestGeneration';

type Any = any;

const conflict = (id: string, over: Record<string, unknown> = {}): Any => ({
  id, point: `Point ${id}`, positions: [{ pover: 'accelerationist', stance: 'for' }], linkedNodes: [], checked: true, warnings: [], ...over,
});
const steelman = (id: string, over: Record<string, unknown> = {}): Any => ({
  id, targetNodeId: 'saf-b-1', targetNodeLabel: 'Target', attackerPov: 'accelerationist', currentSteelman: '', proposedSteelman: '',
  sourceEntryId: 'e1', sourceExcerpt: `Excerpt ${id}`, checked: true, warnings: [], ...over,
});
const concept = (id: string, over: Record<string, unknown> = {}): Any => ({
  id, text: `Concept text ${id}`, suggestedLabel: '', checked: true, warnings: [], ...over,
});

function setup(items: { conflicts?: Any[]; steelmans?: Any[]; concepts?: Any[] }) {
  const setConflicts = vi.fn(); const setSteelmans = vi.fn(); const setConcepts = vi.fn();
  const params = {
    conflicts: items.conflicts ?? [], steelmans: items.steelmans ?? [], concepts: items.concepts ?? [],
    setConflicts, setSteelmans, setConcepts, allNodeIds: new Set<string>(), existingLabels: new Set<string>(), camps: BUILTIN_AI_CONTEXT,
  };
  const view = renderHook(() => useHarvestGeneration(params));
  return { ...view, setConflicts, setSteelmans, setConcepts };
}

beforeEach(() => {
  vi.clearAllMocks();
  h.getState.mockReturnValue({ debateModel: 'debate-model' });
  h.generateText.mockResolvedValue({ text: '' });
});

describe('useHarvestGeneration guards and flags (t/1587)', () => {
  it('reads no model and calls nothing when no steelman is checked and ungenerated', async () => {
    const { result } = setup({ steelmans: [steelman('s1', { checked: false }), steelman('s2', { proposedSteelman: 'done' })] });
    await act(async () => { result.current.generateAll(); });
    expect(h.getState).not.toHaveBeenCalled();
    expect(h.generateText).not.toHaveBeenCalled();
    expect(result.current.generating).toBe(false);
  });

  it('clears the generating flag after steelman condensation finishes', async () => {
    let release: (v: { text: string }) => void = () => {};
    h.generateText.mockImplementation(() => new Promise(r => { release = r; }));
    const { result } = setup({ steelmans: [steelman('s1')] });
    await act(async () => { result.current.generateAll(); });
    expect(result.current.generating).toBe(true);
    await act(async () => { release({ text: '' }); });
    await waitFor(() => expect(result.current.generating).toBe(false));
  });

  it('clears the generating flag after the steelman call fails too', async () => {
    h.generateText.mockRejectedValue(new Error('boom'));
    const { result, setSteelmans } = setup({ steelmans: [steelman('s1')] });
    await act(async () => { result.current.generateAll(); });
    await waitFor(() => expect(result.current.generating).toBe(false));
    expect(setSteelmans).toHaveBeenCalledTimes(1);
  });

  it('processes a concept only when it is checked AND has no suggested label', async () => {
    const { result } = setup({ concepts: [
      concept('c-unchecked', { checked: false }),
      concept('c-labelled', { suggestedLabel: 'Already' }),
      concept('c-both-off', { checked: false, suggestedLabel: 'Already' }),
    ] });
    await act(async () => { result.current.generateAll(); });
    expect(h.generateText).not.toHaveBeenCalled();
    expect(h.getState).not.toHaveBeenCalled();
  });

  it('processes exactly the checked, unlabelled concepts, with the debate model', async () => {
    const { result, setConcepts } = setup({ concepts: [concept('c1'), concept('c2', { checked: false }), concept('c3', { suggestedLabel: 'X' })] });
    await act(async () => { result.current.generateAll(); });
    await waitFor(() => expect(setConcepts).toHaveBeenCalledTimes(1));
    expect(h.generateText).toHaveBeenCalledTimes(1);
    expect(h.generateText.mock.calls[0][1]).toBe('debate-model');
  });

  it('falls back to the stored model when the debate has none', async () => {
    h.getState.mockReturnValue({ debateModel: '' });
    const { result } = setup({ concepts: [concept('c1')] });
    await act(async () => { result.current.generateAll(); });
    await waitFor(() => expect(h.generateText).toHaveBeenCalledTimes(1));
    expect(h.generateText.mock.calls[0][1]).toBe('stored-model');
  });
});

describe('useHarvestGeneration error records (t/1587)', () => {
  const lastRecord = () => h.record.mock.calls.at(-1)![0];

  it('records conflict failures exactly and applies the fallback patch', async () => {
    const err = new TypeError('bad reply');
    h.generateText.mockRejectedValue(err);
    const item = conflict('k1');
    const { result, setConflicts } = setup({ conflicts: [item] });
    await act(async () => { result.current.generateAll(); });
    await waitFor(() => expect(h.record).toHaveBeenCalled());
    expect(h.record).toHaveBeenCalledTimes(1);
    expect(lastRecord()).toEqual({
      type: 'system.error', component: 'harvest-dialog', level: 'error',
      message: 'AI conflict description generation failed',
      error: { name: 'TypeError', message: String(err), stack: err.stack },
    });
    expect(setConflicts.mock.calls[0][0]([item, conflict('other')])[0]).toEqual({ ...item, ...conflictFallbackPatch(item) });
    expect(setConflicts.mock.calls[0][0]([item, conflict('other')])[1]).toEqual(conflict('other'));
  });

  it('uses the Error name fallback when the rejection has no name (conflict)', async () => {
    h.generateText.mockRejectedValue({ message: 'plain object' });
    const { result } = setup({ conflicts: [conflict('k1')] });
    await act(async () => { result.current.generateAll(); });
    await waitFor(() => expect(h.record).toHaveBeenCalled());
    expect(lastRecord().error.name).toBe('Error');
  });

  it('records steelman failures exactly and applies the fallback patch', async () => {
    const err = new RangeError('cut off');
    h.generateText.mockRejectedValue(err);
    const item = steelman('s1');
    const { result, setSteelmans } = setup({ steelmans: [item] });
    await act(async () => { result.current.generateAll(); });
    await waitFor(() => expect(h.record).toHaveBeenCalled());
    expect(lastRecord()).toEqual({
      type: 'system.error', component: 'harvest-dialog', level: 'error',
      message: 'AI steelman condensation failed',
      error: { name: 'RangeError', message: String(err), stack: err.stack },
    });
    expect(setSteelmans.mock.calls[0][0]([item])[0]).toEqual({ ...item, ...steelmanFallbackPatch(item) });
  });

  it('records concept failures exactly (level error) and applies the fallback patch', async () => {
    const err = new SyntaxError('no json');
    h.generateText.mockRejectedValue(err);
    const item = concept('c1');
    const { result, setConcepts } = setup({ concepts: [item] });
    await act(async () => { result.current.generateAll(); });
    await waitFor(() => expect(h.record).toHaveBeenCalled());
    expect(lastRecord()).toEqual({
      type: 'system.error', component: 'harvest-dialog', level: 'error',
      message: 'AI concept proposal generation failed',
      error: { name: 'SyntaxError', message: String(err), stack: err.stack },
    });
    expect(setConcepts.mock.calls[0][0]([item])[0]).toEqual({ ...item, ...conceptFallbackPatch(item) });
  });

  it('uses the Error name fallback for steelman and concept rejections without a name', async () => {
    h.generateText.mockRejectedValue({ message: 'plain object' });
    const { result } = setup({ steelmans: [steelman('s1')], concepts: [concept('c1')] });
    await act(async () => { result.current.generateAll(); });
    await waitFor(() => expect(h.record).toHaveBeenCalledTimes(2));
    expect(h.record.mock.calls.map(c => c[0].error.name)).toEqual(['Error', 'Error']);
  });
});
