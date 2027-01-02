// Copyright (c) 2026 Jeffrey Snover. All rights reserved.
// Licensed under the MIT License. See LICENSE file in the project root.

// t/3963: text edits, their undo, which sections a retest runs, and sections left running.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mockApi } from './storeTestHarness';
import { useDebateStore } from '../../useDebateStore';
import { lastResult, needsRun } from '../shared/draftList';
import { migrateLoadedSession } from '../shared/loadDebateSteps';
import { __resetRunLeasesForTests, acquireRunLease } from '../shared/debateRunLease';
import type { DraftPart } from '@lib/debate/draftTest/types';
import type { DebateSession } from '@lib/debate/types';

vi.mock('@lib/flight-recorder/index', () => ({ getGlobalRecorder: () => ({ record: vi.fn(), setEventContext: vi.fn() }) }));

const QUOTE = 'Audits are optional.';
const TEXT = `Intro. ${QUOTE} End.`;
const session = () => ({
  id: 'd1', title: 'T', phase: 'clarification', transcript: [], updated_at: 'x', active_povers: [],
  draft_test: {
    agenda: ['P1', 'P2'],
    parts: [
      { id: 'P1', title: 'One', text: TEXT, after: '', state: 'done', debated_text: TEXT, entry_ids: [], checked_by: { model: 'm', same_family: false },
        problems: [{ id: 'f1', title: 'Optional', quote: QUOTE, what: 'w', raised_by: [], entry_ids: ['e1'], fixes: [] }] },
      { id: 'P2', title: 'Two', text: 'Other words here.', after: '', state: 'not_started', entry_ids: [] },
    ],
  },
}) as unknown as DebateSession;

const store = () => useDebateStore.getState();
const draft = () => store().activeDebate!.draft_test!;
const part = () => draft().parts[0];
const answer = () => part().problems![0].answer;
const changes = () => draft().changes ?? [];
const say = (text: string) => store().setDraftAnswer('P1', 'f1', { kind: 'changed', text });

beforeEach(() => {
  mockApi.saveDebateSession.mockClear();
  useDebateStore.setState({ activeDebateId: 'd1', activeDebate: session(), communityReadOnly: false, _saveInFlight: false });
});

describe('editDraftText and undoDraftChange', () => {
  it('changes a section without a problem, records it, and undo puts it back', () => {
    expect(store().editDraftText('P2', 'New words.')).toBe(true);
    expect(draft().parts[1].text).toBe('New words.');
    expect(changes()).toMatchObject([{ part_id: 'P2', before: 'Other words here.', after: 'New words.' }]);
    expect(mockApi.saveDebateSession).toHaveBeenCalled();
    expect(store().undoDraftChange(changes()[0].id)).toEqual({ undone: true });
    expect(draft().parts[1].text).toBe('Other words here.');
    expect(changes()).toEqual([]);
  });

  it('refuses blank text, and records nothing for the same text', () => {
    expect(store().editDraftText('P2', '  ')).toBe(false);
    expect(store().editDraftText('P9', 'x')).toBe(false);
    expect(store().editDraftText('P2', 'Other words here.')).toBe(true);
    expect(draft().changes).toBeUndefined();
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });

  it('only the newest change of a section can be undone, and it names the one in the way', () => {
    store().editDraftText('P2', 'B.');
    store().editDraftText('P2', 'C.');
    store().editDraftText('P2', 'D.');
    store().editDraftText('P2', 'B.');
    const [first, , , last] = changes();
    // The text matches what the first change left, and it still may not go first.
    expect(store().undoDraftChange(first.id)).toEqual({ undone: false, blockedBy: last });
    expect(draft().parts[1].text).toBe('B.');
    // Another section's newest change is not in the way.
    say('Audits are yearly.');
    expect(store().undoDraftChange(last.id)).toEqual({ undone: true });
    expect(draft().parts[1].text).toBe('D.');
  });

  it('undoing a replaced answer brings the earlier answer back', () => {
    say('Audits are required.');
    say('Audits are yearly.');
    expect(store().undoDraftChange(changes()[1].id)).toEqual({ undone: true });
    expect(part().text).toBe('Intro. Audits are required. End.');
    expect(answer()).toEqual({ kind: 'changed', text: 'Audits are required.' });
    store().undoDraftChange(changes()[0].id);
    expect(part().text).toBe(TEXT);
    expect(answer()).toBeUndefined();
  });

  it('removing a changed answer takes its record with it', () => {
    say('Audits are yearly.');
    expect(store().setDraftAnswer('P1', 'f1', undefined)).toBe(true);
    expect(changes()).toEqual([]);
    expect(part().text).toBe(TEXT);
  });

  it('after the section was debated again, the text comes back and the reused problem id keeps its answer', () => {
    say('Audits are yearly.');
    useDebateStore.setState({ activeDebate: { ...store().activeDebate!, draft_test: { ...draft(), parts: [
      { ...part(), run: 1, problems: [{ ...part().problems![0], quote: 'Audits are yearly.', answer: { kind: 'kept' } }] }, draft().parts[1],
    ] } } });
    expect(store().undoDraftChange(changes()[0].id)).toEqual({ undone: true });
    expect(part().text).toBe(TEXT);
    expect(answer()).toEqual({ kind: 'kept' });
  });

  it('grouping sections drops their undo records and keeps their text', () => {
    useDebateStore.setState({ activeDebate: { ...store().activeDebate!, draft_test: { ...draft(), parts: [
      { ...part(), state: 'not_started', problems: undefined }, draft().parts[1],
    ] } } });
    store().editDraftText('P2', 'Edited.');
    expect(store().mergeDraftPart('P1')).toBe(true);
    expect(changes()).toEqual([]);
    expect(part().text).toContain('Edited.');
  });

  it('a read-only community copy is not edited', () => {
    useDebateStore.setState({ communityReadOnly: true });
    expect(store().editDraftText('P2', 'x')).toBe(false);
    expect(store().undoDraftChange('c1')).toEqual({ undone: false });
  });
});

