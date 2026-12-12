// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1882 (t/1576): the recorder helpers' whole job is the record() call, so each helper's event (type, component, level, message, data) is pinned exactly.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useTaxonomyStore } from '../../useTaxonomyStore';
import {
  recordApplyEditCalled, recordEditNotFound, recordEditSaveFailure,
  recordApplyProposalStart, recordProposalFailure, recordProposalSaveFailure, formatSaveError, ensureEdgesFileLoaded,
} from '../slices/reflectionApplyRecords';

const { mockRecord } = vi.hoisted(() => ({ mockRecord: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: mockRecord }) }));

beforeEach(() => { mockRecord.mockReset(); });

describe('reflectionApplyRecords recorder events', () => {
  it('recordApplyEditCalled records an info state.change with the edit fields', () => {
    recordApplyEditCalled('acc', 2, { edit_type: 'revise', node_id: 'acc-beliefs-001' } as never, true);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith({ type: 'state.change', component: 'reflection-edit', level: 'info', message: 'applyReflectionEdit.called', data: { pover: 'acc', editIndex: 2, edit_type: 'revise', node_id: 'acc-beliefs-001', hasOverrides: true } });
  });

  it('recordApplyEditCalled tolerates a missing edit', () => {
    recordApplyEditCalled('saf', 0, undefined, false);
    expect(mockRecord.mock.calls[0][0].data).toEqual({ pover: 'saf', editIndex: 0, edit_type: undefined, node_id: undefined, hasOverrides: false });
  });

  it('recordEditNotFound records a warn state.error and returns the refusal', () => {
    expect(recordEditNotFound('skp', 3)).toEqual({ ok: false, error: 'Edit not found' });
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith({ type: 'state.error', component: 'reflection-edit', level: 'warn', message: 'applyReflectionEdit.result', data: { ok: false, error: 'Edit not found', pover: 'skp', editIndex: 3 } });
  });

  it('recordEditSaveFailure records an error state.error with duration and returns the formatted error', () => {
    const r = recordEditSaveFailure('Save failed', { label: 'required' }, 'acc', 1, 42);
    expect(r).toEqual({ ok: false, error: 'Save failed\n• label: required' });
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith({ type: 'state.error', component: 'reflection-edit', level: 'error', message: 'applyReflectionEdit.result', data: { ok: false, error: 'Save failed', validationErrors: { label: 'required' }, pover: 'acc', editIndex: 1, duration_ms: 42 } });
  });

  it('recordApplyProposalStart records an info state.change with the proposal summary and edge-file flag', () => {
    useTaxonomyStore.setState({ edgesFile: null } as never);
    recordApplyProposalStart('acc', 4, { category: 'Beliefs', proposed_edges: [{}, {}] } as never);
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith({ type: 'state.change', component: 'reflection-proposal', level: 'info', message: 'applyReflectionProposal.start', data: { pover: 'acc', proposalIndex: 4, category: 'Beliefs', edgeCount: 2, edgesFileLoaded: false } });
    mockRecord.mockReset();
    useTaxonomyStore.setState({ edgesFile: { edges: [] } } as never);
    recordApplyProposalStart('acc', 4, undefined);
    expect(mockRecord.mock.calls[0][0].data).toEqual({ pover: 'acc', proposalIndex: 4, category: undefined, edgeCount: undefined, edgesFileLoaded: true });
  });

  it.each(['warn', 'error'] as const)('recordProposalFailure records a %s state.error and returns the caller error, not the recorded text', (level) => {
    expect(recordProposalFailure(level, 'recorded text', 'shown text', 'saf', 5)).toEqual({ ok: false, error: 'shown text' });
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith({ type: 'state.error', component: 'reflection-proposal', level, message: 'applyReflectionProposal.result', data: { ok: false, error: 'recorded text', pover: 'saf', proposalIndex: 5 } });
  });

  it('recordProposalSaveFailure records an error state.error with duration and returns the formatted error', () => {
    const r = recordProposalSaveFailure('Boom', undefined, 'skp', 6, 7);
    expect(r).toEqual({ ok: false, error: 'Boom' });
    expect(mockRecord).toHaveBeenCalledTimes(1);
    expect(mockRecord).toHaveBeenCalledWith({ type: 'state.error', component: 'reflection-proposal', level: 'error', message: 'applyReflectionProposal.result', data: { ok: false, error: 'Boom', validationErrors: undefined, pover: 'skp', proposalIndex: 6, duration_ms: 7 } });
  });

  it('formatSaveError joins each validation error as a bullet line and omits them when empty', () => {
    expect(formatSaveError('E', { a: 'x', b: 'y' })).toBe('E\n• a: x\n• b: y');
    expect(formatSaveError('E', {})).toBe('E');
    expect(formatSaveError('E', null)).toBe('E');
  });
});

describe('ensureEdgesFileLoaded', () => {
  it('returns the loaded edges file without calling loadEdges', async () => {
    const file = { edges: [] };
    const loadEdges = vi.fn();
    useTaxonomyStore.setState({ edgesFile: file, loadEdges } as never);
    expect(await ensureEdgesFileLoaded()).toBe(file);
    expect(loadEdges).not.toHaveBeenCalled();
  });

  it('loads the edges once when none are present and returns what the load stored', async () => {
    const file = { edges: [{ id: 'e' }] };
    const loadEdges = vi.fn(async () => { useTaxonomyStore.setState({ edgesFile: file } as never); });
    useTaxonomyStore.setState({ edgesFile: null, loadEdges } as never);
    expect(await ensureEdgesFileLoaded()).toBe(file);
    expect(loadEdges).toHaveBeenCalledTimes(1);
  });

  it('returns null when the load leaves no edges file', async () => {
    const loadEdges = vi.fn(async () => undefined);
    useTaxonomyStore.setState({ edgesFile: null, loadEdges } as never);
    expect(await ensureEdgesFileLoaded()).toBeNull();
    expect(loadEdges).toHaveBeenCalledTimes(1);
  });
});
