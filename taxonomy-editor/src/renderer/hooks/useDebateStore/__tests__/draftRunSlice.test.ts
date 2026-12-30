// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3818: run, stop and continue a part's debate from the store.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { __resetRunLeasesForTests } from '../shared/debateRunLease';
import type { DebateSession } from '@lib/debate/types';

const { record, ground, summarizePart, checkPart } = vi.hoisted(() => ({ record: vi.fn(), ground: vi.fn(), summarizePart: vi.fn(), checkPart: vi.fn() }));
vi.mock('@lib/debate/draftTest/summary', () => ({ summarizePart }));
vi.mock('@lib/debate/draftTest/check', () => ({ checkPart }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record, setEventContext: vi.fn() }) }));
vi.mock('../shared/taxonomyContext', async orig => ({ ...await orig<object>(), getRelevantTaxonomyContext: ground, getAllKnownNodeIds: () => new Set<string>() }));

const NONE = '{"position":"none","problems":[],"taxonomy_ids":[]}';
const session = (extra: Record<string, unknown> = {}) => ({
  id: 'd1', title: 'T', use: 'test_draft', phase: 'clarification', transcript: [], updated_at: 'x',
  active_povers: ['accelerationist', 'safetyist'], topic: { original: 'q', refined: null, final: 'q' },
  draft_test: {
    agenda: ['P1', 'P2'],
    parts: [
      { id: 'P1', title: 'One', text: 'First part.', after: '\n\n', state: 'not_started', entry_ids: [] },
      { id: 'P2', title: 'Two', text: 'Second part.', after: '', state: 'not_started', entry_ids: [] },
    ],
  },
  ...extra,
}) as unknown as DebateSession;

const store = () => useDebateStore.getState();
const parts = () => store().activeDebate!.draft_test!.parts;
const open = (extra?: Record<string, unknown>) => useDebateStore.setState({ activeDebateId: 'd1', activeDebate: session(extra), communityReadOnly: false, _saveInFlight: false, debateModel: 'gemini-test', debateError: null });

beforeEach(() => {
  __resetRunLeasesForTests();
  record.mockClear();
  ground.mockReset().mockResolvedValue({ povNodes: [], situationNodes: [], policyRegistry: [], nodeScores: new Map() });
  mockApi.generateText.mockReset().mockResolvedValue({ text: NONE });
  // The summary lists one problem; the second reading keeps it and says who read it.
  summarizePart.mockReset().mockImplementation(async (test, partId, _transcript, deps) => {
    await deps.ask('summary prompt');
    const next = { ...test, parts: test.parts.map((p: { id: string }) => (p.id === partId ? { ...p, problems: [{ id: `${partId}-1`, title: 'x', what: 'x', quote: 'x', raised_by: [], entry_ids: [], fixes: [] }] } : p)) };
    await deps.save(next);
    return next;
  });
  checkPart.mockReset().mockImplementation(async (test, partId, _transcript, deps) => {
    await deps.ask('check prompt');
    await deps.save({ ...test, parts: test.parts.map((p: { id: string }) => (p.id === partId ? { ...p, checked_by: { model: deps.model, same_family: deps.sameFamily } } : p)) });
  });
  open();
});

