// t/1491 (t/1487 D): the small units under Home: the debate store's New Debate signal, the home config reader, the debate mapper.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const cfg = vi.hoisted(() => ({ home: undefined as unknown }));
vi.mock('../../lib/clientConfig', () => ({ getClientConfig: () => ({ home: cfg.home }), onClientConfigRefresh: () => () => {} }));
vi.mock('@bridge', () => ({ api: {} }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => null }));

import { useDebateStore } from '../../hooks/useDebateStore';
import { readHomeConfig } from './useHomeConfig';
import { toHomeDebate, formatHomeDate } from './homeDebateData';

import { BUILTIN_AI_CONTEXT } from '@lib/topic/browser';   // t/2778: the home synthesis takes the topic's camps (condition 1)
describe('debate store pendingNewDebate (t/1491)', () => {
  beforeEach(() => { useDebateStore.setState({ pendingNewDebate: null }); });
  it('starts empty, requestNewDebate sets it, clearPendingNewDebate clears it', () => {
    expect(useDebateStore.getState().pendingNewDebate).toBeNull();
    useDebateStore.getState().requestNewDebate({ topic: 'T', sourceType: 'document' });
    expect(useDebateStore.getState().pendingNewDebate).toEqual({ topic: 'T', sourceType: 'document' });
    useDebateStore.getState().clearPendingNewDebate();
    expect(useDebateStore.getState().pendingNewDebate).toBeNull();
  });
});

describe('readHomeConfig (t/1491)', () => {
  it('absent config (an older server) gives an empty id and an empty pool', () => {
    cfg.home = undefined;
    expect(readHomeConfig()).toEqual({ synthesisDebateId: '', featuredDebateIds: [] });
  });
  it('passes the configured id and pool through, dropping non-strings and empties', () => {
    cfg.home = { synthesisDebateId: 'abc', featuredDebateIds: ['a', '', 7, 'b'] };
    expect(readHomeConfig()).toEqual({ synthesisDebateId: 'abc', featuredDebateIds: ['a', 'b'] });
  });
  it('keeps at most 50 pool ids', () => {
    cfg.home = { synthesisDebateId: '', featuredDebateIds: Array.from({ length: 60 }, (_, i) => `id${i}`) };
    expect(readHomeConfig().featuredDebateIds).toHaveLength(50);
  });
  it('a malformed value does not throw', () => {
    cfg.home = { synthesisDebateId: 5, featuredDebateIds: 'x' };
    expect(readHomeConfig()).toEqual({ synthesisDebateId: '', featuredDebateIds: [] });
  });
});

describe('toHomeDebate (t/1491)', () => {
  it('found:false, a non-object and a titleless session are null', () => {
    expect(toHomeDebate('x', { found: false }, BUILTIN_AI_CONTEXT)).toBeNull();
    expect(toHomeDebate('x', null, BUILTIN_AI_CONTEXT)).toBeNull();
    expect(toHomeDebate('x', { transcript: [] }, BUILTIN_AI_CONTEXT)).toBeNull();
  });
  it('maps title, turn count and a UTC date; no concluding synthesis gives synthesis null', () => {
    const d = toHomeDebate('x', { title: 'T', created_at: '2026-12-01T23:59:00Z', transcript: [{ id: 'a' }, { id: 'b' }] }, BUILTIN_AI_CONTEXT);
    expect(d).toMatchObject({ id: 'x', title: 'T', turns: 2, date: 'Dec 1, 2026', synthesis: null });
  });
  it('falls back to the topic when there is no title', () => {
    expect(toHomeDebate('x', { topic: { final: 'From topic' } }, BUILTIN_AI_CONTEXT)?.title).toBe('From topic');
  });
  it('formatHomeDate returns empty for missing or invalid input', () => {
    expect(formatHomeDate(undefined)).toBe('');
    expect(formatHomeDate('not a date')).toBe('');
  });
});
