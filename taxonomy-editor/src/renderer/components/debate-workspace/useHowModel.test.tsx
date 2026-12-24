// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/1812 (Quality on #6603): useHowModel: the registry loads only when the How view is open, a failed load can be retried (and then the deep link
// resolves), the hosted build leaves out the Engine group, and an unknown ?how= is rewritten only while the How view is showing.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook as baseRenderHook, waitFor, act, type RenderHookOptions } from '@testing-library/react';
import { topicWrapper } from '../../topic/testing';
import type { DebateSession } from '@lib/debate/types';

const state = vi.hoisted(() => ({ electron: true, factoryRuns: 0, failFirst: false, resolves: 0 }));
vi.mock('@bridge', () => ({ isElectronMode: () => state.electron }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));
const REGISTRY = '../debate-diagnostics/diagnosticsRegistry';
/** (Re)register the mocked registry; its factory counts its runs and can fail the first one. */
function mockRegistry(): void {
  vi.doMock(REGISTRY, () => {
    state.factoryRuns += 1;
    if (state.failFirst && state.factoryRuns === 1) throw new Error('chunk gone');
    const def = (id: string, group: string, label: string) => ({ def: { id, group, label }, label });
    return {
      visibleDiagnosticsSections: (_d: unknown, opts: { hosted: boolean }) => [
        def('transcript', 'debate', 'Transcript'), def('extraction', 'evidence', 'Extraction'), ...(opts.hosted ? [] : [def('utility', 'engine', 'Agent Utility')]),
      ],
    };
  });
}

import { useHowModel } from './useHowModel';

const debate = { id: 'd', transcript: [] } as unknown as DebateSession;
const ids = (r: { current: { model: { entries: readonly { kind: string; id?: string }[] } | null } }) => (r.current.model?.entries ?? []).filter(e => e.kind === 'item').map(e => e.id);

beforeEach(() => { state.electron = true; state.factoryRuns = 0; state.failFirst = false; state.resolves = 0; vi.resetModules(); mockRegistry(); });

// t/3104: useHowModel reads the topic on screen.
const renderHook = <R, P>(hook: (props: P) => R, options?: RenderHookOptions<P>) => baseRenderHook(hook, { ...options, wrapper: topicWrapper() });

describe('useHowModel', () => {
  it('does not import the registry until the How view is showing, then imports it once', async () => {
    const { result, rerender } = renderHook(({ view }) => useHowModel(debate, view, { item: null, at: null }, vi.fn(), vi.fn()), { initialProps: { view: 'report' } });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(state.factoryRuns).toBe(0);
    expect(ids(result)).toEqual(['theory']);
    rerender({ view: 'how' });
    await waitFor(() => expect(ids(result)).toContain('transcript'));
    expect(state.factoryRuns).toBe(1);
  });

  it('a Retry that succeeds clears the failure, loads the registry, and the deep link now resolves to its item', async () => {
    state.failFirst = true;
    const { result } = renderHook(() => useHowModel(debate, 'how', { item: 'extraction', at: null }, vi.fn(), vi.fn()));
    await waitFor(() => expect(result.current.registryFailed).toBe(true));
    expect(result.current.item).toBe('theory');
    act(() => result.current.retryRegistry());
    await waitFor(() => expect(result.current.registryFailed).toBe(false));
    await waitFor(() => expect(result.current.item).toBe('extraction'));
    expect(ids(result)).toEqual(['theory', 'transcript', 'extraction', 'utility']);
    expect(state.factoryRuns).toBe(2);
  });

  it('hosted is true on the web build and false on the desktop (it reaches the entry detail, which hides the Engine tabs)', async () => {
    state.electron = false;
    const web = renderHook(() => useHowModel(debate, 'how', { item: null, at: null }, vi.fn(), vi.fn()));
    expect(web.result.current.hosted).toBe(true);
    web.unmount();
    state.electron = true;
    expect(renderHook(() => useHowModel(debate, 'how', { item: null, at: null }, vi.fn(), vi.fn())).result.current.hosted).toBe(false);
  });

  it('the web build leaves out the Engine group; the desktop build lists it', async () => {
    state.electron = false;
    const web = renderHook(() => useHowModel(debate, 'how', { item: null, at: null }, vi.fn(), vi.fn()));
    await waitFor(() => expect(ids(web.result)).toContain('transcript'));
    expect(ids(web.result)).not.toContain('utility');
    web.unmount();
    state.electron = true;
    const desktop = renderHook(() => useHowModel(debate, 'how', { item: null, at: null }, vi.fn(), vi.fn()));
    await waitFor(() => expect(ids(desktop.result)).toContain('utility'));
  });

  it('an unknown ?how= is rewritten to the theory page only while the How view is showing, even when the registry is already loaded', async () => {
    const normalise = vi.fn();
    const { result, rerender } = renderHook(({ view }) => useHowModel(debate, view, { item: 'bogus', at: null }, vi.fn(), normalise), { initialProps: { view: 'how' } });
    await waitFor(() => expect(normalise).toHaveBeenCalledWith('theory'));
    await waitFor(() => expect(ids(result)).toContain('transcript'));
    normalise.mockClear();
    rerender({ view: 'report' });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(normalise).not.toHaveBeenCalled();
  });

  it('unmounting before the import resolves sets no state (no warning)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = renderHook(() => useHowModel(debate, 'how', { item: null, at: null }, vi.fn(), vi.fn()));
    unmount();
    await act(async () => { await new Promise(r => setTimeout(r, 20)); });
    expect(err).not.toHaveBeenCalled();
    err.mockRestore();
  });
});