describe('debateDraftPart and debateDraftAgenda', () => {
  it('debates the agenda with the debate\u2019s own debaters, matching on this computer only and with no fallback model', async () => {
    await store().debateDraftAgenda();
    expect(parts().map(p => p.state)).toEqual(['done', 'done']);
    // Two parts: two replies, the summary and the second reading each.
    expect(mockApi.generateText).toHaveBeenCalledTimes(8);
    expect(mockApi.generateText.mock.calls.every(c => c[4].noFallback === true)).toBe(true);
    expect(ground).toHaveBeenCalledWith('accelerationist', 'First part.', '', undefined, { localOnly: true });
    expect(store().activeDebate!.transcript).toHaveLength(4);
    expect(store().debateGenerating).toBeNull();
  });

  it('Stop keeps what was said, and continuing asks no camp twice', async () => {
    mockApi.generateText.mockImplementationOnce(async () => ({ text: NONE })).mockImplementationOnce(async () => { store().stopDebateRun(); throw new Error('aborted'); });
    await store().debateDraftPart('P1');
    expect(parts()[0].state).toBe('stopped');
    expect(parts()[0].entry_ids).toHaveLength(1);
    mockApi.generateText.mockReset().mockResolvedValue({ text: NONE });
    await store().debateDraftPart('P1');
    expect(parts()[0].state).toBe('done');
    // The one reply that was missing, then the summary and the second reading.
    expect(mockApi.generateText).toHaveBeenCalledTimes(3);
  });

  it('sends nothing to a company the author did not keep, and says why', async () => {
    open({ draft_test: { ...session().draft_test, ai_companies: { run: 'claude' } } });
    await store().debateDraftPart('P1');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(ground).not.toHaveBeenCalled();
    expect(store().debateError).toContain('claude');
  });

  it('sends nothing when the matching on this computer fails, and says why', async () => {
    ground.mockRejectedValue(new Error('The draft was not sent anywhere.'));
    await store().debateDraftPart('P1');
    expect(mockApi.generateText).not.toHaveBeenCalled();
    expect(store().debateError).toBe('The draft was not sent anywhere.');
  });

  it('keeps an edit the author made to another part while this one ran', async () => {
    mockApi.generateText.mockImplementationOnce(async () => { store().setDraftPartFixed('P2', true); return { text: NONE }; });
    await store().debateDraftPart('P1');
    expect(parts()[1].fixed).toBe(true);
    expect(parts()[0].state).toBe('done');
  });

  it('the first look saves each debater\u2019s answer and orders the agenda', async () => {
    mockApi.generateText.mockResolvedValue({ text: '{"parts":[{"part":1,"answer":"none"},{"part":2,"answer":"objection","need":"a source"}]}' });
    await expect(store().lookAtDraft()).resolves.toEqual([]);
    expect(parts()[1].sort).toEqual({ accelerationist: 'objection', safetyist: 'objection' });
    expect(store().activeDebate!.draft_test!.agenda).toEqual(['P2', 'P1']);
    expect(mockApi.generateText.mock.calls[0][4]).toMatchObject({ noFallback: true });
    // The first look's reply grows with the draft, so it states a limit.
    expect(mockApi.generateText.mock.calls[0][4].maxTokens).toBeGreaterThan(0);
  });

  it('a first look that was stopped changes nothing', async () => {
    mockApi.generateText.mockImplementation(async () => { store().stopDebateRun(); throw new Error('aborted'); });
    await store().lookAtDraft();
    expect(parts()[0].sort).toBeUndefined();
    expect(store().activeDebate!.draft_test!.agenda).toEqual(['P1', 'P2']);
  });

  it('the second reader is the company the author kept, and an answer given while it reads is not lost', async () => {
    open({ draft_test: { ...session().draft_test, ai_companies: { run: 'gemini', check: 'claude' } } });
    mockApi.generateText.mockImplementation(async (prompt: string) => {
      if (prompt === 'check prompt') store().setDraftProblemFields('P1', 'P1-1', { priority: 'high' as never });
      return { text: NONE };
    });
    await store().debateDraftPart('P1');
    const checkCall = mockApi.generateText.mock.calls.find(c => c[0] === 'check prompt')!;
    expect(checkCall[1]).toContain('claude');
    expect(parts()[0].checked_by).toMatchObject({ same_family: false });
    expect(parts()[0].problems![0]).toMatchObject({ id: 'P1-1', priority: 'high' });
  });

  it('a part that is done but has no list yet gets one, without being debated again', async () => {
    summarizePart.mockImplementationOnce(async test => test);
    await store().debateDraftPart('P1');
    expect(parts()[0].problems).toBeUndefined();
    mockApi.generateText.mockClear();
    await store().debateDraftAgenda();
    expect(parts()[0].problems).toHaveLength(1);
    expect(parts()[0].entry_ids).toHaveLength(2);
  });

  it('is not reachable yet: creating a Test my draft debate makes no draft_test (t/3810)', async () => {
    await store().createDebate('Discuss: x', ['accelerationist', 'safetyist'], false, 'document', '', 'The draft.', undefined, undefined, undefined, undefined, { use: 'test_draft' });
    expect((mockApi.saveDebateSession.mock.calls.at(-1)![0] as DebateSession).draft_test).toBeUndefined();
  });
});
