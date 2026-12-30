// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3796, t/3797, t/3798: the Test my draft store actions.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import type { DebateSession } from '@lib/debate/types';

const { record } = vi.hoisted(() => ({ record: vi.fn() }));
vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record, setEventContext: vi.fn() }) }));

const QUOTE = 'Audits are optional.';
const session = () => ({
  id: 'd1', title: 'T', phase: 'clarification', transcript: [], updated_at: 'x',
  draft_test: {
    agenda: ['P1', 'P2'],
    parts: [
      { id: 'P1', title: 'One', text: `Intro. ${QUOTE} End.`, after: '', state: 'done', entry_ids: [],
        problems: [{ id: 'f1', title: 'Optional', quote: QUOTE, what: 'w', raised_by: [], entry_ids: ['e1'], fixes: [] }] },
      { id: 'P2', title: 'Two', text: 'Other.', after: '', state: 'not_started', entry_ids: [] },
    ],
  },
}) as unknown as DebateSession;

const store = () => useDebateStore.getState();
const part = () => store().activeDebate!.draft_test!.parts[0];
const problem = () => part().problems![0];

beforeEach(() => {
  record.mockClear(); mockApi.saveDebateSession.mockClear();
  useDebateStore.setState({ activeDebateId: 'd1', activeDebate: session(), communityReadOnly: false, _saveInFlight: false });
});

describe('setDraftAnswer', () => {
  it('a changed sentence goes into the part, a second edit replaces it, and removing the answer restores the quote', () => {
    expect(store().setDraftAnswer('P1', 'f1', { kind: 'changed', text: 'Audits are required ($1).' })).toBe(true);
    expect(part().text).toBe('Intro. Audits are required ($1). End.');
    expect(store().setDraftAnswer('P1', 'f1', { kind: 'changed', text: 'Audits are yearly.' })).toBe(true);
    expect(part().text).toBe('Intro. Audits are yearly. End.');
    expect(store().setDraftAnswer('P1', 'f1', undefined)).toBe(true);
    expect(part().text).toBe(`Intro. ${QUOTE} End.`);
    expect('answer' in problem()).toBe(false);
  });

  it('a kept answer leaves the text alone, is saved, and its reply is not logged', () => {
    expect(store().setDraftAnswer('P1', 'f1', { kind: 'kept', reply: 'ZZPRIVATE reply' })).toBe(true);
    expect(part().text).toBe(`Intro. ${QUOTE} End.`);
    expect(problem().answer).toEqual({ kind: 'kept', reply: 'ZZPRIVATE reply' });
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
    expect(JSON.stringify(record.mock.calls)).not.toContain('ZZPRIVATE');
  });

  it('saves nothing when the sentence is gone, is there twice, or the new one is blank', () => {
    expect(store().setDraftAnswer('P1', 'f1', { kind: 'changed', text: '  ' })).toBe(false);
    for (const text of ['Nothing here.', `${QUOTE} ${QUOTE}`]) {
      useDebateStore.setState({ activeDebate: session() });
      useDebateStore.getState().activeDebate!.draft_test!.parts[0].text = text;
      expect(store().setDraftAnswer('P1', 'f1', { kind: 'changed', text: 'New.' })).toBe(false);
      expect(part().text).toBe(text);
    }
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  it('a read-only community copy is not edited', () => {
    useDebateStore.setState({ communityReadOnly: true });
    expect(store().setDraftAnswer('P1', 'f1', { kind: 'kept' })).toBe(false);
    store().setDraftAgenda([]);
    expect(store().activeDebate!.draft_test!.agenda).toEqual(['P1', 'P2']);
  });
});

describe('setDraftAgenda and setDraftProblemFields', () => {
  it('takes the whole new order, dropping unknown and repeated ids', () => {
    store().setDraftAgenda(['P2', 'P9', 'P2']);
    expect(store().activeDebate!.draft_test!.agenda).toEqual(['P2']);
  });

  it('merges the given fields and clears one given as undefined', () => {
    store().setDraftProblemFields('P1', 'f1', { priority: 'High', who: { text: 'Vendors', edited: true } });
    store().setDraftProblemFields('P1', 'f1', { priority: undefined, owner: 'Me' });
    expect(problem()).toMatchObject({ who: { text: 'Vendors', edited: true }, owner: 'Me', title: 'Optional' });
    expect('priority' in problem()).toBe(false);
  });
});

describe('grouping, splitting and marking parts (t/3815)', () => {
  const parts = () => store().activeDebate!.draft_test!.parts;
  const notStarted = () => {
    useDebateStore.getState().activeDebate!.draft_test!.parts[0].state = 'not_started';
  };

  it('splits a part and groups it again, keeping the agenda in step', () => {
    notStarted();
    expect(store().splitDraftPart('P1', 'Intro. '.length)).toBe(true);
    expect(parts().map(p => p.id)).toEqual(['P1', 'P3', 'P2']);
    expect(store().activeDebate!.draft_test!.agenda).toEqual(['P1', 'P3', 'P2']);
    expect(store().mergeDraftPart('P1')).toBe(true);
    expect(parts().map(p => p.id)).toEqual(['P1', 'P2']);
  });

  it('refuses a debated part or an empty half, changing and saving nothing', () => {
    expect(store().splitDraftPart('P1', 3)).toBe(false);
    expect(store().mergeDraftPart('P1')).toBe(false);
    expect(store().splitDraftPart('P2', 0)).toBe(false);
    expect(parts()).toHaveLength(2);
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  it('marks a part fixed and unmarks it', () => {
    store().setDraftPartFixed('P2', true);
    expect(parts()[1].fixed).toBe(true);
    store().setDraftPartFixed('P2', false);
    expect('fixed' in parts()[1]).toBe(false);
  });
});