describe('useHowModel: the entry route (t/1850)', () => {
  const withTranscript = { id: 'd', transcript: [{ id: 'S7' }, { id: 'S8' }] } as unknown as DebateSession;
  it('an entry of the Transcript item that the debate has is open, with its tab and crumb label', async () => {
    const { result } = renderHook(() => useHowModel(withTranscript, 'how', { item: 'transcript', at: null, entry: 'S8', tab: 'details' }, vi.fn(), vi.fn(), { normaliseEntry: vi.fn() }));
    await waitFor(() => expect(result.current.entryId).toBe('S8'));
    expect(result.current.tab).toBe('details');
    expect(result.current.model?.entryLabel).toMatch(/^S2/);
  });
  it('an entry the debate does not have, or on another item, is dropped with a replace once the list is ready', async () => {
    const normaliseEntry = vi.fn();
    const missing = renderHook(() => useHowModel(withTranscript, 'how', { item: 'transcript', at: null, entry: 'zzz' }, vi.fn(), vi.fn(), { normaliseEntry }));
    await waitFor(() => expect(normaliseEntry).toHaveBeenCalledTimes(1));
    expect(missing.result.current.entryId).toBeNull();
    missing.unmount();
    normaliseEntry.mockClear();
    const other = renderHook(() => useHowModel(withTranscript, 'how', { item: 'extraction', at: null, entry: 'S7' }, vi.fn(), vi.fn(), { normaliseEntry }));
    await waitFor(() => expect(normaliseEntry).toHaveBeenCalledTimes(1));
    expect(other.result.current.entryId).toBeNull();
  });
  it('a valid entry is never rewritten: once ready, normaliseEntry is not called for an entry the debate has', async () => {
    const normaliseEntry = vi.fn();
    const { result } = renderHook(() => useHowModel(withTranscript, 'how', { item: 'transcript', at: null, entry: 'S7' }, vi.fn(), vi.fn(), { normaliseEntry }));
    await waitFor(() => expect(result.current.entryId).toBe('S7'));
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(normaliseEntry).not.toHaveBeenCalled();
  });
  it('is not dropped while the list is loading, and not from another view even once the registry is loaded', async () => {
    const normaliseEntry = vi.fn();
    const { rerender } = renderHook(({ view }) => useHowModel(withTranscript, view, { item: 'transcript', at: null, entry: 'zzz' }, vi.fn(), vi.fn(), { normaliseEntry }), { initialProps: { view: 'how' } });
    await waitFor(() => expect(normaliseEntry).toHaveBeenCalled());
    normaliseEntry.mockClear();
    rerender({ view: 'report' });
    await act(async () => { await new Promise(r => setTimeout(r, 30)); });
    expect(normaliseEntry).not.toHaveBeenCalled();
  });
});