describe('what a run picks up', () => {
  const done = (over: Partial<DraftPart> = {}) => ({ ...(session().draft_test!.parts[0]), ...over });

  it('runs a finished section whose text changed, and leaves an unchanged one alone', () => {
    expect(needsRun(done())).toBe(false);
    expect(needsRun(done({ text: 'Changed.' }))).toBe(true);
    // A mark changed on a section whose list is short is not by itself a reason to debate again.
    expect(needsRun(done({ checked_by: undefined, fixed: true }))).toBe(false);
    expect(needsRun(done({ checked_by: undefined }))).toBe(true);
    expect(needsRun(done({ problems: undefined }))).toBe(true);
    expect(needsRun(done({ state: 'stopped' }))).toBe(true);
  });

  it('takes the newest earlier entry that is a whole result', () => {
    const result = { positions: {}, entry_ids: [] };
    expect(lastResult(done({ earlier: [{ text: 'a', problems: [], result }, { text: 'b', problems: [] }] }))?.text).toBe('a');
    expect(lastResult(done())).toBeUndefined();
  });

  it('shows a section nobody is running as stopped when the debate is loaded', () => {
    const loaded = session();
    loaded.draft_test!.parts[0].state = 'running';
    migrateLoadedSession(loaded);
    expect(loaded.draft_test!.parts.map(p => p.state)).toEqual(['stopped', 'not_started']);
  });

  it('leaves a section running while this window holds the run', async () => {
    __resetRunLeasesForTests();
    const got = await acquireRunLease('d1', 'debateDraftPart');
    expect(got.ok).toBe(true);
    const loaded = session();
    loaded.draft_test!.parts[0].state = 'running';
    migrateLoadedSession(loaded);
    expect(loaded.draft_test!.parts[0].state).toBe('running');
    __resetRunLeasesForTests();
  });
});

describe('answerDraftWithPassage (t/3996)', () => {
  const rewrite = (text: string) => store().answerDraftWithPassage('P1', 'f1', text);

  it('saves the whole passage as the answer, and undo restores the text and the earlier answer', () => {
    store().setDraftAnswer('P1', 'f1', { kind: 'kept' });
    expect(rewrite('All new.')).toBe(true);
    expect(part().text).toBe('All new.');
    expect(answer()).toEqual({ kind: 'changed' });
    expect(changes()).toMatchObject([{ problem_id: 'f1', before: TEXT, after: 'All new.', answer_before: { kind: 'kept' } }]);
    expect(store().undoDraftChange(changes()[0].id)).toEqual({ undone: true });
    expect(part().text).toBe(TEXT);
    expect(answer()).toEqual({ kind: 'kept' });
  });

  it('removing the answer leaves the text as it is', () => {
    rewrite('All new.');
    expect(store().setDraftAnswer('P1', 'f1', undefined)).toBe(true);
    expect(answer()).toBeUndefined();
    expect(part().text).toBe('All new.');
    expect(changes()).toHaveLength(1);
  });

  it('keeps the text of an earlier sentence answer in what the author rewrites', () => {
    say('Audits are required.');
    expect(rewrite('Intro. Audits are required. A new end.')).toBe(true);
    expect(changes()).toHaveLength(2);
    expect(store().undoDraftChange(changes()[1].id)).toEqual({ undone: true });
    expect(answer()).toEqual({ kind: 'changed', text: 'Audits are required.' });
  });

  it('typing the passage back takes the change and the answer back', () => {
    rewrite('All new.');
    expect(rewrite(TEXT)).toBe(true);
    expect(answer()).toBeUndefined();
    expect(changes()).toEqual([]);
  });

  it('refuses blank text, unchanged text and an unknown problem', () => {
    expect(rewrite('  ')).toBe(false);
    expect(rewrite(TEXT)).toBe(false);
    expect(store().answerDraftWithPassage('P1', 'f9', 'x')).toBe(false);
    expect(mockApi.saveDebateSession).not.toHaveBeenCalled();
  });
});
